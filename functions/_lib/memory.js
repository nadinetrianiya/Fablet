// Memory: short notes that carry over between tasks for one browser (or one app).
// Each memory id is random and private; notes are kept for 30 days after the last write.
const TTL = 30 * 24 * 3600;
const MAX_NOTES = 8;

export const isMemoryId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);

export async function getNotes(kv, id) {
  if (!kv || !isMemoryId(id)) return [];
  try {
    const v = await kv.get(`mem:${id}`);
    const list = v ? JSON.parse(v) : [];
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

export async function addNote(kv, id, note) {
  if (!kv || !isMemoryId(id)) return null;
  const list = await getNotes(kv, id);
  const n = { t: new Date().toISOString(), task: String(note.task || '').slice(0, 200), summary: String(note.summary || '').slice(0, 400) };
  const next = [n, ...list].slice(0, MAX_NOTES);
  await kv.put(`mem:${id}`, JSON.stringify(next), { expirationTtl: TTL });
  return n;
}

export async function clearNotes(kv, id) {
  if (!kv || !isMemoryId(id)) return false;
  await kv.delete(`mem:${id}`);
  return true;
}

export const notesText = (notes) => notes.map((n) => `- (${n.t.slice(0, 10)}) Task: ${n.task}\n  Result: ${n.summary}`).join('\n');
