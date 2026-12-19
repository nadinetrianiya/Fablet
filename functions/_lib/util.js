// Shared helpers for the Fablet Pages Functions.

export const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });

export const bad = (message, status = 400) => json({ error: message }, status);

// Only accept requests that come from your own site (same origin).
export function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // non-browser clients (curl, server-to-server)
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export async function readJson(request, maxBytes = 20000) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.includes('application/json')) throw new Error('Send JSON with Content-Type: application/json.');
  const text = await request.text();
  if (text.length > maxBytes) throw new Error('Request is too large.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Body is not valid JSON.');
  }
}

// Simple per-IP rate limit stored in KV. KV is eventually consistent, so this is
// a soft limit that stops casual abuse, not a hard guarantee.
export async function rateLimit(kv, request, bucket, limit, windowSeconds) {
  if (!kv) return { ok: true };
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const slot = Math.floor(Date.now() / 1000 / windowSeconds);
  const key = `rl:${bucket}:${ip}:${slot}`;
  const used = parseInt((await kv.get(key)) || '0', 10);
  if (used >= limit) return { ok: false, retryAfter: windowSeconds };
  await kv.put(key, String(used + 1), { expirationTtl: Math.max(60, windowSeconds * 2) });
  return { ok: true };
}

// Global per-day counter in KV (soft cap for the public demo).
export async function dailyCap(kv, bucket, limit) {
  if (!kv) return { ok: false, missing: true };
  const day = new Date().toISOString().slice(0, 10);
  const key = `cap:${bucket}:${day}`;
  const used = parseInt((await kv.get(key)) || '0', 10);
  if (used >= limit) return { ok: false };
  await kv.put(key, String(used + 1), { expirationTtl: 60 * 60 * 48 });
  return { ok: true, used: used + 1 };
}
