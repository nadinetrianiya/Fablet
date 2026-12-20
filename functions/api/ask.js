// /api/ask - Fablet's real connection to OpenRouter.
//
// GET  /api/ask  -> { ready, models, default, demo, documents, tools }   (public, no secrets)
// POST /api/ask  -> JSON result, or live events when { "stream": true }
//
// Body: { prompt, model?, system? (apps only), docs? = true, tools? = true, schema?, stream? }
//
// Two ways in:
//   1. The live demo on your own website (same origin): strict limits per visitor and per day.
//   2. Your own apps: send  Authorization: Bearer <FABLET_ACCESS_TOKEN>.  Higher limits.
// The OpenRouter key never leaves the server. See /docs for the full reference.
//
// Settings (Cloudflare > Workers & Pages > fablet > Settings > Variables and secrets):
//   OPENROUTER_API_KEY   Secret   required
//   DEFAULT_MODEL        Text     required  - OpenRouter model id
//   ALLOWED_MODELS       Text     optional  - comma-separated model ids
//   FABLET_ACCESS_TOKEN  Secret   optional  - for your own apps
//   FABLET_TOOLS         Text     optional  - JSON list of tools, overrides /tools.json
//   DEMO_ENABLED / DEMO_PER_HOUR / DEMO_PER_DAY / DEMO_MAX_TOKENS / MAX_TOKENS / SITE_URL   optional
// Bindings: RATE (KV namespace) - required for the demo. MESSAGES also works.
import { startRun } from '../_lib/runs.js';
import { json, bad, readJson, rateLimit, dailyCap } from '../_lib/util.js';
import { loadKnowledge, searchKnowledge } from '../_lib/knowledge.js';
import { loadTools, toolSpecs, runTool } from '../_lib/tools.js';
import { validate, extractJson } from '../_lib/schema.js';
import { modelsFrom, num, fromOwnSite, hasToken, addUsage, orCall, orStream } from '../_lib/llm.js';

// The shared pipeline. `emit(event, data)` receives live events.
async function run(ctx, emit) {
  const { env, origin, body, demo, model } = ctx;
  const usage = {};
  const steps = [];
  const step = async (s) => {
    steps.push(s);
    await emit('step', s);
  };
  const maxTokens = demo ? Math.min(num(env.DEMO_MAX_TOKENS, 600), 1000) : Math.min(num(env.MAX_TOKENS, 800), 4000);

  // 1. Documents
  let sources = [];
  let context = '';
  if (body.docs !== false) {
    const kb = await loadKnowledge(env, origin);
    const hits = searchKnowledge(kb, body.prompt, 4);
    if (hits.length) {
      context = hits.map((h, i) => `[${i + 1}] ${h.doc.title}\n${h.text}`).join('\n\n');
      sources = hits.map((h, i) => ({ n: i + 1, id: h.doc.id, title: h.doc.title }));
      await step({ type: 'docs', sources });
    } else if (kb.docs.length) await step({ type: 'docs', sources: [] });
  }

  // 2. Messages
  let system = demo
    ? 'You are the live demo on the Fablet website. Answer clearly and concisely, in short paragraphs or simple lists.'
    : String(body.system || 'You are a helpful assistant.').slice(0, 4000);
  if (context) system += `\n\nUse these passages from the site's documents when they are relevant. Cite them as [1], [2] etc. If they do not contain the answer, say so instead of guessing.\n\n${context}`;
  if (body.schema) system += `\n\nReply with JSON only, no prose and no code fences. It must match this JSON Schema:\n${JSON.stringify(body.schema)}`;
  const messages = [{ role: 'system', content: system }, { role: 'user', content: body.prompt }];

  // 3. Tools (up to three rounds)
  let answer = null;
  let streamed = false;
  const tools = body.tools === false ? [] : await loadTools(env, origin);
  if (tools.length) {
    for (let round = 0; round < 3; round++) {
      let msg;
      if (body.schema) {
        const r = await orCall(env, { model, messages, tools: toolSpecs(tools), max_tokens: maxTokens });
        addUsage(usage, r.usage);
        msg = r.choices?.[0]?.message || {};
      } else {
        const r = await orStream(env, { model, messages, tools: toolSpecs(tools), max_tokens: maxTokens }, (t) => emit('delta', { text: t }));
        addUsage(usage, r.usage);
        msg = { content: r.text, tool_calls: r.toolCalls };
        streamed = true;
      }
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls.slice(0, 4) : [];
      if (!calls.length) {
        answer = msg.content || '';
        break;
      }
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
      for (const c of calls) {
        const t = tools.find((x) => x.name === c.function?.name);
        let args = {};
        try {
          args = JSON.parse(c.function?.arguments || '{}');
        } catch {}
        await step({ type: 'tool_call', name: c.function?.name, args });
        const out = t ? await runTool(t, args, env, origin) : { ok: false, content: 'Unknown tool.' };
        await step({ type: 'tool_result', name: c.function?.name, ok: !!out.ok });
        messages.push({ role: 'tool', tool_call_id: c.id, content: out.content });
      }
    }
  }

  // 4. Schema: generate, check, fix once
  if (body.schema) {
    let text = answer;
    if (text == null) {
      const r = await orCall(env, { model, messages, max_tokens: maxTokens });
      addUsage(usage, r.usage);
      text = r.choices?.[0]?.message?.content || '';
    }
    let data = null;
    let errors = [];
    try {
      data = extractJson(text);
      errors = validate(body.schema, data);
    } catch (e) {
      errors = [e.message];
    }
    if (errors.length) {
      await step({ type: 'schema_retry', errors: errors.slice(0, 5) });
      const r = await orCall(env, {
        model,
        max_tokens: maxTokens,
        messages: [...messages, { role: 'assistant', content: text }, { role: 'user', content: `That JSON does not match the schema: ${errors.join('; ')}. Reply again with corrected JSON only.` }],
      });
      addUsage(usage, r.usage);
      text = r.choices?.[0]?.message?.content || '';
      try {
        data = extractJson(text);
        errors = validate(body.schema, data);
      } catch (e) {
        data = null;
        errors = [e.message];
      }
    }
    await emit('delta', { text });
    await emit('result', { data, valid: errors.length === 0, errors });
    return { answer: text, data, valid: errors.length === 0, errors, sources, steps, model, usage };
  }

  // 5. Answer: stream it live (or send the one the tool round produced)
  if (answer != null) {
    if (!streamed) await emit('delta', { text: answer });
    return { answer, sources, steps, model, usage };
  }
  const s = await orStream(env, { model, messages, max_tokens: maxTokens }, (t) => emit('delta', { text: t }));
  addUsage(usage, s.usage);
  return { answer: s.text, sources, steps, model: s.model || model, usage };
}

export async function onRequestGet({ request, env }) {
  const origin = new URL(request.url).origin;
  const kb = await loadKnowledge(env, origin);
  const tools = await loadTools(env, origin);
  return json({
    ready: !!(env.OPENROUTER_API_KEY && env.DEFAULT_MODEL),
    models: modelsFrom(env),
    default: env.DEFAULT_MODEL || null,
    demo: env.DEMO_ENABLED !== 'false' && !!(env.RATE || env.MESSAGES),
    documents: kb.docs.length,
    tools: tools.map((t) => t.name),
    sandbox: !!env.E2B_API_KEY,
  });
}

const runOptions = (b) => [b.docs === false ? 'docs off' : 'docs on', b.tools === false ? 'tools off' : 'tools on', b.schema ? 'schema' : '', b.stream ? 'stream' : ''].filter(Boolean).join(', ');

export async function onRequestPost(context) {
  const { request, env } = context;
  const app = hasToken(request, env);
  const demo = !app && fromOwnSite(request);
  if (!app && !demo) return bad('Not allowed. Send your access token as: Authorization: Bearer <token>.', 401);
  if (!env.OPENROUTER_API_KEY || !env.DEFAULT_MODEL) return bad('The AI connection is not set up yet.', 503);

  let body;
  try {
    body = await readJson(request);
  } catch (e) {
    return bad(e.message);
  }
  const prompt = String(body.prompt || '').trim();
  const maxLen = demo ? 2000 : 8000;
  if (!prompt) return bad('Please send a prompt.');
  if (prompt.length > maxLen) return bad(`Prompt is too long (max ${maxLen} characters).`);
  const allowed = modelsFrom(env);
  const model = body.model ? String(body.model) : env.DEFAULT_MODEL;
  if (!allowed.includes(model)) return bad(`Model not allowed. Choose one of: ${allowed.join(', ')}`);
  if (body.schema != null && (typeof body.schema !== 'object' || Array.isArray(body.schema) || JSON.stringify(body.schema).length > 8000))
    return bad('schema must be a JSON Schema object (max 8000 characters).');

  const kv = env.RATE || env.MESSAGES;
  if (demo) {
    if (env.DEMO_ENABLED === 'false') return bad('The live demo is turned off.', 403);
    if (!kv) return bad('The live demo is not fully set up yet.', 503);
    const lim = await rateLimit(kv, request, 'demo', num(env.DEMO_PER_HOUR, 10), 3600);
    if (!lim.ok) return json({ error: 'You have reached the demo limit for this hour. Please try again later.' }, 429, { 'Retry-After': String(lim.retryAfter) });
    const cap = await dailyCap(kv, 'demo', num(env.DEMO_PER_DAY, 200));
    if (!cap.ok) return json({ error: 'The live demo has reached today’s limit. Please try again tomorrow.' }, 429);
  } else {
    const lim = await rateLimit(kv, request, 'app', 600, 3600);
    if (!lim.ok) return json({ error: 'Too many requests. Please slow down.' }, 429, { 'Retry-After': String(lim.retryAfter) });
  }

  const ctx = { env, origin: new URL(request.url).origin, body: { ...body, prompt }, demo, model };

  if (body.stream) {
    const { readable, writable } = new TransformStream();
    const w = writable.getWriter();
    const enc = new TextEncoder();
    const send = (event, data) => w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const rec = startRun('ask', { input: prompt, model, options: runOptions(body) });
    const emit = (event, data) => { rec.observe(event, data); return send(event, data); };
    const job = (async () => {
      try {
        const r = await run(ctx, emit);
        const run_id = await rec.finish(kv, { status: 'done', usage: r.usage, model: r.model });
        await send('done', { model: r.model, usage: r.usage, sources: r.sources, run_id });
      } catch (e) {
        const run_id = await rec.finish(kv, { status: 'error', error: e.message || 'Something went wrong.' });
        await send('error', { error: e.message || 'Something went wrong.', run_id });
      } finally {
        await w.close();
      }
    })();
    if (context.waitUntil) context.waitUntil(job);
    return new Response(readable, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
  }

  const rec = startRun('ask', { input: prompt, model, options: runOptions(body) });
  try {
    const r = await run(ctx, async (event, data) => rec.observe(event, data));
    if (typeof r.answer === 'string' && !rec.rec.output) rec.rec.output = r.answer;
    const run_id = await rec.finish(kv, { status: 'done', usage: r.usage, model: r.model });
    return json({ ...r, run_id });
  } catch (e) {
    const run_id = await rec.finish(kv, { status: 'error', error: e.message || 'Something went wrong.' });
    return json({ error: e.message || 'Something went wrong.', run_id }, 502);
  }
}

export const onRequest = () => bad('Use GET or POST.', 405);
