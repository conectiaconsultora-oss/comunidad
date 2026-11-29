// Conect.AI — función "miembros"
// Solo el equipo puede usarla: lista miembros, crea accesos con contraseña generada y genera contraseñas nuevas.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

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

// Contraseña fácil de dictar: 3 bloques de 4, sin caracteres que se confunden (0/O, 1/l/I)
function newPassword() {
  const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint32Array(12));
  const chars = Array.from(bytes, (b) => abc[b % abc.length]);
  // garantiza al menos un número
  if (!chars.some((c) => /\d/.test(c))) chars[11] = String(2 + (bytes[0] % 8));
  return `${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8).join("")}`;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json(req, { error: "Inicia sesión primero" }, 401);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, envKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json(req, { error: "Inicia sesión primero" }, 401);
  const { data: me } = await admin.from("profiles").select("is_team").eq("id", user.id).maybeSingle();
  if (!me?.is_team) return json(req, { error: "Solo el equipo puede gestionar miembros" }, 403);

  const { action, email, name, user_id } = await req.json().catch(() => ({}));
  try {
    if (action === "list") {
      const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (error) throw error;
      const { data: profiles } = await admin.from("profiles").select("id, name, is_team");
      const byId = Object.fromEntries((profiles ?? []).map((p) => [p.id, p]));
      return json(req, {
        members: data.users.map((u) => ({
          id: u.id, email: u.email, name: byId[u.id]?.name ?? "", is_team: !!byId[u.id]?.is_team,
          created_at: u.created_at, last_sign_in_at: u.last_sign_in_at ?? null,
        })).sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? "")),
      });
    }

    if (action === "create") {
      const mail = String(email ?? "").trim().toLowerCase();
      const nm = String(name ?? "").trim().slice(0, 60);
      if (!EMAIL.test(mail)) return json(req, { error: "Ese correo no es válido" }, 400);
      const password = newPassword();
      const { data, error } = await admin.auth.admin.createUser({
        email: mail, password, email_confirm: true, user_metadata: nm ? { name: nm } : {},
      });
      if (error) {
        const exists = /already|registered|exists/i.test(error.message);
        return json(req, { error: exists ? "Ese correo ya tiene acceso. Usa «Nueva contraseña» en su fila." : error.message }, 400);
      }
      return json(req, { id: data.user.id, email: mail, name: nm, password });
    }

    if (action === "reset") {
      if (typeof user_id !== "string" || !user_id) return json(req, { error: "Falta el miembro" }, 400);
      const password = newPassword();
      const { data, error } = await admin.auth.admin.updateUserById(user_id, { password });
      if (error) throw error;
      return json(req, { id: user_id, email: data.user.email, password });
    }

    return json(req, { error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "Error inesperado" }, 500);
  }
});
