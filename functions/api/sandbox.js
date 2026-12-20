// POST /api/sandbox  { "language": "python" | "bash", "code": "..." }
// Runs the code in a brand-new isolated sandbox (no internet access), then deletes the sandbox.
// Streams events: sandbox (started / stopped), output, done (with run_id), error.
import { json, bad, readJson, rateLimit, dailyCap } from '../_lib/util.js';
import { num, fromOwnSite, hasToken } from '../_lib/llm.js';
import { startRun } from '../_lib/runs.js';
import { sandboxReady, createSandbox, killSandbox, runInSandbox } from '../_lib/sandbox.js';

export async function onRequestGet({ env }) {
  return json({ ready: sandboxReady(env), languages: ['python', 'bash'], internet: false });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const app = hasToken(request, env);
  const demo = !app && fromOwnSite(request);
  if (!app && !demo) return bad('Not allowed. Send your access token as: Authorization: Bearer <token>.', 401);
  if (!sandboxReady(env)) return bad('Sandboxes are not set up yet (missing E2B_API_KEY).', 503);
  const kv = env.RATE || env.MESSAGES;
  let body;
  try {
    body = await readJson(request, 30000);
  } catch (e) {
    return bad(e.message);
  }
  const language = body.language === 'bash' ? 'bash' : 'python';
  const code = String(body.code || '');
  if (!code.trim()) return bad('Send some code to run.');
  if (code.length > 20000) return bad('The code is too long (max 20,000 characters).');
  if (demo) {
    if (env.DEMO_ENABLED === 'false') return bad('The live demo is turned off.', 403);
    if (!kv) return bad('The live demo is not fully set up yet.', 503);
    const lim = await rateLimit(kv, request, 'sandbox', num(env.DEMO_SANDBOX_PER_HOUR, 5), 3600);
    if (!lim.ok) return json({ error: 'You have reached the sandbox limit for this hour. Please try again later.' }, 429, { 'Retry-After': String(lim.retryAfter) });
    const cap = await dailyCap(kv, 'sandbox', num(env.DEMO_SANDBOX_PER_DAY, 60));
    if (!cap.ok) return json({ error: 'The sandbox demo has reached today’s limit. Please try again tomorrow.' }, 429);
  } else if (kv) {
    const lim = await rateLimit(kv, request, 'appsandbox', 300, 3600);
    if (!lim.ok) return json({ error: 'Too many requests. Please slow down.' }, 429);
  }
  const timeoutMs = demo ? 20000 : Math.min(120000, num(body.timeout_ms, 30000));

  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event, data) => w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const rec = startRun('sandbox', { input: code, model: 'sandbox', options: `${language}, no internet, ${timeoutMs / 1000}s limit` });

  const job = (async () => {
    let sb = null;
    try {
      sb = await createSandbox(env, timeoutMs / 1000 + 30);
      rec.rec.steps.push({ t: Date.now() - Date.parse(rec.rec.created), type: 'sandbox', label: 'Sandbox started', detail: `Fresh isolated machine, no internet access.` });
      await send('sandbox', { status: 'started' });
      const r = await runInSandbox(env, sb, { language, code }, timeoutMs);
      rec.rec.metrics.tool_calls = 1;
      if (r.exit_code !== 0 || r.error) rec.rec.metrics.tool_errors = 1;
      rec.rec.output = (r.stdout || '') + (r.stderr ? `\n[stderr]\n${r.stderr}` : '');
      rec.rec.steps.push({ t: Date.now() - Date.parse(rec.rec.created), type: 'result', label: `Code finished, exit code ${r.exit_code ?? 'unknown'}`, detail: [r.stdout && `stdout:\n${r.stdout}`, r.stderr && `stderr:\n${r.stderr}`, r.error].filter(Boolean).join('\n\n').slice(0, 700) });
      await send('output', r);
      await killSandbox(env, sb);
      sb = null;
      rec.rec.steps.push({ t: Date.now() - Date.parse(rec.rec.created), type: 'sandbox', label: 'Sandbox deleted', detail: 'Everything in it is gone.' });
      await send('sandbox', { status: 'stopped' });
      const run_id = await rec.finish(kv, { status: 'done' });
      await send('done', { run_id, ms: r.ms, exit_code: r.exit_code });
    } catch (e) {
      if (sb) await killSandbox(env, sb);
      const run_id = await rec.finish(kv, { status: 'error', error: e.message || 'Something went wrong.' });
      await send('error', { error: e.message || 'Something went wrong.', run_id });
    } finally {
      await w.close();
    }
  })();
  context.waitUntil(job);
  return new Response(readable, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

export const onRequest = () => bad('Use GET or POST.', 405);
