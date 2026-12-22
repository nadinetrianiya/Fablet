// GET  /api/like  -> { likes }            total number of likes
// POST /api/like  -> { likes, counted }   adds one like (one per visitor per hour, site only)
import { json, bad, sameOrigin, rateLimit } from '../_lib/util.js';

const KEY = 'likes:total';

async function total(kv) {
  return parseInt((await kv.get(KEY)) || '0', 10) || 0;
}

export async function onRequestGet({ env }) {
  if (!env.RATE) return json({ likes: 0 });
  return json({ likes: await total(env.RATE) });
}

export async function onRequestPost({ request, env }) {
  if (!env.RATE) return bad('Likes are not set up.', 503);
  if (!sameOrigin(request) || !request.headers.get('Origin')) return bad('Likes can only be sent from the Fablet website.', 403);
  const rl = await rateLimit(env.RATE, request, 'like', 1, 3600);
  const now = await total(env.RATE);
  if (!rl.ok) return json({ likes: now, counted: false });
  const next = now + 1;
  await env.RATE.put(KEY, String(next));
  return json({ likes: next, counted: true });
}
