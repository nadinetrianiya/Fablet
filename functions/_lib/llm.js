// Shared helpers: OpenRouter calls, access checks.
export const OR_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const modelsFrom = (env) => String(env.ALLOWED_MODELS || env.DEFAULT_MODEL || '').split(',').map((s) => s.trim()).filter(Boolean);
export const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export function fromOwnSite(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export function hasToken(request, env) {
  if (!env.FABLET_ACCESS_TOKEN) return false;
  const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+(.+)$/i);
  return !!m && safeEqual(m[1].trim(), env.FABLET_ACCESS_TOKEN);
}

export function orHeaders(env) {
  const h = { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json', 'X-OpenRouter-Title': 'Fablet' };
  if (env.SITE_URL) h['HTTP-Referer'] = env.SITE_URL;
  return h;
}
export function addUsage(total, u) {
  if (!u) return;
  for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens']) if (typeof u[k] === 'number') total[k] = (total[k] || 0) + u[k];
  if (typeof u.cost === 'number') total.cost = (total.cost || 0) + u.cost;
}
export async function orCall(env, payload) {
  let res;
  try {
    res = await fetch(OR_URL, { method: 'POST', headers: orHeaders(env), body: JSON.stringify({ ...payload, usage: { include: true } }) });
  } catch {
    throw new Error('Could not reach OpenRouter. Please try again.');
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('OpenRouter returned an unreadable response.');
  }
  if (!res.ok || data.error) throw new Error(data?.error?.message || `OpenRouter error (HTTP ${res.status}).`);
  return data;
}
export async function orStream(env, payload, onText) {
  let res;
  try {
    res = await fetch(OR_URL, { method: 'POST', headers: orHeaders(env), body: JSON.stringify({ ...payload, stream: true, usage: { include: true } }) });
  } catch {
    throw new Error('Could not reach OpenRouter. Please try again.');
  }
  if (!res.ok || !res.body) {
    let msg = `OpenRouter error (HTTP ${res.status}).`;
    try {
      msg = (await res.json())?.error?.message || msg;
    } catch {}
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  let usage = null;
  let model = payload.model;
  const calls = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') continue;
      let j;
      try {
        j = JSON.parse(d);
      } catch {
        continue;
      }
      if (j.error) throw new Error(j.error.message || 'OpenRouter error.');
      if (j.model) model = j.model;
      if (j.usage) usage = j.usage;
      const delta = j.choices?.[0]?.delta || {};
      if (delta.content) {
        text += delta.content;
        await onText(delta.content);
      }
      for (const tc of delta.tool_calls || []) {
        const i = typeof tc.index === 'number' ? tc.index : calls.length;
        const c = (calls[i] = calls[i] || { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.function.name += tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      }
    }
  }
  return { text, usage, model, toolCalls: calls.filter(Boolean) };
}

