// Sandboxes: each run gets its own isolated Linux machine from E2B (e2b.dev).
// It starts empty, has no internet access, is capped in time, and is deleted when the run ends.
// Needs the E2B_API_KEY secret. Optional: E2B_TEMPLATE (default "base").
const API = 'https://api.e2b.app';
const ENVD_PORT = '49983';
const MAX_OUT = 6000;

export const sandboxReady = (env) => !!env.E2B_API_KEY;

export const RUN_CODE_TOOL = {
  name: 'run_code',
  description: 'Run Python or Bash code in a fresh, isolated Linux sandbox with no internet access. Files you write stay available for the rest of this task. Returns stdout, stderr and the exit code.',
  parameters: {
    type: 'object',
    properties: {
      language: { type: 'string', enum: ['python', 'bash'], description: 'python or bash' },
      code: { type: 'string', description: 'The code to run' },
    },
    required: ['language', 'code'],
  },
};

async function api(env, method, path, body) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { 'X-API-Key': env.E2B_API_KEY, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the sandbox service.');
  }
  return res;
}

export async function createSandbox(env, timeoutSeconds = 120) {
  const body = {
    templateID: env.E2B_TEMPLATE || 'base',
    timeout: Math.max(30, Math.min(600, timeoutSeconds)),
    allow_internet_access: false,
    metadata: { app: 'fablet' },
  };
  let res = await api(env, 'POST', '/v2/sandboxes', body);
  if (res.status === 404 || res.status === 405) res = await api(env, 'POST', '/sandboxes', body);
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (!res.ok || !data.sandboxID) {
    const msg = data.message || data.error || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) throw new Error('The sandbox service rejected the API key. Check E2B_API_KEY.');
    if (res.status === 429) throw new Error('The sandbox service is busy or out of credits. Please try again later.');
    throw new Error(`Could not start a sandbox (${msg}).`);
  }
  return { id: data.sandboxID, token: data.envdAccessToken || null, domain: data.domain || 'e2b.app', started: Date.now() };
}

export async function killSandbox(env, sb) {
  if (!sb || !sb.id) return;
  try {
    await api(env, 'DELETE', `/sandboxes/${encodeURIComponent(sb.id)}`);
  } catch {}
}

// Connect protocol framing: 1 byte flags + 4 byte big-endian length + JSON.
function frame(obj) {
  const payload = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(5 + payload.length);
  out[0] = 0;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

const b64 = (s) => {
  try {
    const bin = atob(s);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
};

export async function runInSandbox(env, sb, { language, code }, timeoutMs = 30000) {
  const lang = language === 'bash' ? 'bash' : 'python';
  const src = String(code || '').slice(0, 20000);
  const script = lang === 'python' ? 'python3 -c "$FABLET_CODE"' : 'bash -c "$FABLET_CODE"';
  const headers = {
    'Content-Type': 'application/connect+json',
    'Connect-Protocol-Version': '1',
    'Connect-Timeout-Ms': String(timeoutMs),
    'E2b-Sandbox-Id': sb.id,
    'E2b-Sandbox-Port': ENVD_PORT,
    Authorization: 'Basic ' + btoa('user:'),
  };
  if (sb.token) headers['X-Access-Token'] = sb.token;
  const t0 = Date.now();
  let res;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs + 3000);
  try {
    res = await fetch(`https://sandbox.${sb.domain}/process.Process/Start`, {
      method: 'POST',
      headers,
      body: frame({ process: { cmd: '/bin/bash', args: ['-lc', script], envs: { FABLET_CODE: src }, cwd: '/home/user' }, stdin: false }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw new Error(e?.name === 'AbortError' ? 'The code ran past the time limit.' : 'Could not reach the sandbox.');
  }
  if (!res.ok || !res.body) {
    clearTimeout(timer);
    if (res.status === 502) throw new Error('The sandbox has stopped (time limit reached).');
    throw new Error(`The sandbox refused the request (HTTP ${res.status}).`);
  }
  let stdout = '';
  let stderr = '';
  let exitCode = null;
  let error = null;
  let buf = new Uint8Array(0);
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = new Uint8Array(buf.length + value.length);
      next.set(buf);
      next.set(value, buf.length);
      buf = next;
      while (buf.length >= 5) {
        const flags = buf[0];
        const len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(1, false);
        if (buf.length < 5 + len) break;
        const text = new TextDecoder().decode(buf.slice(5, 5 + len));
        buf = buf.slice(5 + len);
        let msg = {};
        try {
          msg = JSON.parse(text || '{}');
        } catch {}
        if (flags & 2) {
          if (msg.error) error = msg.error.message || msg.error.code || 'Sandbox error.';
          continue;
        }
        const ev = msg.event || {};
        if (ev.data) {
          if (ev.data.stdout && stdout.length < MAX_OUT) stdout += b64(ev.data.stdout);
          if (ev.data.stderr && stderr.length < MAX_OUT) stderr += b64(ev.data.stderr);
        }
        if (ev.end) {
          exitCode = typeof ev.end.exitCode === 'number' ? ev.end.exitCode : ev.end.exited ? 0 : null;
          if (ev.end.error) error = ev.end.error;
        }
      }
    }
  } catch (e) {
    if (e?.name === 'AbortError') error = 'The code ran past the time limit.';
    else throw e;
  } finally {
    clearTimeout(timer);
  }
  if (exitCode === null && !error) exitCode = 0;
  const cut = (s) => (s.length > MAX_OUT ? s.slice(0, MAX_OUT) + '\n… (output cut)' : s);
  return { language: lang, stdout: cut(stdout), stderr: cut(stderr), exit_code: exitCode, error, ms: Date.now() - t0 };
}

export const resultText = (r) =>
  [`exit code: ${r.exit_code ?? 'unknown'}${r.error ? ` (${r.error})` : ''}`, r.stdout ? `stdout:\n${r.stdout}` : 'stdout: (empty)', r.stderr ? `stderr:\n${r.stderr}` : ''].filter(Boolean).join('\n');
