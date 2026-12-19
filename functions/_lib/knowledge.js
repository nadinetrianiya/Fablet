// Search the Markdown files in /knowledge (listed in /knowledge/index.json).
const STOP = new Set('the a an and or of to in on for is are be with as by it this that how what do does can i you your my we our from at if then than not no yes into about which who when where why will would should could'.split(' '));
const words = (t) => (t.toLowerCase().match(/[a-z0-9_]+/g) || []).filter((w) => w.length > 2 && !STOP.has(w));

let cache = null;
let cacheAt = 0;

async function readAsset(env, origin, path) {
  const url = new URL(path, origin);
  const res = env.ASSETS ? await env.ASSETS.fetch(url) : await fetch(url);
  if (!res.ok) throw new Error(`Missing ${path}`);
  return res;
}

export async function loadKnowledge(env, origin) {
  if (cache && Date.now() - cacheAt < 5 * 60 * 1000) return cache;
  let list = [];
  try {
    list = await (await readAsset(env, origin, '/knowledge/index.json')).json();
  } catch {
    cache = { docs: [], chunks: [] };
    cacheAt = Date.now();
    return cache;
  }
  const docs = [];
  const chunks = [];
  for (const d of Array.isArray(list) ? list.slice(0, 50) : []) {
    if (!d || !d.file || !/^[\w.-]+\.(md|txt)$/.test(d.file)) continue;
    let text = '';
    try {
      text = await (await readAsset(env, origin, `/knowledge/${d.file}`)).text();
    } catch {
      continue;
    }
    const doc = { id: String(d.id || d.file), title: String(d.title || d.file), file: d.file };
    docs.push(doc);
    const parts = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    let buf = '';
    for (const p of parts) {
      if ((buf + '\n\n' + p).length > 900 && buf) {
        chunks.push({ doc, text: buf });
        buf = p;
      } else buf = buf ? buf + '\n\n' + p : p;
    }
    if (buf) chunks.push({ doc, text: buf });
  }
  for (const c of chunks) {
    c.terms = words(c.doc.title + ' ' + c.text);
  }
  const df = new Map();
  for (const c of chunks) for (const w of new Set(c.terms)) df.set(w, (df.get(w) || 0) + 1);
  cache = { docs, chunks, df, n: chunks.length };
  cacheAt = Date.now();
  return cache;
}

export function searchKnowledge(kb, query, k = 4) {
  if (!kb || !kb.chunks.length) return [];
  const q = [...new Set(words(query))];
  if (!q.length) return [];
  const scored = kb.chunks.map((c) => {
    let s = 0;
    for (const w of q) {
      const tf = c.terms.filter((t) => t === w || (w.length > 4 && t.startsWith(w.slice(0, -1)))).length;
      if (tf) s += (1 + Math.log(tf)) * Math.log(1 + kb.n / (kb.df.get(w) || 1));
    }
    return { c, s };
  });
  return scored
    .filter((x) => x.s > 0.5)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map((x) => x.c);
}
