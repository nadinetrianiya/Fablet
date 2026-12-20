// POST /api/agent - run your own agent, or your own workflow of agents.
//
// Body:
// {
//   "prompt": "what you want done",
//   "agents": [ { "name", "instructions", "model"?, "tools"?: ["tool_name"], "docs"?: true } ],  // 1 agent, or 2-4 for a workflow
//   "approval"?: true,                       // pause before every tool call until you approve or deny it
//   "memory_id"?: "<24 hex chars>",          // use and add to memory notes from earlier tasks
//   "limits"?: { "max_seconds": 60, "max_tokens": 2000 }
// }
// To answer an approval: { "resume": { "id": "<pending id>", "approve": true | false } }
//
// With several agents, they run in order: each gets the task and the previous agent's result,
// and the last agent's answer is streamed back. Events: agent, step, delta, approval, decision,
// memory, limit, done, error. Every run is recorded (run_id) for the Run timeline and Evaluation.
import { json, bad, readJson, rateLimit, dailyCap } from '../_lib/util.js';
import { loadKnowledge, searchKnowledge } from '../_lib/knowledge.js';
import { loadTools, toolSpecs, runTool } from '../_lib/tools.js';
import { modelsFrom, num, fromOwnSite, hasToken, addUsage, orStream } from '../_lib/llm.js';
import { startRun, resumeRun } from '../_lib/runs.js';
import { getNotes, addNote, notesText, isMemoryId } from '../_lib/memory.js';
import { sandboxReady, RUN_CODE_TOOL, createSandbox, killSandbox, runInSandbox, resultText } from '../_lib/sandbox.js';

const PEND_TTL = 3600;
const MAX_ROUNDS = 4;
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');
const clamp = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

class LimitHit extends Error {
  constructor(reason, detail) {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

function within(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new LimitHit('time', 'The time limit was reached while the model was working.')), Math.max(1, ms))))]).finally(() => clearTimeout(t));
}

function cleanAgents(list, env, toolNames) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 4) throw new Error('Send 1 to 4 agents.');
  const allowed = modelsFrom(env);
  return list.map((a, i) => {
    const name = String(a?.name || `Agent ${i + 1}`).trim().slice(0, 40) || `Agent ${i + 1}`;
    const instructions = String(a?.instructions || '').trim().slice(0, 1500);
    if (instructions.length < 5) throw new Error(`Give ${name} some instructions.`);
    const model = a?.model ? String(a.model) : env.DEFAULT_MODEL;
    if (!allowed.includes(model)) throw new Error(`Model not allowed for ${name}. Choose one of: ${allowed.join(', ')}`);
    const tools = (Array.isArray(a?.tools) ? a.tools : []).map(String).filter((t) => toolNames.includes(t)).slice(0, 10);
    return { name, instructions, model, tools, docs: a?.docs !== false };
  });
}

async function runAgents(state, ctx, emit) {
  const { env, origin, kv } = ctx;
  const allTools = [...(await loadTools(env, origin)), ...(sandboxReady(env) ? [RUN_CODE_TOOL] : [])];
  const started = Date.now();
  const timeLeft = () => state.limits.max_seconds * 1000 - state.active_ms - (Date.now() - started);
  const tokensLeft = () => state.limits.max_tokens - (state.usage.total_tokens || 0);
  const checkLimits = () => {
    if (timeLeft() <= 0) throw new LimitHit('time', `${state.limits.max_seconds}s time limit reached.`);
    if (tokensLeft() <= 0) throw new LimitHit('tokens', `${state.limits.max_tokens} token limit reached.`);
  };
  const callTool = async (t, args) => {
    if (!t) return { ok: false, content: 'Unknown tool.' };
    if (t.name !== 'run_code') return runTool(t, args, env, origin);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!state.sandbox) {
          state.sandbox = await createSandbox(env, 300);
          await emit('step', { type: 'sandbox', label: 'Sandbox started', detail: 'A fresh isolated machine with no internet access, only for this run.' });
        }
        const r = await runInSandbox(env, state.sandbox, args, Math.max(3000, Math.min(30000, timeLeft())));
        return { ok: r.exit_code === 0 && !r.error, content: resultText(r) };
      } catch (e) {
        if (attempt === 0 && /stopped|refused/.test(e.message || '')) {
          state.sandbox = null;
          continue;
        }
        return { ok: false, content: `Sandbox error: ${e.message}` };
      }
    }
    return { ok: false, content: 'Sandbox error.' };
  };
  const last = state.agents.length - 1;

  try {
    for (; state.idx < state.agents.length; state.idx++) {
      const a = state.agents[state.idx];
      const id = `a${state.idx}`;
      const tools = allTools.filter((t) => a.tools.includes(t.name));

      if (!state.messages) {
        await emit('agent', { id, name: a.name, status: 'working', note: 'Working' });
        let system = `You are "${a.name}", an AI agent. Your instructions:\n${a.instructions}`;
        if (state.idx === 0 && state.memory_id) {
          const notes = await getNotes(kv, state.memory_id);
          if (notes.length) {
            system += `\n\nNotes from earlier tasks (memory). Use them only if relevant:\n${notesText(notes)}`;
            await emit('memory', { used: notes.length, notes: notesText(notes) });
          }
        }
        if (a.docs) {
          const kb = await loadKnowledge(env, origin);
          const hits = searchKnowledge(kb, state.prompt, 3);
          if (hits.length) {
            system += `\n\nPassages from the documents. Cite them as [n] when you use them:\n${hits.map((h, i) => `[${i + 1}] ${h.doc.title}\n${h.text}`).join('\n\n')}`;
            state.sources = hits.map((h, i) => ({ n: i + 1, id: h.doc.id, title: h.doc.title }));
          }
          await emit('step', { type: 'docs', sources: state.sources || [] });
        }
        let user = `Task: ${state.prompt}`;
        if (state.idx > 0) user += `\n\nResult from the previous agent (${state.agents[state.idx - 1].name}):\n${state.outputs[state.idx - 1]}`;
        state.messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
        state.rounds = 0;
      }

      // A decision on paused tool calls
      if (state.pending) {
        for (const c of state.pending.calls) {
          const name = c.function?.name;
          let args = {};
          try {
            args = JSON.parse(c.function?.arguments || '{}');
          } catch {}
          await emit('decision', { name, approve: !!state.pending.approve });
          let content = 'The user denied this tool call. Continue without it.';
          if (state.pending.approve) {
            const t = tools.find((x) => x.name === name);
            await emit('step', { type: 'tool_call', name, args });
            const out = await callTool(t, args);
            await emit('step', { type: 'tool_result', name, ok: !!out.ok });
            content = out.content;
          }
          state.messages.push({ role: 'tool', tool_call_id: c.id, content });
        }
        state.pending = null;
      }

      let text = '';
      for (;;) {
        checkLimits();
        const useTools = tools.length && state.rounds < MAX_ROUNDS;
        const r = await within(
          orStream(
            env,
            { model: a.model, messages: state.messages, max_tokens: Math.max(64, Math.min(1200, tokensLeft())), ...(useTools ? { tools: toolSpecs(tools) } : {}) },
            (t) => (state.idx === last ? ((state.streamed = true), emit('delta', { text: t })) : null)
          ),
          timeLeft()
        );
        addUsage(state.usage, r.usage);
        state.model = r.model || a.model;
        const calls = (r.toolCalls || []).slice(0, 4);
        if (!calls.length) {
          text = r.text || '';
          break;
        }
        state.rounds++;
        state.messages.push({ role: 'assistant', content: r.text || '', tool_calls: calls });
        if (state.approval) {
          state.pending = { calls };
          state.active_ms += Date.now() - started;
          const pid = hex(12);
          await emit('approval', {
            pending_id: pid,
            agent: a.name,
            calls: calls.map((c) => ({ name: c.function?.name, args: c.function?.arguments || '{}' })),
            name: calls.map((c) => c.function?.name).join(', '),
            args: calls.map((c) => c.function?.arguments || '{}').join('\n'),
          });
          return { paused: pid };
        }
        for (const c of calls) {
          const name = c.function?.name;
          let args = {};
          try {
            args = JSON.parse(c.function?.arguments || '{}');
          } catch {}
          await emit('step', { type: 'tool_call', name, args });
          const t = tools.find((x) => x.name === name);
          const out = await callTool(t, args);
          await emit('step', { type: 'tool_result', name, ok: !!out.ok });
          state.messages.push({ role: 'tool', tool_call_id: c.id, content: out.content });
        }
      }
      state.outputs[state.idx] = text;
      await emit('agent', { id, name: a.name, status: 'done', note: 'Finished', output: text });
      state.messages = null;
    }
  } catch (e) {
    if (!(e instanceof LimitHit)) throw e;
    await emit('limit', { reason: e.reason, detail: e.detail });
    const partial = state.outputs.filter(Boolean).pop() || '';
    if (partial && !state.streamed) await emit('delta', { text: `(Stopped early: ${e.detail} Last finished result below.)\n\n${partial}` });
    state.stopped = e.reason;
  }

  if (state.sandbox) {
    await killSandbox(env, state.sandbox);
    state.sandbox = null;
    await emit('step', { type: 'sandbox', label: 'Sandbox deleted', detail: 'Everything in it is gone.' });
  }
  const final = state.outputs[last] || state.outputs.filter(Boolean).pop() || '';
  if (state.memory_id && final) {
    const n = await addNote(kv, state.memory_id, { task: state.prompt, summary: final.replace(/\s+/g, ' ').slice(0, 400) });
    if (n) await emit('memory', { saved: n.summary });
  }
  return { done: true, final };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const app = hasToken(request, env);
  const demo = !app && fromOwnSite(request);
  if (!app && !demo) return bad('Not allowed. Send your access token as: Authorization: Bearer <token>.', 401);
  if (!env.OPENROUTER_API_KEY || !env.DEFAULT_MODEL) return bad('The AI connection is not set up yet.', 503);
  const kv = env.RATE || env.MESSAGES;
  if (!kv) return bad('Custom agents need the RATE storage binding.', 503);
  let body;
  try {
    body = await readJson(request, 40000);
  } catch (e) {
    return bad(e.message);
  }
  const origin = new URL(request.url).origin;

  let state;
  let rec;
  if (body.resume) {
    const pid = String(body.resume.id || '');
    if (!/^[a-f0-9]{24}$/.test(pid)) return bad('Invalid pending id.');
    const raw = await kv.get(`pend:${pid}`);
    if (!raw) return bad('This approval has expired or was already answered.', 410);
    await kv.delete(`pend:${pid}`);
    state = JSON.parse(raw);
    state.pending.approve = !!body.resume.approve;
    rec = resumeRun(state.rec);
  } else {
    if (demo) {
      if (env.DEMO_ENABLED === 'false') return bad('The live demo is turned off.', 403);
      const lim = await rateLimit(kv, request, 'agent', num(env.DEMO_AGENT_PER_HOUR, 6), 3600);
      if (!lim.ok) return json({ error: 'You have reached the agent limit for this hour. Please try again later.' }, 429, { 'Retry-After': String(lim.retryAfter) });
      const cap = await dailyCap(kv, 'agent', num(env.DEMO_AGENT_PER_DAY, 100));
      if (!cap.ok) return json({ error: 'The agent demo has reached today’s limit. Please try again tomorrow.' }, 429);
    } else {
      const lim = await rateLimit(kv, request, 'appagent', 300, 3600);
      if (!lim.ok) return json({ error: 'Too many requests. Please slow down.' }, 429, { 'Retry-After': String(lim.retryAfter) });
    }
    const prompt = String(body.prompt || '').trim();
    if (prompt.length < 3) return bad('Please describe the task.');
    if (prompt.length > 2000) return bad('The task is too long (max 2000 characters).');
    let agents;
    try {
      agents = cleanAgents(body.agents, env, [...(await loadTools(env, origin)).map((t) => t.name), ...(sandboxReady(env) ? ['run_code'] : [])]);
    } catch (e) {
      return bad(e.message);
    }
    const L = body.limits || {};
    const limits = demo
      ? { max_seconds: clamp(L.max_seconds, 10, 60, 45), max_tokens: clamp(L.max_tokens, 200, 3000, 2000) }
      : { max_seconds: clamp(L.max_seconds, 10, 300, 120), max_tokens: clamp(L.max_tokens, 200, 20000, 6000) };
    const memory_id = isMemoryId(body.memory_id) ? body.memory_id : null;
    state = { prompt, agents, approval: !!body.approval, memory_id, limits, idx: 0, outputs: [], messages: null, usage: {}, active_ms: 0, rounds: 0, pending: null, demo };
    const kind = agents.length > 1 ? 'workflow' : 'agent';
    rec = startRun(kind, {
      input: prompt,
      model: agents.map((a) => a.model).filter((m, i, l) => l.indexOf(m) === i).join(', '),
      options: [agents.map((a) => a.name).join(' → '), state.approval ? 'approval on' : '', memory_id ? 'memory on' : '', `limits ${limits.max_seconds}s / ${limits.max_tokens} tokens`].filter(Boolean).join(', '),
    });
    rec.rec.kind = kind === 'workflow' ? 'custom-workflow' : 'agent';
  }

  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event, data) => w.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const emit = (event, data) => {
    rec.observe(event, data);
    return send(event, data);
  };

  const job = (async () => {
    try {
      const r = await runAgents(state, { env, origin, kv }, emit);
      if (r.paused) {
        state.rec = rec.rec;
        const run_id = await rec.pause(kv);
        state.rec = rec.rec;
        await kv.put(`pend:${r.paused}`, JSON.stringify(state), { expirationTtl: PEND_TTL });
        await send('paused', { pending_id: r.paused, run_id });
      } else {
        const run_id = await rec.finish(kv, { status: 'done', usage: state.usage, model: state.model });
        await send('done', { model: state.model, usage: state.usage, sources: state.sources || [], run_id, stopped: state.stopped || null, outputs: state.outputs });
      }
    } catch (e) {
      if (state.sandbox) await killSandbox(env, state.sandbox);
      const run_id = await rec.finish(kv, { status: 'error', usage: state.usage, error: e.message || 'Something went wrong.' });
      await send('error', { error: e.message || 'Something went wrong.', run_id });
    } finally {
      await w.close();
    }
  })();
  context.waitUntil(job);
  return new Response(readable, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

export const onRequest = () => bad('Use POST.', 405);
