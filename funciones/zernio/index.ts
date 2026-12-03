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
  const { action, apiKey, from, to, scope } = await req.json().catch(() => ({}));
  // scope "agency": la conexión compartida de Conect.AI (solo equipo). Si no, la del propio miembro.
  const agency = scope === "agency";
  if (agency) {
    const { data: prof } = await admin.from("profiles").select("is_team").eq("id", user.id).maybeSingle();
    if (!prof?.is_team) return json(req, { error: "Solo el equipo puede usar el CRM de la agencia" }, 403);
  }
  const table = () => admin.from(agency ? "team_zernio" : "zernio_connections");
  const keyCol = agency ? "id" : "user_id", keyVal: string | number = agency ? 1 : user.id;
  const readRow = async () => (await table().select("key_cipher, key_iv, accounts").eq(keyCol, keyVal).maybeSingle()).data;

  try {
    if (action === "status") {
      const { data } = await table().select("accounts, connected_at").eq(keyCol, keyVal).maybeSingle();
      return json(req, { connected: !!data, accounts: data?.accounts ?? [], connected_at: data?.connected_at ?? null });
    }

    if (action === "connect") {
      const key = String(apiKey ?? "").trim();
      if (key.length < 10 || key.length > 300) return json(req, { error: "Esa API key no parece válida" }, 400);
      let accounts;
      try { accounts = pickAccounts(await zget(key, "/accounts")); }
      catch (e) { return json(req, { error: (e as any).status === 401 ? "Zernio rechazó la API key. Revisa que esté bien copiada." : (e as Error).message }, 400); }
      const enc = await encrypt(key);
      const { error } = await table().upsert({ [keyCol]: keyVal, ...enc, accounts, connected_at: new Date().toISOString() });
      if (error) throw error;
      return json(req, { connected: true, accounts });
    }

    if (action === "disconnect") {
      await table().delete().eq(keyCol, keyVal);
      return json(req, { connected: false });
    }

    if (action === "metrics") {
      const row = await readRow();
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
      await table().update({ accounts }).eq(keyCol, keyVal);
      const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : 0);
      return json(req, {
        connected: true, accounts, followers, fromDate, toDate,
        posts: posts.map((p) => {
          const a = p.analytics ?? {};
          return {
            id: p._id, platform: p.platform, content: String(p.content ?? "").slice(0, 200), publishedAt: p.publishedAt,
            url: p.platformPostUrl ?? null, views: n(a.views) || n(a.impressions), reach: n(a.reach),
            video: /video|reel|short/i.test(String(p.mediaType ?? p.type ?? p.contentType ?? "")) || /\/(reel|reels|shorts|video)\//i.test(String(p.platformPostUrl ?? "")) || ["tiktok","youtube"].includes(p.platform),
            interactions: n(a.likes) + n(a.comments) + n(a.shares) + n(a.saves),
          };
        }),
      });
    }

    if (action === "ads") {
      const row = await readRow();
      if (!row) return json(req, { connected: false });
      const key = await decrypt(row.key_cipher, row.key_iv);
      const re = /^\d{4}-\d{2}-\d{2}$/;
      const fromDate = re.test(from) ? from : new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
      const toDate = re.test(to) ? to : new Date().toISOString().slice(0, 10);
      const raw = (await zget(key, "/accounts"))?.accounts ?? [];
      const adsAcc = raw.find((a: any) => a.platform === "metaads") ?? raw.find((a: any) => a.platform === "facebook" && a.metaAdsSyncEnabled);
      if (!adsAcc) return json(req, { connected: true, adsConnected: false, reason: "no_account" });
      const accountId = adsAcc._id ?? adsAcc.id;
      const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : Number(v) || 0);
      let tl: any, tree: any;
      try {
        [tl, tree] = await Promise.all([
          zget(key, "/ads/timeline", { accountId, fromDate, toDate }),
          zget(key, "/ads/tree", { accountId, fromDate, toDate }),
        ]);
      } catch (e) {
        const msg = (e as Error).message || "";
        const reason = /addon/i.test(msg) ? "addon" : /reconnect/i.test(msg) ? "reconnect" : "error";
        return json(req, { connected: true, adsConnected: false, reason, message: msg });
      }
      const rows = tl?.timeline ?? tl?.data ?? tl?.rows ?? tl?.days ?? (Array.isArray(tl) ? tl : []);
      const days: Record<string, any> = {};
      let currency = "";
      for (const r of rows) {
        const d = String(r.date ?? r.day ?? "").slice(0, 10); if (!d) continue;
        currency ||= r.currency ?? "";
        const x = (days[d] ||= { date: d, spend: 0, impressions: 0, reach: 0, clicks: 0, conversions: 0 });
        x.spend += n(r.spend); x.impressions += n(r.impressions); x.reach += n(r.reach); x.clicks += n(r.clicks); x.conversions += n(r.conversions);
      }
      const campaigns = (tree?.campaigns ?? []).map((c: any) => ({
        id: c.platformCampaignId ?? c._id ?? c.id, name: c.campaignName ?? c.name ?? "(sin nombre)", status: c.status ?? "",
        spend: n(c.metrics?.spend), impressions: n(c.metrics?.impressions), clicks: n(c.metrics?.clicks), reach: n(c.metrics?.reach),
        ctr: n(c.metrics?.ctr), cpc: n(c.metrics?.cpc), cpm: n(c.metrics?.cpm), conversions: n(c.metrics?.conversions),
      })).sort((a: any, b: any) => b.spend - a.spend);
      currency ||= tree?.campaigns?.[0]?.currency ?? "";
      return json(req, {
        connected: true, adsConnected: true, fromDate, toDate, currency,
        account: { name: adsAcc.displayName ?? adsAcc.username ?? adsAcc.name ?? "Meta Ads", platform: adsAcc.platform },
        days: Object.values(days).sort((a: any, b: any) => a.date.localeCompare(b.date)), campaigns,
      });
    }

    return json(req, { error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "Error inesperado" }, 500);
  }
});
