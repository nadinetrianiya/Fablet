// GET    /api/memory?id=<memory id>  →  { notes }
// DELETE /api/memory?id=<memory id>  →  { cleared: true }
// A memory id is random and private to the browser or app that created it.
import { json, bad } from '../_lib/util.js';
import { fromOwnSite, hasToken } from '../_lib/llm.js';
import { getNotes, clearNotes, isMemoryId } from '../_lib/memory.js';

const check = (request, env) => {
  const kv = env.RATE || env.MESSAGES;
  if (!kv) return { err: bad('Memory is not set up yet.', 503) };
  if (!hasToken(request, env) && !fromOwnSite(request) && request.method !== 'GET') return { err: bad('Not allowed.', 401) };
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!isMemoryId(id)) return { err: bad('Invalid memory id.') };
  return { kv, id };
};

export async function onRequestGet({ request, env }) {
  const c = check(request, env);
  if (c.err) return c.err;
  return json({ notes: await getNotes(c.kv, c.id) });
}

export async function onRequestDelete({ request, env }) {
  const c = check(request, env);
  if (c.err) return c.err;
  await clearNotes(c.kv, c.id);
  return json({ cleared: true });
}

export const onRequest = () => bad('Use GET or DELETE.', 405);
