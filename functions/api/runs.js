// GET /api/runs?ids=<id>,<id>  →  the recorded runs with those ids (max 20).
// There is no list of all runs: a run can only be read with its own random id,
// which is returned to whoever started it (in the `done` or `error` event as run_id).
import { json, bad } from '../_lib/util.js';
import { isRunId } from '../_lib/runs.js';

export async function onRequestGet({ request, env }) {
  const kv = env.RATE || env.MESSAGES;
  if (!kv) return bad('Run history is not set up yet.', 503);
  const ids = [...new Set((new URL(request.url).searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) return bad('Send ?ids= with one or more run ids.');
  if (ids.length > 20) return bad('At most 20 ids at a time.');
  if (!ids.every(isRunId)) return bad('Invalid run id.');
  const runs = (await Promise.all(ids.map((id) => kv.get(`run:${id}`)))).map((v) => {
    try {
      return v ? JSON.parse(v) : null;
    } catch (_) {
      return null;
    }
  });
  return json({ runs: runs.filter(Boolean), missing: ids.filter((id, i) => !runs[i]) }, 200, { 'Cache-Control': 'no-store' });
}

export const onRequest = () => bad('Use GET.', 405);
