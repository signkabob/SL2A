/**
 * SL2A shared-access proxy (Cloudflare Worker).
 *
 * Lets visitors use SL2A without their own API keys, WITHOUT the keys ever
 * reaching a browser. The keys live here as encrypted Worker secrets:
 *
 *   SIGN_SPEAK_SECRET_KEY  s8k_sk_… or s8k_pk_…  mints one-session Sign-Speak client secrets
 *   FAL_KEY                          short-lived fal realtime tokens + the final painting
 *   GEMINI_API_KEY                   Gemini text (scene composer) and images
 *   TURNSTILE_SECRET       optional  Cloudflare Turnstile bot check on /session
 *
 * A provider whose secret is not set is simply not offered (see GET /health).
 *
 * Every recording starts with POST /session, which checks the bot test and the
 * limits and returns a TICKET (valid 5 minutes). Every paid call needs a ticket
 * and spends from its small budget, so one recording can only cost so much:
 *
 *   per ticket   2 Sign-Speak sessions, 3 fal realtime tokens, 6 fal images, 16 Gemini calls
 *   per visitor  RECORDINGS_PER_HOUR tickets per hour (by hashed IP address)
 *   overall      RECORDINGS_PER_DAY tickets per day (UTC)
 *
 * Only requests from ALLOWED_ORIGINS are answered. (Origin stops other websites
 * from using this proxy in a browser; scripts can fake it, which is what the bot
 * test and the limits are for. Set spending limits at fal and Google as well.)
 *
 * Video never passes through here: the browser streams straight to Sign-Speak
 * (WebRTC) and fal (WebSocket) once it has its one-session secret / token.
 */

import { DurableObject } from 'cloudflare:workers';

const TICKET_TTL_MS = 5 * 60_000;
const BUDGET = { signspeak: 2, falToken: 3, falSubmit: 6, gemini: 16 };

const SIGN_SPEAK_MODELS = ['iris.5.glance', 'iris.5.view', 'iris.5.gaze'];
const SIGN_SPEAK_BETAS = ['slr-continuous', 'sign-activity-detection'];
const FAL_REALTIME_APP = 'flux-2'; // fal-ai/flux-2/klein/realtime
// The final painting (the second one: pages opened before the switch to FLUX.2).
const FAL_SUBMIT_PATHS = ['/fal-ai/flux-2', '/fal-ai/flux/dev/image-to-image'];
const FAL_REQUEST_PREFIXES = ['/fal-ai/flux-2/requests/', '/fal-ai/flux/requests/'];
const GEMINI_MODELS = ['gemini-3.1-flash-image', 'gemini-2.5-flash-image', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'];

const upstream = (env) => ({
  signSpeak: env.UPSTREAM_SIGN_SPEAK || 'https://api.sign-speak.com/v1',
  falRest: env.UPSTREAM_FAL_REST || 'https://rest.alpha.fal.ai',
  falHosts: (env.UPSTREAM_FAL_HOSTS || 'https://queue.fal.run,https://fal.run').split(','),
  gemini: env.UPSTREAM_GEMINI || 'https://generativelanguage.googleapis.com',
  turnstile: env.UPSTREAM_TURNSTILE || 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = okOrigin
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
          'Access-Control-Allow-Headers':
            'content-type, accept, authorization, x-sl2a-ticket, x-fal-target-url, x-fal-queue-priority, x-goog-api-key, x-goog-api-client, sign-speak-beta',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        }
      : { Vary: 'Origin' };
    const json = (body, status = 200, extra = {}) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors, ...extra } });

    if (request.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    // /health is safe to open in a browser tab (no Origin): it only says which providers are on.
    const health = url.pathname === '/health' && request.method === 'GET';
    if (!okOrigin && !health) return json({ error: 'origin not allowed' }, 403);

    const limiter = env.LIMITER.get(env.LIMITER.idFromName('global'));
    const up = upstream(env);
    // Pass an upstream answer back (status + body), with our CORS headers.
    const relay = async (res) => {
      const h = new Headers(cors);
      const ct = res.headers.get('Content-Type');
      if (ct) h.set('Content-Type', ct);
      return new Response(res.body, { status: res.status, headers: h });
    };
    const spend = async (kind) => {
      const r = await limiter.use(request.headers.get('X-SL2A-Ticket') || '', kind, BUDGET[kind] ?? 0, Date.now());
      return r.ok ? null : json({ error: r.error }, r.error === 'ticket budget used up' ? 429 : 401);
    };

    try {
      // ---- What is offered -------------------------------------------------
      if (health) {
        return json({
          signspeak: !!env.SIGN_SPEAK_SECRET_KEY,
          fal: !!env.FAL_KEY,
          gemini: !!env.GEMINI_API_KEY,
          turnstile: !!env.TURNSTILE_SECRET,
          perHour: Number(env.RECORDINGS_PER_HOUR || 6),
        });
      }

      // ---- One ticket per recording --------------------------------------
      if (url.pathname === '/session' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        if (env.TURNSTILE_SECRET) {
          const form = new FormData();
          form.append('secret', env.TURNSTILE_SECRET);
          form.append('response', String(body.turnstile || ''));
          form.append('remoteip', ip);
          const v = await fetch(up.turnstile, { method: 'POST', body: form }).then((r) => r.json());
          if (!v.success) return json({ error: 'bot check failed; reload the page and try again' }, 403);
        }
        const ipKey = await sha256(`${ip}|${env.IP_SALT || 'sl2a'}`);
        const r = await limiter.open(ipKey, Number(env.RECORDINGS_PER_HOUR || 6), Number(env.RECORDINGS_PER_DAY || 150), Date.now());
        if (!r.ok) return json({ error: r.error }, 429, r.retryAfter ? { 'Retry-After': String(r.retryAfter) } : {});
        return json({ ticket: r.ticket, expiresInSeconds: TICKET_TTL_MS / 1000 });
      }

      // ---- Sign-Speak: one-session client secret --------------------------
      if (url.pathname === '/signspeak/client_secrets' && request.method === 'POST') {
        if (!env.SIGN_SPEAK_SECRET_KEY) return json({ error: 'shared Sign-Speak access is not set up' }, 501);
        const denied = await spend('signspeak');
        if (denied) return denied;
        const body = await request.json().catch(() => ({}));
        const slr = body?.session?.slr ?? {};
        // Rebuild the request from known fields only: recognition, nothing else.
        const clean = {
          model: SIGN_SPEAK_MODELS.includes(slr.model) ? slr.model : SIGN_SPEAK_MODELS[0],
          fps: Math.min(30, Number(slr.fps) || 30),
          continuous: slr.continuous === true,
        };
        if (typeof slr.eagerness === 'string' && slr.eagerness.length < 20) clean.eagerness = slr.eagerness;
        if (slr.interim && typeof slr.interim.model === 'string' && slr.interim.model.startsWith('iris.')) {
          clean.interim = { model: slr.interim.model, rate_hz: Math.min(3, Number(slr.interim.rate_hz) || 3) };
        }
        if (slr.sign_activity_detection && typeof slr.sign_activity_detection === 'object') {
          clean.sign_activity_detection = { enabled: !!slr.sign_activity_detection.enabled, autotrigger: !!slr.sign_activity_detection.autotrigger };
        }
        const betas = (request.headers.get('Sign-Speak-Beta') || '')
          .split(',')
          .map((s) => s.trim())
          .filter((b) => SIGN_SPEAK_BETAS.includes(b));
        const res = await fetch(`${up.signSpeak}/realtime/client_secrets`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.SIGN_SPEAK_SECRET_KEY}`,
            'Content-Type': 'application/json',
            ...(betas.length ? { 'Sign-Speak-Beta': betas.join(', ') } : {}),
          },
          body: JSON.stringify({ expires_after_seconds: 120, session: { modalities: ['slr'], slr: clean } }),
        });
        return relay(res);
      }

      // ---- fal: short-lived realtime token (the browser then connects itself)
      if (url.pathname === '/fal/token' && request.method === 'POST') {
        if (!env.FAL_KEY) return json({ error: 'shared fal access is not set up' }, 501);
        const denied = await spend('falToken');
        if (denied) return denied;
        const res = await fetch(`${up.falRest}/tokens/`, {
          method: 'POST',
          headers: { Authorization: `Key ${env.FAL_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ allowed_apps: [FAL_REALTIME_APP], token_expiration: 120 }),
        });
        return relay(res);
      }

      // ---- fal: queue requests for the final painting (fal client proxy protocol)
      if (url.pathname === '/fal/proxy') {
        if (!env.FAL_KEY) return json({ error: 'shared fal access is not set up' }, 501);
        let target;
        try {
          target = new URL(request.headers.get('X-Fal-Target-Url') || '');
        } catch {
          return json({ error: 'missing x-fal-target-url' }, 400);
        }
        if (!up.falHosts.includes(target.origin)) return json({ error: 'target not allowed' }, 403);
        const submit = request.method === 'POST' && FAL_SUBMIT_PATHS.includes(target.pathname);
        const poll = (request.method === 'GET' || request.method === 'PUT') && FAL_REQUEST_PREFIXES.some((x) => target.pathname.startsWith(x));
        if (!submit && !poll) return json({ error: 'endpoint not allowed' }, 403);
        const denied = submit ? await spend('falSubmit') : await limiter.check(request.headers.get('X-SL2A-Ticket') || '', Date.now()).then((r) => (r.ok ? null : json({ error: r.error }, 401)));
        if (denied) return denied;
        // Local testing only: send allowed fal requests to a mock server instead.
        if (env.UPSTREAM_FAL_REWRITE) target = new URL(target.pathname + target.search, env.UPSTREAM_FAL_REWRITE);
        const res = await fetch(target.toString(), {
          method: request.method,
          headers: {
            Authorization: `Key ${env.FAL_KEY}`,
            'Content-Type': request.headers.get('Content-Type') || 'application/json',
            Accept: 'application/json',
          },
          body: request.method === 'GET' ? undefined : await request.arrayBuffer(),
        });
        return relay(res);
      }

      // ---- Gemini: generateContent for the app's models only ----------------
      const g = url.pathname.match(/^\/gemini\/(v1beta|v1)\/models\/([\w.-]+):generateContent$/);
      if (g && request.method === 'POST') {
        if (!env.GEMINI_API_KEY) return json({ error: 'shared Gemini access is not set up' }, 501);
        if (!GEMINI_MODELS.includes(g[2])) return json({ error: { code: 404, message: `model ${g[2]} not offered`, status: 'NOT_FOUND' } }, 404);
        const denied = await spend('gemini');
        if (denied) return denied;
        const res = await fetch(`${up.gemini}/${g[1]}/models/${g[2]}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
          body: await request.arrayBuffer(),
        });
        return relay(res);
      }

      return json({ error: 'not found' }, 404);
    } catch (err) {
      return json({ error: `proxy error: ${err && err.message ? err.message : String(err)}` }, 502);
    }
  },
};

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/**
 * Limits and tickets, in one Durable Object (one instance, 'global').
 * Stores only hashed IPs with recent ticket times, a day counter and live tickets.
 */
export class Limiter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
  }

  async open(ipKey, perHour, perDay, now) {
    const today = new Date(now).toISOString().slice(0, 10);
    const day = (await this.storage.get('day')) || { date: today, count: 0 };
    if (day.date !== today) Object.assign(day, { date: today, count: 0 });
    if (day.count >= perDay) return { ok: false, error: 'the shared access is used up for today; try again tomorrow or add your own keys under Settings, Advanced' };

    const ips = (await this.storage.get('ips')) || {};
    for (const k of Object.keys(ips)) {
      ips[k] = ips[k].filter((t) => t > now - 3600_000);
      if (!ips[k].length) delete ips[k];
    }
    const mine = ips[ipKey] || [];
    if (mine.length >= perHour) {
      const retryAfter = Math.ceil((mine[0] + 3600_000 - now) / 1000);
      return { ok: false, error: `limit of ${perHour} shared recordings per hour reached; try again in ${Math.ceil(retryAfter / 60)} min or add your own keys under Settings, Advanced`, retryAfter };
    }
    mine.push(now);
    ips[ipKey] = mine;
    day.count++;

    const tickets = await this.liveTickets(now);
    const ticket = crypto.randomUUID();
    tickets[ticket] = { exp: now + TICKET_TTL_MS, used: {} };
    await this.storage.put({ day, ips, tickets });
    return { ok: true, ticket };
  }

  async use(ticket, kind, limit, now) {
    const tickets = await this.liveTickets(now);
    const t = tickets[ticket];
    if (!t) return { ok: false, error: 'missing or expired ticket; start a new recording' };
    const n = t.used[kind] || 0;
    if (n >= limit) return { ok: false, error: 'ticket budget used up' };
    t.used[kind] = n + 1;
    await this.storage.put('tickets', tickets);
    return { ok: true };
  }

  async check(ticket, now) {
    const tickets = await this.liveTickets(now);
    return tickets[ticket] ? { ok: true } : { ok: false, error: 'missing or expired ticket; start a new recording' };
  }

  async liveTickets(now) {
    const tickets = (await this.storage.get('tickets')) || {};
    for (const [k, v] of Object.entries(tickets)) if (v.exp < now) delete tickets[k];
    return tickets;
  }
}
