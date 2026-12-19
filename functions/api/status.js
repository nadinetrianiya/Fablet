// GET /api/status - public, read-only status of this Fablet server (no secrets).
import { json } from '../_lib/util.js';
import { loadKnowledge } from '../_lib/knowledge.js';
import { loadTools } from '../_lib/tools.js';

export async function onRequestGet({ request, env }) {
  const origin = new URL(request.url).origin;
  const kb = await loadKnowledge(env, origin);
  const tools = await loadTools(env, origin);
  const models = String(env.ALLOWED_MODELS || env.DEFAULT_MODEL || '').split(',').map((s) => s.trim()).filter(Boolean);
  return json({
    ok: !!(env.OPENROUTER_API_KEY && env.DEFAULT_MODEL),
    default_model: env.DEFAULT_MODEL || null,
    models,
    documents: kb.docs.length,
    tools: tools.map((t) => t.name),
    server_time: new Date().toISOString(),
  });
}
