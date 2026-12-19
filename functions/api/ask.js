// /api/ask  -  Fablet's real connection to OpenRouter.
//
// GET  /api/ask  -> { ready, models, default, demo }   (public, no secrets)
// POST /api/ask  -> { answer, model, usage }
//   Body: { prompt: "your question", model?: "provider/model", system?: "instructions (apps only)" }
//
// Two ways in:
//   1. The live demo on your own website (same origin). Strict limits per visitor and per day.
//   2. Your own apps and bots: send  Authorization: Bearer <FABLET_ACCESS_TOKEN>.  Higher limits.
// The OpenRouter key never leaves the server.
//
// Settings (Cloudflare > Workers & Pages > fablet > Settings > Variables and Secrets):
//   OPENROUTER_API_KEY   Secret   required  - from openrouter.ai/keys (give it a credit limit!)
//   FABLET_ACCESS_TOKEN  Secret   optional  - long random password for your own apps
//   DEFAULT_MODEL        Text     required  - OpenRouter model id, e.g. provider/model-name
//   ALLOWED_MODELS       Text     optional  - comma-separated model ids people may pick
//   DEMO_ENABLED         Text     optional  - "false" turns the website demo off
//   DEMO_PER_HOUR        Text     optional  - questions per visitor per hour (default 10)
//   DEMO_PER_DAY         Text     optional  - total demo questions per day (default 200)
//   DEMO_MAX_TOKENS      Text     optional  - answer length for the demo (default 500)
//   MAX_TOKENS           Text     optional  - answer length for your apps (default 800, max 4000)
//   SITE_URL             Text     optional  - e.g. https://fablet.run (sent to OpenRouter)
// Bindings:
//   RATE                 KV namespace       - required for the demo (rate limits). MESSAGES also works.
import { json, bad, readJson, rateLimit, dailyCap } from '../_lib/util.js';

const modelsFrom = (env) =>
  String(env.ALLOWED_MODELS || env.DEFAULT_MODEL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

function fromOwnSite(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function hasToken(request, env) {
  if (!env.FABLET_ACCESS_TOKEN) return false;
  const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+(.+)$/i);
  return !!m && safeEqual(m[1].trim(), env.FABLET_ACCESS_TOKEN);
}

const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export async function onRequestGet({ env }) {
  return json({
    ready: !!(env.OPENROUTER_API_KEY && env.DEFAULT_MODEL),
    models: modelsFrom(env),
    default: env.DEFAULT_MODEL || null,
    demo: env.DEMO_ENABLED !== 'false' && !!(env.RATE || env.MESSAGES),
  });
}

export async function onRequestPost({ request, env }) {
  const app = hasToken(request, env);
  const demo = !app && fromOwnSite(request);
  if (!app && !demo) return bad('Not allowed. Send your access token as: Authorization: Bearer <token>.', 401);
  if (!env.OPENROUTER_API_KEY || !env.DEFAULT_MODEL) return bad('The AI connection is not set up yet.', 503);

  let body;
  try {
    body = await readJson(request);
  } catch (e) {
    return bad(e.message);
  }

  const prompt = String(body.prompt || '').trim();
  const maxLen = demo ? 2000 : 8000;
  if (!prompt) return bad('Please send a prompt.');
  if (prompt.length > maxLen) return bad(`Prompt is too long (max ${maxLen} characters).`);

  const allowed = modelsFrom(env);
  const model = body.model ? String(body.model) : env.DEFAULT_MODEL;
  if (!allowed.includes(model)) return bad(`Model not allowed. Choose one of: ${allowed.join(', ')}`);

  const kv = env.RATE || env.MESSAGES;
  if (demo) {
    if (env.DEMO_ENABLED === 'false') return bad('The live demo is turned off.', 403);
    if (!kv) return bad('The live demo is not fully set up yet.', 503);
    const lim = await rateLimit(kv, request, 'demo', num(env.DEMO_PER_HOUR, 10), 3600);
    if (!lim.ok) return json({ error: 'You have reached the demo limit for this hour. Please try again later.' }, 429, { 'Retry-After': String(lim.retryAfter) });
    const cap = await dailyCap(kv, 'demo', num(env.DEMO_PER_DAY, 200));
    if (!cap.ok) return json({ error: 'The live demo has reached today’s limit. Please try again tomorrow.' }, 429);
  } else {
    const lim = await rateLimit(kv, request, 'app', 600, 3600);
    if (!lim.ok) return json({ error: 'Too many requests. Please slow down.' }, 429, { 'Retry-After': String(lim.retryAfter) });
  }

  const maxTokens = demo ? Math.min(num(env.DEMO_MAX_TOKENS, 500), 1000) : Math.min(num(env.MAX_TOKENS, 800), 4000);
  const messages = [];
  if (demo) messages.push({ role: 'system', content: 'You are the live demo on the Fablet website. Answer clearly and concisely. Use short paragraphs or simple lists.' });
  else if (body.system) messages.push({ role: 'system', content: String(body.system).slice(0, 4000) });
  messages.push({ role: 'user', content: prompt });

  const headers = {
    Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
    'Content-Type': 'application/json',
    'X-OpenRouter-Title': 'Fablet',
  };
  if (env.SITE_URL) headers['HTTP-Referer'] = env.SITE_URL;

  let res;
  try {
    res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
    });
  } catch {
    return bad('Could not reach OpenRouter. Please try again.', 502);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    return bad('OpenRouter returned an unreadable response.', 502);
  }
  if (!res.ok) {
    const reason = data?.error?.message || `OpenRouter error (HTTP ${res.status}).`;
    return bad(reason, res.status === 429 ? 429 : 502);
  }

  const answer = data?.choices?.[0]?.message?.content ?? '';
  return json({ answer, model: data?.model || model, usage: data?.usage || null });
}

export const onRequest = () => bad('Use GET or POST.', 405);
