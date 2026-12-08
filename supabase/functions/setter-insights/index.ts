// Conect.AI — función "setter-insights"
// Lee las conversaciones del setter de Instagram y le pide a Claude un análisis:
// objeciones, dónde se caen, errores del agente, qué funciona y qué cambiar.
// El análisis corre en segundo plano y se guarda en public.setter_analisis; la app lo va consultando.
// Secretos: ANTHROPIC_API_KEY (el mismo del setter). Se despliega con verificación de JWT apagada:
// la función valida la sesión y que la persona sea del equipo.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import Anthropic from "npm:@anthropic-ai/sdk";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const ALLOWED_ORIGINS = ["https://conectiaconsultora-oss.github.io"];
const MAX_CHARS = 90_000;        // tope de texto de conversaciones que se le pasa al modelo
const MAX_CONVERSACIONES = 120;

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
const cleanKey = (name: string) => (Deno.env.get(name) ?? "").replace(/\s+/g, "");

const ESTADO: Record<string, string> = {
  activo: "conversando", agendado: "agendó", nutrir: "nutrir (no califica por ahora)",
  descartado: "descartado", pausado: "pasó al equipo",
};
const ROL: Record<string, string> = { user: "Lead", bot: "Agente", human: "Equipo" };

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resumen", "objeciones", "donde_se_caen", "preguntas_frecuentes", "senales_de_compra",
    "errores_del_agente", "lo_que_funciona", "palabras_del_lead", "recomendaciones"],
  properties: {
    resumen: { type: "string", description: "3 a 5 frases: qué está pasando en los chats y lo más importante a corregir" },
    objeciones: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["objecion", "frecuencia", "ejemplo", "como_responder"],
        properties: {
          objecion: { type: "string" },
          frecuencia: { type: "string", enum: ["alta", "media", "baja"] },
          ejemplo: { type: "string", description: "Cita corta y literal de un lead" },
          como_responder: { type: "string", description: "Respuesta concreta que el agente debería dar" },
        },
      },
    },
    donde_se_caen: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["momento", "cuantas", "por_que"],
        properties: {
          momento: { type: "string", description: "Etapa del guión donde la conversación se corta" },
          cuantas: { type: "integer", description: "Cuántas conversaciones aproximadamente" },
          por_que: { type: "string" },
        },
      },
    },
    preguntas_frecuentes: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["pregunta", "veces"],
        properties: { pregunta: { type: "string" }, veces: { type: "integer" } },
      },
    },
    senales_de_compra: { type: "array", items: { type: "string" } },
    errores_del_agente: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["problema", "ejemplo", "mejora"],
        properties: {
          problema: { type: "string" },
          ejemplo: { type: "string", description: "Cita corta del agente o de la situación" },
          mejora: { type: "string", description: "Cambio concreto al guión o al prompt" },
        },
      },
    },
    lo_que_funciona: { type: "array", items: { type: "string" } },
    palabras_del_lead: { type: "array", items: { type: "string" }, description: "Frases literales de dolores y deseos, útiles para copy y anuncios" },
    recomendaciones: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["accion", "impacto"],
        properties: { accion: { type: "string" }, impacto: { type: "string", enum: ["alto", "medio", "bajo"] } },
      },
    },
  },
};

const SYSTEM = `Eres analista de ventas de Conect.AI, un programa de 3 meses que enseña a crear una agencia de IA (para editores, community managers y gente de marketing).
Un agente de IA atiende los DMs de Instagram con un guión de setteo: conecta, califica (situación, dolor, meta, por qué ahora, compromiso, si puede invertir, si decide solo) y lleva a agendar una llamada por Calendly. Si no califica, lo marca para "nutrir"; si algo se complica, lo pasa al equipo.
Vas a leer conversaciones reales y entregar un análisis accionable para el equipo de ventas y para mejorar el prompt del agente.
Reglas:
- Basa todo en lo que aparece en los chats. No inventes datos; si algo no aparece, deja la lista vacía o dilo en el resumen.
- Las citas deben ser literales y cortas (máximo 20 palabras). No incluyas nombres, teléfonos ni correos en las citas.
- Las recomendaciones deben ser concretas: qué cambiar en el guión, qué mensaje mandar, qué dejar de hacer. Ordénalas de mayor a menor impacto.
- Escribe en español neutro, directo, sin relleno.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json(req, { error: "Inicia sesión primero" }, 401);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, envKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json(req, { error: "Inicia sesión primero" }, 401);
  const { data: prof } = await admin.from("profiles").select("is_team").eq("id", user.id).maybeSingle();
  if (!prof?.is_team) return json(req, { error: "Solo el equipo puede analizar los chats" }, 403);

  const body = await req.json().catch(() => ({}));
  const dias = Math.min(90, Math.max(1, Number(body?.dias) || 30));

  // Un análisis a la vez: si hay uno en curso de hace menos de 5 minutos, se devuelve ese
  const { data: running } = await admin.from("setter_analisis").select("id")
    .eq("status", "generando").gte("created_at", new Date(Date.now() - 5 * 60e3).toISOString()).limit(1).maybeSingle();
  if (running) return json(req, { id: running.id, status: "generando" });

  const transcript = await buildTranscript(admin, dias);
  if (!transcript.conversaciones) return json(req, { error: "No hay conversaciones con mensajes en este periodo" }, 400);

  const { data: row, error } = await admin.from("setter_analisis").insert({
    created_by: user.id, dias, conversaciones: transcript.conversaciones, mensajes: transcript.mensajes,
  }).select("id").single();
  if (error) return json(req, { error: error.message }, 500);

  EdgeRuntime.waitUntil(analyze(admin, row.id, dias, transcript));
  return json(req, { id: row.id, status: "generando" });
});

type Transcript = { text: string; conversaciones: number; mensajes: number; totales: Record<string, number> };

async function buildTranscript(db: SupabaseClient, dias: number): Promise<Transcript> {
  const since = new Date(Date.now() - dias * 864e5).toISOString();
  const { data: leads } = await db.from("setter_leads")
    .select("conversation_id, status, status_reason, perfil, ficha, link_sent_at, booked_at, created_at")
    .gte("created_at", since).order("created_at", { ascending: false }).limit(500);
  const totales: Record<string, number> = {};
  for (const l of leads ?? []) totales[l.status] = (totales[l.status] ?? 0) + 1;

  const parts: string[] = [];
  let chars = 0, conversaciones = 0, mensajes = 0;
  for (const l of leads ?? []) {
    if (conversaciones >= MAX_CONVERSACIONES || chars >= MAX_CHARS) break;
    const { data: msgs } = await db.from("setter_messages").select("role, text")
      .eq("conversation_id", l.conversation_id).order("created_at", { ascending: true }).limit(80);
    if (!msgs || msgs.length < 2) continue;
    const ficha = Object.entries(l.ficha ?? {}).filter(([k]) => k !== "notas").map(([k, v]) => `${k}: ${String(v).slice(0, 120)}`).join("; ");
    const head = `### Conversación ${conversaciones + 1} · estado: ${ESTADO[l.status] ?? l.status}` +
      (l.status_reason ? ` (${String(l.status_reason).slice(0, 120)})` : "") +
      (l.perfil ? ` · perfil: ${l.perfil}` : "") + (l.link_sent_at ? " · recibió el link" : "") + (l.booked_at ? " · agendó" : "") +
      (ficha ? `\nFicha: ${ficha}` : "");
    const lines = msgs.map((m) => `${ROL[m.role] ?? m.role}: ${String(m.text ?? "").replace(/\s+/g, " ").slice(0, 600)}`);
    const block = `${head}\n${lines.join("\n")}`;
    if (chars + block.length > MAX_CHARS && conversaciones > 0) break;
    parts.push(block); chars += block.length; conversaciones++; mensajes += msgs.length;
  }
  return { text: parts.join("\n\n"), conversaciones, mensajes, totales };
}

async function analyze(db: SupabaseClient, id: number, dias: number, t: Transcript) {
  try {
    const client = new Anthropic({ apiKey: cleanKey("ANTHROPIC_API_KEY") });
    const resumenEstados = Object.entries(t.totales).map(([k, v]) => `${ESTADO[k] ?? k}: ${v}`).join(", ");
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{
        role: "user",
        content: `Periodo: últimos ${dias} días. Estados de todas las conversaciones del periodo: ${resumenEstados}.\n` +
          `Te paso ${t.conversaciones} conversaciones (las más recientes con al menos 2 mensajes).\n\n${t.text}`,
      }],
    } as any);
    if (response.stop_reason === "refusal") throw new Error("El modelo no pudo analizar estas conversaciones");
    if (response.stop_reason === "max_tokens") throw new Error("El análisis quedó incompleto; prueba con menos días");
    const text = response.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    const resultado = JSON.parse(text);
    await db.from("setter_analisis").update({ status: "listo", resultado, finished_at: new Date().toISOString() }).eq("id", id);
  } catch (e) {
    console.error("setter-insights:", e);
    await db.from("setter_analisis").update({
      status: "error", error: String((e as Error).message ?? e).slice(0, 500), finished_at: new Date().toISOString(),
    }).eq("id", id);
  }
}
