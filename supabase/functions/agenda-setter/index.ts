// Conect.AI — función "agenda-setter"
// Devuelve solo las reservas de Calendly del equipo (nombre, Instagram, contacto, hora y estado)
// para el calendario del setter. No expone nada más del negocio.
// Requiere ZERNIO_ENC_KEY (el mismo con que se cifró el token de Calendly). Verify JWT desactivado: valida la sesión aquí.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const ALLOWED_ORIGINS = ["https://conectiaconsultora-oss.github.io"];
const cors = (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  return { "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
};
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

function envKey(jsonName: string, legacyName: string): string {
  try { const o = JSON.parse(Deno.env.get(jsonName) ?? "{}"); const v = o.default ?? Object.values(o)[0]; if (typeof v === "string" && v) return v; } catch (_) { /* sigue */ }
  const legacy = Deno.env.get(legacyName); if (!legacy) throw new Error(`Falta la clave ${jsonName}`); return legacy;
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function decrypt(cipher: string, iv: string) {
  const raw = Deno.env.get("ZERNIO_ENC_KEY"); if (!raw) throw new Error("Falta configurar ZERNIO_ENC_KEY");
  const key = await crypto.subtle.importKey("raw", unb64(raw), "AES-GCM", false, ["decrypt"]);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(cipher)));
}
async function calGet(token: string, url: string) {
  const r = await fetch(url.startsWith("http") ? url : "https://api.calendly.com" + url, { headers: { Authorization: `Bearer ${token}` } });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b?.message || b?.title || `Calendly respondió ${r.status}`);
  return b;
}
const igOf = (s: unknown) => String(s ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").slice(0, 60);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  try {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, envKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json(req, { error: "Inicia sesión primero" }, 401);
    const { data: prof } = await admin.from("profiles").select("is_team, is_setter").eq("id", user.id).maybeSingle();
    if (!prof?.is_team && !prof?.is_setter) return json(req, { error: "Tu cuenta no tiene acceso a la agenda" }, 403);

    const { from, to } = await req.json().catch(() => ({}));
    const now = Date.now();
    let a = new Date(from), b = new Date(to);
    if (isNaN(+a)) a = new Date(now - 7 * 864e5);
    if (isNaN(+b) || b <= a) b = new Date(+a + 42 * 864e5);
    if (+b - +a > 70 * 864e5) b = new Date(+a + 70 * 864e5);

    // Conexiones de Calendly de las cuentas del equipo
    const { data: team } = await admin.from("profiles").select("id").eq("is_team", true);
    const ids = (team ?? []).map((t: any) => t.id);
    const { data: conns } = ids.length ? await admin.from("calendly_connections").select("key_cipher, key_iv, user_uri").in("user_id", ids) : { data: [] };
    if (!conns?.length) return json(req, { connected: false, events: [] });

    const seen = new Set<string>(), events: any[] = [], avisos: string[] = [];
    for (const c of conns) {
      try {
        const token = await decrypt(c.key_cipher, c.key_iv);
        let url: string | null = `/scheduled_events?user=${encodeURIComponent(c.user_uri)}&min_start_time=${encodeURIComponent(a.toISOString())}&max_start_time=${encodeURIComponent(b.toISOString())}&count=100&sort=start_time:asc`;
        let pages = 0;
        while (url && pages < 4) {
          const page = await calGet(token, url);
          const evs = page?.collection ?? [];
          const invs = await Promise.all(evs.map((ev: any) => calGet(token, `${ev.uri}/invitees?count=10`).catch(() => null)));
          evs.forEach((ev: any, k: number) => {
            if (seen.has(ev.uri)) return; seen.add(ev.uri);
            for (const i of invs[k]?.collection ?? []) {
              const qa = (i.questions_and_answers ?? []) as any[];
              const ig = igOf(qa.find((q) => /instagram|\big\b|usuario/i.test(q.question ?? ""))?.answer);
              const phone = i.text_reminder_number || qa.find((q) => /whats|tel[eé]fono|celular|n[uú]mero/i.test(q.question ?? ""))?.answer || "";
              const past = new Date(ev.start_time).getTime() < now;
              const status = ev.status === "canceled" || i.status === "canceled" ? "cancelada" : i.rescheduled ? "reagendada" : !past ? "agendada" : i.no_show ? "no_show" : "realizada";
              events.push({ id: String(i.uri ?? ev.uri).split("/").pop(), start: ev.start_time, end: ev.end_time, event: String(ev.name ?? "").slice(0, 80),
                name: String(i.name ?? "").slice(0, 120), email: String(i.email ?? "").slice(0, 160), phone: String(phone).slice(0, 40), ig, status });
            }
          });
          url = page?.pagination?.next_page ?? null; pages++;
        }
      } catch (e) { avisos.push((e as Error).message); }
    }
    events.sort((x, y) => String(x.start).localeCompare(String(y.start)));
    return json(req, { connected: true, from: a.toISOString(), to: b.toISOString(), events, avisos });
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "Error inesperado" }, 500);
  }
});
