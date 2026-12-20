// POST /api/workflow - a real multi-agent run, streamed as live events.
//
// Body: { goal: "what you want", model?: "provider/model" }
// Agents (each is a real model call):
//   orchestrator  plans the work: splits the goal into two research questions
//   research      answers question 1 from the docs (and tools)        } run in parallel
//   analyst       answers question 2 from the docs (and tools)        }
//   writer        writes the final result from both findings (streamed word by word)
//   reviewer      checks the result against the findings and scores it
// Events: agent {id,status,note,output?} · plan {questions} · delta {text} · review {ok,score,notes} · done {model,usage,sources} · error {error}
// Same access rules as /api/ask: the website demo (strict limits) or Authorization: Bearer <FABLET_ACCESS_TOKEN>.
import { startRun } from '../_lib/runs.js';
import { json, bad, readJson, rateLimit, dailyCap } from '../_lib/util.js';
import { loadKnowledge, searchKnowledge } from '../_lib/knowledge.js';
import { loadTools, toolSpecs, runTool } from '../_lib/tools.js';
import { validate, extractJson } from '../_lib/schema.js';
import { modelsFrom, num, fromOwnSite, hasToken, addUsage, orCall, orStream } from '../_lib/llm.js';

const PLAN_SCHEMA = {
  type: 'object',
  properties: { questions: { type: 'array', items: { type: 'string', minLength: 3 }, minItems: 1, maxItems: 2 } },
  required: ['questions'],
};
const REVIEW_SCHEMA = {
  type: 'object',
  properties: { ok: { type: 'boolean' }, score: { type: 'integer', minimum: 1, maximum: 10 }, notes: { type: 'string' } },
  required: ['ok', 'score', 'notes'],
};

async function askJson(env, model, system, user, schema, maxTokens, usage) {
  const msgs = [
    { role: 'system', content: `${system}\n\nReply with JSON only, no prose and no code fences, matching this JSON Schema:\n${JSON.stringify(schema)}` },
    { role: 'user', content: user },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await orCall(env, { model, messages: msgs, max_tokens: maxTokens });
    addUsage(usage, r.usage);
    const text = r.choices?.[0]?.message?.content || '';
    try {
      const data = extractJson(text);
      const errors = validate(schema, data);
      if (!errors.length) return data;
      msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `Fix these problems and reply with JSON only: ${errors.join('; ')}` });
    } catch (e) {
      msgs.push({ role: 'assistant', content: text }, { role: 'user', content: `${e.message} Reply with JSON only.` });
    }
  }
  return null;
}

async function researchAgent({ env, origin, model, question, kb, tools, maxTokens, usage, emit, id, offset }) {
  await emit('agent', { id, status: 'working', note: `Researching: ${question}` });
  const hits = searchKnowledge(kb, question, 3);
  const sources = hits.map((h, i) => ({ n: offset + i + 1, id: h.doc.id, title: h.doc.title }));
  const context = hits.map((h, i) => `[${offset + i + 1}] ${h.doc.title}\n${h.text}`).join('\n\n');
  if (hits.length) await emit('agent', { id, status: 'working', note: `Found ${hits.length} passage${hits.length === 1 ? '' : 's'} in the docs` });
  const messages = [
    {
      role: 'system',
      content: `You are a research agent in a team. Answer only your question, in 3 to 6 short bullet points of facts. Cite passages as [n]. If the passages and tools do not cover it, say what is missing.${context ? `\n\nPassages:\n${context}` : '\n\nNo document passages matched this question.'}`,
    },
    { role: 'user', content: question },
  ];
  let out = '';
  for (let round = 0; round < 2; round++) {
    const r = await orCall(env, { model, messages, max_tokens: maxTokens, ...(tools.length ? { tools: toolSpecs(tools) } : {}) });
    addUsage(usage, r.usage);
    const msg = r.choices?.[0]?.message || {};
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls.slice(0, 3) : [];
    if (!calls.length) {
      out = msg.content || '';
      break;
    }
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
    for (const c of calls) {
      const t = tools.find((x) => x.name === c.function?.name);
      let args = {};
      try {
        args = JSON.parse(c.function?.arguments || '{}');
      } catch {}
      await emit('agent', { id, status: 'working', note: `Calling tool ${c.function?.name}` });
      const res = t ? await runTool(t, args, env, origin) : { ok: false, content: 'Unknown tool.' };
      messages.push({ role: 'tool', tool_call_id: c.id, content: res.content });
    }
  }
  if (!out) {
    const r = await orCall(env, { model, messages, max_tokens: maxTokens });
    addUsage(usage, r.usage);
    out = r.choices?.[0]?.message?.content || '';
  }
  await emit('agent', { id, status: 'done', note: 'Findings ready', output: out });
  return { out, sources };
}

async function run({ env, origin, goal, model, demo }, emit) {
  const usage = {};
  const maxTokens = demo ? 500 : 900;
  const kb = await loadKnowledge(env, origin);
  const tools = await loadTools(env, origin);

  // 1. Orchestrator
  await emit('agent', { id: 'orchestrator', status: 'working', note: 'Planning the work' });
  const plan = await askJson(
    env,
    model,
    'You are the orchestrator of a small team of AI agents. Split the goal into exactly two focused research questions that, answered together, give a writer what they need.',
    goal,
    PLAN_SCHEMA,
    300,
    usage
  );
  const questions = (plan?.questions?.length ? plan.questions : [goal]).slice(0, 2);
  if (questions.length === 1) questions.push(`What else should be considered for: ${goal}`);
  await emit('plan', { questions });
  await emit('agent', { id: 'orchestrator', status: 'done', note: 'Plan ready, delegated to two agents', output: questions.map((q, i) => `${i + 1}. ${q}`).join('\n') });

  // 2. Research + Analyst in parallel
  const common = { env, origin, model, kb, tools, maxTokens, usage, emit };
  const [a, b] = await Promise.all([
    researchAgent({ ...common, id: 'research', question: questions[0], offset: 0 }),
    researchAgent({ ...common, id: 'analyst', question: questions[1], offset: 3 }),
  ]);
  const seen = new Set();
  const sources = [...a.sources, ...b.sources].filter((s) => (seen.has(s.n) ? false : seen.add(s.n)));

  // 3. Writer (streamed)
  await emit('agent', { id: 'writer', status: 'working', note: 'Writing the result' });
  await emit('agent', { id: 'output', status: 'working', note: 'Receiving the draft' });
  const findings = `Question 1: ${questions[0]}\n${a.out}\n\nQuestion 2: ${questions[1]}\n${b.out}`;
  const w = await orStream(
    env,
    {
      model,
      max_tokens: maxTokens + 200,
      messages: [
        { role: 'system', content: 'You are the writer agent. Turn the findings into one clear, well structured result for the goal. Keep the [n] citations. Do not add facts that are not in the findings. Use short paragraphs or lists.' },
        { role: 'user', content: `Goal: ${goal}\n\nFindings from the research agents:\n${findings}` },
      ],
    },
    (t) => emit('delta', { text: t })
  );
  addUsage(usage, w.usage);
  await emit('agent', { id: 'writer', status: 'done', note: 'Draft finished', output: w.text });

  // 4. Reviewer
  await emit('agent', { id: 'reviewer', status: 'working', note: 'Checking the draft against the findings' });
  const review = await askJson(
    env,
    model,
    'You are the reviewer agent. Check the draft against the findings. ok is false if the draft states something the findings do not support or misses the goal. score is 1 to 10. notes is one or two sentences.',
    `Goal: ${goal}\n\nFindings:\n${findings}\n\nDraft:\n${w.text}`,
    REVIEW_SCHEMA,
    250,
    usage
  );
  const verdict = review || { ok: false, score: 0, notes: 'The reviewer could not produce a valid verdict.' };
  await emit('review', verdict);
  await emit('agent', { id: 'reviewer', status: verdict.ok ? 'done' : 'error', note: `Score ${verdict.score}/10`, output: verdict.notes });
  await emit('agent', { id: 'output', status: 'done', note: verdict.ok ? 'Approved by the reviewer' : 'Delivered with reviewer notes' });
  return { model: w.model || model, usage, sources };
}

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
  const goal = String(body.goal || '').trim();
  if (goal.length < 5) return bad('Please describe the goal in a few words.');
  if (goal.length > 1000) return bad('The goal is too long (max 1000 characters).');
  const model = body.model ? String(body.model) : env.DEFAULT_MODEL;
  if (!modelsFrom(env).includes(model)) return bad(`Model not allowed. Choose one of: ${modelsFrom(env).join(', ')}`);

  const kv = env.RATE || env.MESSAGES;
  if (demo) {
    if (env.DEMO_ENABLED === 'false') return bad('The live demo is turned off.', 403);
    if (!kv) return bad('The live demo is not fully set up yet.', 503);
    const lim = await rateLimit(kv, request, 'flow', num(env.DEMO_FLOW_PER_HOUR, 3), 3600);
    if (!lim.ok) return json({ error: 'You have reached the workflow limit for this hour. Please try again later.' }, 429, { 'Retry-After': String(lim.retryAfter) });
    const cap = await dailyCap(kv, 'flow', num(env.DEMO_FLOW_PER_DAY, 50));
    if (!cap.ok) return json({ error: 'The workflow demo has reached today’s limit. Please try again tomorrow.' }, 429);
  } else {
    const lim = await rateLimit(kv, request, 'appflow', 120, 3600);
    if (!lim.ok) return json({ error: 'Too many requests. Please slow down.' }, 429, { 'Retry-After': String(lim.retryAfter) });
  }

  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event, data) => w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const rec = startRun('workflow', { input: goal, model, options: 'orchestrator, 2 research agents, writer, reviewer' });
  const emit = (event, data) => { rec.observe(event, data); return send(event, data); };
  const job = (async () => {
    try {
      const r = await run({ env, origin: new URL(request.url).origin, goal, model, demo }, emit);
      const run_id = await rec.finish(kv, { status: 'done', usage: r.usage, model: r.model });
      await send('done', { ...r, run_id });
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

export const onRequest = () => bad('Use POST.', 405);
