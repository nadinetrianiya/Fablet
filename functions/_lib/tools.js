// Owner-configured HTTP tools from /tools.json or the FABLET_TOOLS variable.
const NAME = /^[a-zA-Z0-9_]{1,48}$/;

export async function loadTools(env, origin) {
  let list = [];
  try {
    if (env.FABLET_TOOLS) list = JSON.parse(env.FABLET_TOOLS);
    else {
      const url = new URL('/tools.json', origin);
      const res = env.ASSETS ? await env.ASSETS.fetch(url) : await fetch(url);
      if (res.ok) list = await res.json();
    }
  } catch {
    list = [];
  }
  return (Array.isArray(list) ? list : [])
    .filter((t) => t && NAME.test(t.name || '') && typeof t.url === 'string')
    .slice(0, 20)
    .map((t) => ({
      name: t.name,
      description: String(t.description || '').slice(0, 500),
      method: String(t.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET',
      url: t.url,
      parameters: t.parameters && typeof t.parameters === 'object' ? t.parameters : { type: 'object', properties: {} },
      auth_env: t.auth_env ? String(t.auth_env) : null,
    }));
}

export const toolSpecs = (tools) =>
  tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

export async function runTool(tool, args, env, origin) {
  let url = tool.url.replace(/\{origin\}/g, origin);
  const used = new Set();
  url = url.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => {
    used.add(k);
    return encodeURIComponent(args && args[k] != null ? String(args[k]) : '');
  });
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, content: 'Invalid tool URL.' };
  }
  if (!/^https?:$/.test(parsed.protocol)) return { ok: false, content: 'Only http and https tools are allowed.' };
  const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.5' };
  if (tool.auth_env && env[tool.auth_env]) headers.Authorization = `Bearer ${env[tool.auth_env]}`;
  const init = { method: tool.method, headers };
  if (tool.method === 'POST') {
    const body = {};
    for (const [k, v] of Object.entries(args || {})) if (!used.has(k)) body[k] = v;
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(parsed.toString(), { ...init, signal: ctl.signal });
    const text = (await res.text()).slice(0, 4000);
    return { ok: res.ok, status: res.status, content: text || `(HTTP ${res.status}, empty body)` };
  } catch (e) {
    return { ok: false, content: e.name === 'AbortError' ? 'The tool did not answer within 8 seconds.' : 'The tool could not be reached.' };
  } finally {
    clearTimeout(timer);
  }
}
