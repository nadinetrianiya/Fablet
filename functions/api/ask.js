// POST /api/ask
// Body: { prompt: "your question", model?: "provider/model", system?: "optional instructions" }
// Returns: { answer, model, usage }
//
// Sends the prompt to OpenRouter using YOUR key, which stays on the server.
// The browser never sees the key.
//
// Settings (Cloudflare dashboard > your Pages project > Settings):
//   OPENROUTER_API_KEY   secret (required)  - from openrouter.ai/keys
//   DEFAULT_MODEL        variable (required) - e.g. the OpenRouter id of the model you want by default
//   ALLOWED_MODELS       variable, optional  - comma-separated list of model ids visitors may pick
//   MAX_TOKENS           variable, optional  - cap on answer length (default 800)
//   SITE_URL             variable, optional  - your site URL, sent to OpenRouter for app attribution
//   MESSAGES             KV binding, optional - reused here for rate limiting
import { json, bad, sameOrigin, readJson, rateLimit } from '../_lib/util.js';

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return bad('Not allowed.', 403);
  if (!env.OPENROUTER_API_KEY) return bad('OpenRouter key is not set up yet.', 500);
  if (!env.DEFAULT_MODEL) return bad('DEFAULT_MODEL is not set up yet.', 500);

  const limit = await rateLimit(env.MESSAGES, request, 'ask', 20, 3600);
  if (!limit.ok) return json({ error: 'Too many requests. Please try again later.' }, 429, { 'Retry-After': String(limit.retryAfter) });

  let body;
  try {
    body = await readJson(request);
  } catch (e) {
    return bad(e.message);
  }

  const prompt = String(body.prompt || '').trim();
  if (!prompt) return bad('Please send a prompt.');
  if (prompt.length > 8000) return bad('Prompt is too long (max 8000 characters).');

  const allowed = String(env.ALLOWED_MODELS || env.DEFAULT_MODEL)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const model = body.model ? String(body.model) : env.DEFAULT_MODEL;
  if (!allowed.includes(model)) return bad(`Model not allowed. Choose one of: ${allowed.join(', ')}`);

  const maxTokens = Math.min(parseInt(env.MAX_TOKENS || '800', 10) || 800, 4000);
  const messages = [];
  if (body.system) messages.push({ role: 'system', content: String(body.system).slice(0, 4000) });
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

export const onRequest = () => bad('Use POST.', 405);
