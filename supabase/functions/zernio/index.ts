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
  const { action, apiKey, from, to, scope, full } = await req.json().catch(() => ({}));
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
            likes: n(a.likes), comments: n(a.comments), shares: n(a.shares), saves: n(a.saves),
            thumb: p.thumbnailUrl ?? p.analytics?.thumbnailUrl ?? (p.mediaItems ?? []).find((m: any) => m?.thumbnailUrl || m?.url)?.thumbnailUrl ?? null,
          };
        }),
      });
    }

    // ───────── Calendly ─────────
    const cal = () => admin.from("calendly_connections");
    async function calGet(token: string, url: string) {
      const r = await fetch(url.startsWith("http") ? url : "https://api.calendly.com" + url, { headers: { Authorization: `Bearer ${token}` } });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(b?.message || b?.title || `Calendly respondió ${r.status}`), { status: r.status });
      return b;
    }
    if (action === "calendly_status") {
      const { data } = await cal().select("user_name, last_sync_at, connected_at").eq("user_id", user.id).maybeSingle();
      return json(req, { connected: !!data, name: data?.user_name ?? "", last_sync_at: data?.last_sync_at ?? null });
    }
    if (action === "calendly_connect") {
      const token = String(apiKey ?? "").trim();
      if (token.length < 20 || token.length > 2000) return json(req, { error: "Ese token no parece válido" }, 400);
      let me;
      try { me = (await calGet(token, "/users/me")).resource; }
      catch (e) { return json(req, { error: (e as any).status === 401 ? "Calendly rechazó el token. Revisa que esté bien copiado." : (e as Error).message }, 400); }
      const enc = await encrypt(token);
      const { error } = await cal().upsert({ user_id: user.id, ...enc, user_uri: me.uri, user_name: me.name ?? "", connected_at: new Date().toISOString() });
      if (error) throw error;
      return json(req, { connected: true, name: me.name ?? "" });
    }
    if (action === "calendly_disconnect") {
      await cal().delete().eq("user_id", user.id);
      return json(req, { connected: false });
    }

    // Muestra la forma de los datos de Zernio (solo nombres de campos y marcas, sin textos) para ajustar la clasificación
    if (action === "inbox_shape") {
      const zrow = await readRow(); if (!zrow) return json(req, { error: "Sin Zernio" }, 400);
      const zkey = await decrypt(zrow.key_cipher, zrow.key_iv);
      const acc = ((await zget(zkey, "/accounts"))?.accounts ?? []).find((a: any) => a.platform === "instagram");
      const accountId = acc?._id ?? acc?.id;
      const page = await zget(zkey, "/inbox/conversations", { accountId, limit: "8" });
      const convs = page?.data ?? page?.conversations ?? [];
      const shape = (o: any, depth = 0): any => {
        if (o === null || typeof o !== "object") return o === null ? "null" : typeof o === "string" ? (o.length > 40 ? "str" : (/story|ad|referral|reply|share|media|text|incoming|outgoing|image|video/i.test(o) ? o : "str")) : typeof o;
        if (Array.isArray(o)) return o.length ? [shape(o[0], depth + 1)] : [];
        if (depth > 3) return "obj";
        return Object.fromEntries(Object.entries(o).filter(([k]) => !/^(text|message|body|content|name|username|caption|title)$/i.test(k)).map(([k, v]) => [k, shape(v, depth + 1)]));
      };
      const out: any[] = [];
      for (const c of convs.slice(0, 8)) {
        const mm = await zget(zkey, `/inbox/conversations/${encodeURIComponent(c.id ?? c._id)}/messages`, { accountId, limit: "6" }).catch(() => null);
        out.push({ conv: shape(c), msgs: (mm?.data ?? mm?.messages ?? []).slice(0, 6).map((m: any) => shape(m)) });
      }
      return json(req, { sample: out });
    }

    // ───────── Sincronizar leads (Instagram + Calendly) ─────────
    if (action === "sync_leads") {
      if (agency) return json(req, { error: "La sincronización usa el espacio Conect.AI Equipo" }, 400);
      const zrow = await readRow();
      if (!zrow) return json(req, { error: "Primero conecta Zernio en Contenido" }, 400);
      const zkey = await decrypt(zrow.key_cipher, zrow.key_iv);
      const since = new Date(Date.now() - 90 * 864e5);
      const leadsMap = new Map<string, any>();       // ext_id → fila
      const byUser = new Map<string, string>();      // usuario IG → ext_id
      const norm = (u: unknown) => String(u ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").toLowerCase();
      const ts = (v: unknown) => { const d = v ? new Date(String(v)) : null; return d && !isNaN(+d) ? d.toISOString() : null; };
      const minIso = (a: string | null, b: string | null) => !a ? b : !b ? a : (a < b ? a : b);
      const maxIso = (a: string | null, b: string | null) => !a ? b : !b ? a : (a > b ? a : b);
      const stats = { conversaciones: 0, comentarios: 0, calendly: 0, nuevos: 0, actualizados: 0, avisos: [] as string[] };

      const t0 = Date.now(), budgetMs = 105000;
      const { data: prevRows } = await admin.from("leads").select("ext_id, last_contact_at, channel, calendly_sent_at").eq("user_id", user.id).eq("team_shared", false).not("ext_id", "is", null);
      const prev = new Map((prevRows ?? []).map((r: any) => [r.ext_id, r]));
      let paused = false;
      // Zernio limita las lecturas: si pide esperar, esperamos una vez (dentro del tiempo disponible)
      const zgetSafe = async (path: string, params: Record<string, string>) => {
        try { return await zget(zkey, path, params); }
        catch (e) {
          const m = /retry after (\d+)/i.exec((e as Error).message);
          if (m && Date.now() - t0 + (+m[1] + 2) * 1000 < budgetMs) { await new Promise((r) => setTimeout(r, (+m[1] + 1) * 1000)); return await zget(zkey, path, params); }
          throw e;
        }
      };
      const accs = ((await zget(zkey, "/accounts"))?.accounts ?? []).filter((a: any) => a.platform === "instagram");
      const ownNames = new Set(accs.map((a: any) => norm(a.username)));

      // 1) Comentarios en publicaciones recientes → prospectos orgánicos
      const commenters = new Map<string, { name: string; at: string | null }>();
      for (const a of accs) {
        const accountId = a._id ?? a.id;
        try {
          const posts = await zget(zkey, "/inbox/comments", { accountId, limit: "15" });
          const list = posts?.data ?? posts?.posts ?? posts?.comments ?? [];
          for (const p of list.slice(0, 15)) {
            const postId = p.postId ?? p._id ?? p.id; if (!postId) continue;
            const th = await zget(zkey, `/inbox/comments/${encodeURIComponent(postId)}`, { accountId, limit: "100" }).catch(() => null);
            for (const c of th?.comments ?? th?.data ?? []) {
              const au = c.from ?? c.author ?? c.user ?? {};
              const un = norm(au.username ?? au.handle ?? au.name);
              if (!un || ownNames.has(un)) continue;
              const at = ts(c.createdTime ?? c.createdAt ?? c.timestamp);
              const prev = commenters.get(un);
              commenters.set(un, { name: au.name ?? au.username ?? un, at: minIso(prev?.at ?? null, at) });
              stats.comentarios++;
            }
          }
        } catch (e) { stats.avisos.push("Comentarios: " + (e as Error).message); }
      }

      // 2) Conversaciones de DM → canal (anuncio / historia / comentario / dm), seguidor y envío de Calendly
      for (const a of accs) {
        const accountId = a._id ?? a.id;
        let cursor = "", pages = 0;
        try {
          do {
            const page = await zgetSafe("/inbox/conversations", { accountId, limit: "50", ...(cursor ? { cursor } : {}) });
            const convs = page?.data ?? page?.conversations ?? [];
            for (const c of convs) {
              const last = ts(c.lastMessageAt ?? c.updatedTime ?? c.updatedAt ?? c.lastMessage?.createdAt);
              if (last && new Date(last) < since) continue;
              const p = c.participant ?? c.contact ?? (c.participants ?? []).find((x: any) => !ownNames.has(norm(x.username))) ?? {};
              const un = norm(p.username ?? c.participantUsername);
              const name = p.name ?? c.participantName ?? un;
              const prof = p.instagramProfile ?? c.instagramProfile ?? {};
              const ext = "ig:" + (c.id ?? c._id);
              const old = prev.get(ext);
              // Anuncio: Zernio marca la conversación con adAttribution cuando empezó desde un anuncio
              let channel = c.adAttribution ? "anuncio" : "dm", first: string | null = ts(c.createdAt), calSent: string | null = old?.calendly_sent_at ?? null;
              let fromMsgs = false;
              const changed = full || !old || !old.last_contact_at || (last && last > old.last_contact_at);
              if (changed && !paused && Date.now() - t0 < budgetMs) {
                try {
                  const mm = await zgetSafe(`/inbox/conversations/${encodeURIComponent(c.id ?? c._id)}/messages`, { accountId, limit: "50" });
                  const msgs = mm?.data ?? mm?.messages ?? [];
                  fromMsgs = true;
                  for (const m of msgs) {
                    const at = ts(m.createdAt ?? m.sentAt ?? m.timestamp);
                    first = minIso(first, at);
                    const incoming = (m.direction ?? (m.isOutgoing ? "outgoing" : "incoming")) !== "outgoing";
                    const atts = JSON.stringify((m.attachments ?? []).map((a: any) => [a.type, a.originalType]));
                    if (incoming && (m.referral || m.adId || m.metadata?.referral || m.metadata?.adId)) channel = "anuncio";
                    else if (incoming && channel !== "anuncio" && (m.isStoryMention === true || m.storyReply || m.replyToStory || m.metadata?.storyId || m.metadata?.story || /story/i.test(atts))) channel = "historia";
                    if (!incoming && /calendly\.com\//i.test(String(m.text ?? m.message ?? ""))) calSent = minIso(calSent, at);
                  }
                } catch (e) { paused = true; stats.avisos.push("Mensajes: " + (e as Error).message); }
              }
              if (!fromMsgs && old?.channel && channel === "dm") channel = old.channel;   // sin leer mensajes, conservamos lo que ya sabíamos
              if (channel === "dm" && un && commenters.has(un)) channel = "comentario";
              leadsMap.set(ext, {
                ext_id: ext, ig_username: un || null, name: String(name || un || "Lead de Instagram").slice(0, 120), channel,
                follower: typeof prof.isFollower === "boolean" ? prof.isFollower : null,
                first_contact_at: first, last_contact_at: last, calendly_sent_at: calSent, source: "Instagram", recomputed: fromMsgs,
              });
              if (un) byUser.set(un, ext);
              stats.conversaciones++;
            }
            cursor = page?.pagination?.nextCursor ?? page?.nextCursor ?? "";
            pages++;
          } while (cursor && pages < 6 && Date.now() - t0 < budgetMs);
        } catch (e) { stats.avisos.push("Mensajes: " + (e as Error).message); }
      }
      // Quien solo comentó (nunca escribió por DM) también es prospecto
      for (const [un, v] of commenters) {
        if (byUser.has(un)) continue;
        const ext = "igc:" + un;
        leadsMap.set(ext, { ext_id: ext, ig_username: un, name: String(v.name).slice(0, 120), channel: "comentario", follower: null,
          first_contact_at: v.at, last_contact_at: v.at, calendly_sent_at: null, source: "Instagram" });
        byUser.set(un, ext);
      }

      // 3) Calendly: agendadas, asistidas, no-shows y canceladas, unidas por la pregunta de Instagram
      const calendly: any[] = [];
      const { data: crow } = await cal().select("key_cipher, key_iv, user_uri").eq("user_id", user.id).maybeSingle();
      if (crow) {
        try {
          const ctoken = await decrypt(crow.key_cipher, crow.key_iv);
          let url: string | null = `/scheduled_events?user=${encodeURIComponent(crow.user_uri)}&min_start_time=${encodeURIComponent(since.toISOString())}&count=100&sort=start_time:desc`;
          let n = 0;
          while (url && n < 3) {
            const page = await calGet(ctoken, url);
            for (const ev of page?.collection ?? []) {
              const inv = await calGet(ctoken, `${ev.uri}/invitees?count=10`).catch(() => null);
              for (const i of inv?.collection ?? []) {
                const qa = (i.questions_and_answers ?? []).find((q: any) => /instagram|\big\b|usuario/i.test(q.question ?? ""));
                const past = new Date(ev.start_time) < new Date();
                const status = ev.status === "canceled" || i.status === "canceled" ? "cancelada" : !past ? "agendada" : i.no_show ? "no_show" : "asistio";
                calendly.push({ ig: norm(qa?.answer), name: i.name, email: i.email, at: ts(ev.start_time), status, event: ev.name });
              }
            }
            url = page?.pagination?.next_page ?? null; n++;
          }
          await cal().update({ last_sync_at: new Date().toISOString() }).eq("user_id", user.id);
        } catch (e) { stats.avisos.push("Calendly: " + (e as Error).message); }
      }
      // La llamada más reciente de cada persona manda
      calendly.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const seenCal = new Set<string>();
      for (const c of calendly) {
        const key = c.ig || ("mail:" + String(c.email).toLowerCase());
        if (seenCal.has(key)) continue; seenCal.add(key);
        stats.calendly++;
        const ext = c.ig ? byUser.get(c.ig) : undefined;
        if (ext) Object.assign(leadsMap.get(ext), { call_status: c.status, call_at: c.at });
        else {
          const e2 = c.ig ? "igc:" + c.ig : "cal:" + String(c.email).toLowerCase();
          leadsMap.set(e2, { ext_id: e2, ig_username: c.ig || null, name: String(c.name || c.email).slice(0, 120), channel: "calendly", follower: null,
            first_contact_at: c.at, last_contact_at: c.at, calendly_sent_at: null, call_status: c.status, call_at: c.at, source: "Calendly", contact: c.email ?? "" });
        }
      }

      // 4) Guardar sin pisar lo que el equipo cambió a mano
      const rows = [...leadsMap.values()].map(({ recomputed, ...r }: any) => ({ ...r, _re: recomputed }));
      const { data: existing } = await admin.from("leads").select("id, ext_id, stage, channel, won_at, calendly_sent_at, call_status, first_contact_at")
        .eq("user_id", user.id).eq("team_shared", false).not("ext_id", "is", null);
      const ex = new Map((existing ?? []).map((r: any) => [r.ext_id, r]));
      for (const r of rows) {
        const old = ex.get(r.ext_id);
        const callStage = r.call_status === "agendada" || r.call_status === "asistio" ? "venta" : r.call_status === "no_show" ? "no_show" : null;
        if (!old) {
          const { _re, ...ins } = r;
          const { error } = await admin.from("leads").insert({ ...ins, user_id: user.id, team_shared: false, auto: true, stage: callStage ?? "discovery",
            contact: r.contact ?? (r.ig_username ? "@" + r.ig_username : ""), created_at: r.first_contact_at ?? new Date().toISOString() });
          if (!error) stats.nuevos++; else stats.avisos.push("Guardar: " + error.message);
        } else {
          const upd: any = { last_contact_at: r.last_contact_at, follower: r.follower ?? undefined,
            calendly_sent_at: old.calendly_sent_at ?? r.calendly_sent_at, first_contact_at: minIso(old.first_contact_at, r.first_contact_at) };
          if (full && r._re) upd.channel = r.channel;
          else if (!old.channel || old.channel === "dm" || old.channel === "comentario") upd.channel = r.channel === "dm" ? (old.channel ?? "dm") : r.channel;
          if (r.call_status) { upd.call_status = r.call_status; upd.call_at = r.call_at;
            if (callStage && !old.won_at && ["discovery", "venta", "no_show"].includes(old.stage)) upd.stage = callStage; }
          Object.keys(upd).forEach((k) => upd[k] === undefined && delete upd[k]);
          const { error } = await admin.from("leads").update(upd).eq("id", old.id);
          if (!error) stats.actualizados++;
        }
      }
      return json(req, { ok: true, parcial: paused || Date.now() - t0 >= budgetMs, ...stats });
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
      // Creativos: cada anuncio con sus métricas (del árbol) y su pieza (de la lista de anuncios)
      const flat: any[] = [];
      for (const c of tree?.campaigns ?? []) for (const s2 of c.adSets ?? []) for (const ad of s2.ads ?? [])
        flat.push({ id: ad._id ?? ad.id, platformAdId: ad.platformAdId ?? null, name: ad.name ?? "(sin nombre)", status: ad.status ?? "",
          campaign: c.campaignName ?? c.name ?? "", adSet: s2.adSetName ?? s2.name ?? "",
          spend: n(ad.metrics?.spend), impressions: n(ad.metrics?.impressions), clicks: n(ad.metrics?.clicks), reach: n(ad.metrics?.reach), conversions: n(ad.metrics?.conversions) });
      try {
        const list = await zget(key, "/ads", { accountId, limit: "200" });
        const rowsAds = list?.ads ?? list?.data ?? [];
        const byId = new Map(rowsAds.map((x: any) => [String(x._id ?? x.id), x]));
        const byPlat = new Map(rowsAds.map((x: any) => [String(x.platformAdId ?? ""), x]));
        for (const f of flat) {
          const x: any = byId.get(String(f.id)) ?? byPlat.get(String(f.platformAdId ?? "")) ?? {};
          const cr = x.creative ?? x.adCreative ?? {};
          f.thumb = cr.thumbnailUrl ?? cr.thumbnail_url ?? cr.imageUrl ?? cr.image_url ?? x.thumbnailUrl ?? x.imageUrl ?? null;
          f.video = cr.videoUrl ?? cr.video_url ?? x.videoUrl ?? null;
          f.isVideo = !!(f.video || /video/i.test(String(cr.type ?? cr.mediaType ?? x.mediaType ?? cr.object_type ?? "")) || cr.videoId || cr.video_id);
          f.link = x.previewUrl ?? x.previewShareableLink ?? cr.instagramPermalinkUrl ?? cr.instagram_permalink_url ?? x.permalinkUrl ?? f.video ?? null;
          f.text = String(cr.body ?? cr.primaryText ?? cr.message ?? x.body ?? "").slice(0, 160);
          f.headline = String(cr.headline ?? cr.title ?? x.headline ?? "").slice(0, 100);
        }
      } catch (_) { /* sin piezas: mostramos solo las métricas */ }
      const ads = flat.filter((f) => f.spend > 0 || f.impressions > 0).sort((a, b) => b.spend - a.spend).slice(0, 60);
      return json(req, {
        connected: true, adsConnected: true, fromDate, toDate, currency,
        account: { name: adsAcc.displayName ?? adsAcc.username ?? adsAcc.name ?? "Meta Ads", platform: adsAcc.platform },
        days: Object.values(days).sort((a: any, b: any) => a.date.localeCompare(b.date)), campaigns, ads,
      });
    }

    return json(req, { error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "Error inesperado" }, 500);
  }
});
