// Conect.AI — función "zernio"
// Guarda la API key de Zernio de cada miembro (cifrada con AES-GCM) y trae sus métricas.
// La key nunca vuelve al navegador. Requiere el secreto ZERNIO_ENC_KEY (32 bytes en base64).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ZERNIO = "https://zernio.com/api/v1";
const ALLOWED_ORIGINS = ["https://conectiaconsultora-oss.github.io"];

function cors(req: Request) {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

// Lee las claves nuevas de Supabase (JSON) y, si no están, las antiguas
function envKey(jsonName: string, legacyName: string): string {
  try {
    const obj = JSON.parse(Deno.env.get(jsonName) ?? "{}");
    const v = obj.default ?? Object.values(obj)[0];
    if (typeof v === "string" && v) return v;
  } catch (_) { /* sigue con la clave antigua */ }
  const legacy = Deno.env.get(legacyName);
  if (!legacy) throw new Error(`Falta la clave ${jsonName}`);
  return legacy;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function aesKey() {
  const raw = Deno.env.get("ZERNIO_ENC_KEY");
  if (!raw) throw new Error("Falta configurar ZERNIO_ENC_KEY");
  return crypto.subtle.importKey("raw", unb64(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), new TextEncoder().encode(text)));
  return { key_cipher: b64(data), key_iv: b64(iv) };
}
async function decrypt(cipher: string, iv: string) {
  const out = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(), unb64(cipher));
  return new TextDecoder().decode(out);
}

async function zget(key: string, path: string, params: Record<string, string> = {}) {
  const url = new URL(ZERNIO + path);
  Object.entries(params).forEach(([k, v]) => v && url.searchParams.set(k, v));
  const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body?.error || body?.message || `Zernio respondió ${r.status}`), { status: r.status });
  return body;
}
const pickAccounts = (b: any) =>
  (b?.accounts ?? []).map((a: any) => ({ id: a._id ?? a.id, platform: a.platform, username: a.username ?? a.displayName ?? "" }));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);

  // Identifica al miembro con su sesión de Supabase
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json(req, { error: "Inicia sesión primero" }, 401);
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, envKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json(req, { error: "Inicia sesión primero" }, 401);
  const table = () => admin.from("zernio_connections");
  const { action, apiKey, from, to } = await req.json().catch(() => ({}));

  try {
    if (action === "status") {
      const { data } = await table().select("accounts, connected_at").eq("user_id", user.id).maybeSingle();
      return json(req, { connected: !!data, accounts: data?.accounts ?? [], connected_at: data?.connected_at ?? null });
    }

    if (action === "connect") {
      const key = String(apiKey ?? "").trim();
      if (key.length < 10 || key.length > 300) return json(req, { error: "Esa API key no parece válida" }, 400);
      let accounts;
      try { accounts = pickAccounts(await zget(key, "/accounts")); }
      catch (e) { return json(req, { error: (e as any).status === 401 ? "Zernio rechazó la API key. Revisa que esté bien copiada." : (e as Error).message }, 400); }
      const enc = await encrypt(key);
      const { error } = await table().upsert({ user_id: user.id, ...enc, accounts, connected_at: new Date().toISOString() });
      if (error) throw error;
      return json(req, { connected: true, accounts });
    }

    if (action === "disconnect") {
      await table().delete().eq("user_id", user.id);
      return json(req, { connected: false });
    }

    if (action === "metrics") {
      const { data: row } = await table().select("key_cipher, key_iv, accounts").eq("user_id", user.id).maybeSingle();
      if (!row) return json(req, { connected: false });
      const key = await decrypt(row.key_cipher, row.key_iv);
      const re = /^\d{4}-\d{2}-\d{2}$/;
      const fromDate = re.test(from) ? from : new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
      const toDate = re.test(to) ? to : new Date().toISOString().slice(0, 10);

      const accounts = pickAccounts(await zget(key, "/accounts").catch(() => ({ accounts: row.accounts })));
      const posts: any[] = [];
      for (let page = 1; page <= 4; page++) {
        const b = await zget(key, "/analytics", { fromDate, toDate, limit: "100", page: String(page) });
        posts.push(...(b?.posts ?? []));
        if ((b?.posts ?? []).length < 100) break;
      }
      let followers = { current: 0, growth: 0, series: [] as { date: string; followers: number }[] };
      if (accounts.length) {
        try {
          const fs = await zget(key, "/accounts/follower-stats", {
            accountIds: accounts.slice(0, 25).map((a: any) => a.id).join(","), fromDate, toDate, granularity: "daily",
          });
          const byDate: Record<string, number> = {};
          Object.values(fs?.stats ?? {}).forEach((arr: any) => (arr ?? []).forEach((p: any) => { byDate[p.date] = (byDate[p.date] ?? 0) + (p.followers ?? 0); }));
          followers = {
            current: (fs?.accounts ?? []).reduce((s: number, a: any) => s + (a.currentFollowers ?? 0), 0),
            growth: (fs?.accounts ?? []).reduce((s: number, a: any) => s + (a.growth ?? 0), 0),
            series: Object.entries(byDate).sort().map(([date, f]) => ({ date, followers: f })),
          };
        } catch (_) { /* algunas redes no dan seguidores: seguimos sin ellos */ }
      }
      await table().update({ accounts }).eq("user_id", user.id);
      const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : 0);
      return json(req, {
        connected: true, accounts, followers, fromDate, toDate,
        posts: posts.map((p) => {
          const a = p.analytics ?? {};
          return {
            id: p._id, platform: p.platform, content: String(p.content ?? "").slice(0, 200), publishedAt: p.publishedAt,
            url: p.platformPostUrl ?? null, views: n(a.views) || n(a.impressions), reach: n(a.reach),
            interactions: n(a.likes) + n(a.comments) + n(a.shares) + n(a.saves),
          };
        }),
      });
    }

    return json(req, { error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "Error inesperado" }, 500);
  }
});
