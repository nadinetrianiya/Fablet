// Records each real run (live demo, API call or multi-agent workflow) so it can be
// shown later as a timeline and scored. Records are kept for 7 days and can only be
// read back by their random id, which is given to whoever started the run.

const TTL = 7 * 24 * 3600;
const MAX_STEPS = 60;
const cut = (v, n) => {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + '…' : s;
};

export const isRunId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);

function newId() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const AGENT_NAMES = {
  orchestrator: 'Orchestrator',
  research: 'Research agent',
  analyst: 'Analyst agent',
  writer: 'Writer',
  reviewer: 'Reviewer',
  output: 'Final output',
};

export function startRun(kind, { input, model, options }) {
  const t0 = Date.now();
  return wrapRun({
    id: newId(),
    kind,
    created: new Date(t0).toISOString(),
    model,
    input: cut(input, 600),
    status: 'running',
    steps: [],
    metrics: { tool_calls: 0, tool_errors: 0, retries: 0, errors: 0, tokens: 0, prompt_tokens: 0, completion_tokens: 0, cost: null, score: null },
    output: '',
  }, t0, { input, model, options });
}

// Continue a run that was paused (for example while waiting for an approval).
export function resumeRun(rec) {
  return wrapRun(rec, Date.parse(rec.created), null);
}

function wrapRun(rec, t0, first) {
  const add = (type, label, detail) => {
    if (rec.steps.length >= MAX_STEPS) return;
    rec.steps.push({ t: Date.now() - t0, type, label: cut(label, 140), detail: cut(detail, 700) });
  };
  if (first) add('input', 'Task received', [`Model: ${first.model}`, first.options ? `Options: ${first.options}` : '', `Input: ${cut(first.input, 400)}`].filter(Boolean).join('\n'));

  const observe = (event, d) => {
    if (!d || typeof d !== 'object') return;
    if (event === 'delta') {
      if (rec.output.length < 4000) rec.output += String(d.text || '');
    } else if (event === 'step') {
      if (d.type === 'docs') add('search', 'Searched the docs', (d.hits || d.sources || []).map((h) => h.title || h.id || h).join(', ') || `${d.count ?? 0} passages`);
      else if (d.type === 'tool_call') {
        rec.metrics.tool_calls++;
        add('tool', `Called tool ${d.name || ''}`.trim(), d.args);
      } else if (d.type === 'tool_result') {
        if (d.ok === false || d.error) rec.metrics.tool_errors++;
        add('result', `Tool result${d.name ? ' from ' + d.name : ''}`, d.error || d.preview || d.result || d.content || (d.ok === false ? 'failed' : 'ok'));
      } else if (d.type === 'schema_retry') {
        rec.metrics.retries++;
        add('retry', 'Output did not match the schema, retried', d.errors || d.error || '');
      } else if (d.type === 'sandbox') add('sandbox', d.label || 'Sandbox', d.detail || '');
      else add('step', String(d.type || 'Step'), d);
    } else if (event === 'agent') {
      const name = d.name || AGENT_NAMES[d.id] || d.id;
      const note = String(d.note || '');
      if (d.status === 'working' && /^Calling tool/.test(note)) {
        rec.metrics.tool_calls++;
        add('tool', `${name}: ${note}`, '');
      } else if (d.status === 'working' && /^Found/.test(note)) add('search', `${name}: ${note}`, '');
      else if (d.status === 'done') add(d.id === 'output' ? 'out' : 'agent', `${name} finished`, d.output || note);
      else if (d.status === 'error') add('agent', `${name}: ${note}`, d.output || '');
    } else if (event === 'plan') {
      add('plan', 'Plan made', (d.questions || []).map((q, i) => `${i + 1}. ${q}`).join('\n'));
    } else if (event === 'approval') {
      add('approval', `Waiting for approval: ${d.name || 'tool'}`, d.args);
    } else if (event === 'decision') {
      add('approval', d.approve ? `Approved: ${d.name || 'tool'}` : `Denied: ${d.name || 'tool'}`, d.approve ? 'The tool was allowed to run.' : 'The tool was not run. The agent was told it was denied.');
    } else if (event === 'memory') {
      add('memory', d.used ? `Used ${d.used} memory note(s)` : 'Saved to memory', d.notes || d.saved || '');
    } else if (event === 'limit') {
      rec.metrics.limit = d.reason;
      add('limit', `Stopped by limit: ${d.reason}`, d.detail || '');
    } else if (event === 'review') {
      if (typeof d.score === 'number') rec.metrics.score = d.score;
      add('review', `Reviewed: ${d.score}/10${d.ok ? ', approved' : ', not approved'}`, d.notes);
    }
  };

  const finish = async (kv, { status, usage, model: usedModel, error }) => {
    rec.status = status;
    rec.duration_ms = Date.now() - t0;
    if (usedModel) rec.model = usedModel;
    if (usage) {
      rec.metrics.tokens = usage.total_tokens || 0;
      rec.metrics.prompt_tokens = usage.prompt_tokens || 0;
      rec.metrics.completion_tokens = usage.completion_tokens || 0;
      if (typeof usage.cost === 'number') rec.metrics.cost = Math.round(usage.cost * 1e6) / 1e6;
    }
    if (status === 'error') {
      rec.metrics.errors++;
      rec.error = cut(error, 300);
      add('error', 'Run failed', error);
    } else {
      add('done', 'Finished', `Took ${(rec.duration_ms / 1000).toFixed(1)}s · ${rec.metrics.tool_calls} tool call(s) · ${rec.metrics.tokens} tokens`);
    }
    rec.output = cut(rec.output, 4000);
    if (kv) {
      try {
        await kv.put(`run:${rec.id}`, JSON.stringify(rec), { expirationTtl: TTL });
      } catch (_) {
        return null;
      }
      return rec.id;
    }
    return null;
  };

  const pause = async (kv) => {
    rec.status = 'waiting';
    rec.duration_ms = Date.now() - t0;
    if (kv) await kv.put(`run:${rec.id}`, JSON.stringify(rec), { expirationTtl: TTL });
    return rec.id;
  };
  return { id: rec.id, rec, observe, finish, pause };
}
