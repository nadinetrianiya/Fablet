// POST /api/contact
// Body: { name, email, topic, message, website }  ("website" is a hidden spam trap and must be empty)
// Saves each message in the MESSAGES KV namespace and, if configured, sends it to Telegram.
//
// Bindings / settings (Cloudflare dashboard > your Pages project > Settings):
//   MESSAGES              KV namespace binding (required)
//   TELEGRAM_BOT_TOKEN    secret, optional: bot token from @BotFather
//   TELEGRAM_CHAT_ID      variable, optional: your chat id
import { json, bad, sameOrigin, readJson, rateLimit } from '../_lib/util.js';

const TOPICS = ['General question', 'Support', 'Privacy request', 'Partnership'];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return bad('Not allowed.', 403);
  if (!env.MESSAGES) return bad('Contact storage is not set up yet.', 500);

  const limit = await rateLimit(env.MESSAGES, request, 'contact', 5, 3600);
  if (!limit.ok) return json({ error: 'Too many messages. Please try again later.' }, 429, { 'Retry-After': String(limit.retryAfter) });

  let body;
  try {
    body = await readJson(request);
  } catch (e) {
    return bad(e.message);
  }

  // Spam trap: real visitors never fill this hidden field. Pretend success.
  if (body.website) return json({ ok: true });

  const name = String(body.name || '').trim().slice(0, 120);
  const email = String(body.email || '').trim().slice(0, 200);
  const topic = TOPICS.includes(body.topic) ? body.topic : 'General question';
  const message = String(body.message || '').trim().slice(0, 5000);

  if (!name) return bad('Please add your name.');
  if (!EMAIL.test(email)) return bad('Please add a valid email address.');
  if (message.length < 2) return bad('Please write a message.');

  const at = new Date().toISOString();
  const id = `msg:${at}:${crypto.randomUUID().slice(0, 8)}`;
  const record = { name, email, topic, message, at, country: request.cf?.country || null };
  await env.MESSAGES.put(id, JSON.stringify(record));

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    const text = `New Fablet message\n\nFrom: ${name} <${email}>\nTopic: ${topic}\n\n${message}`;
    try {
      await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000) }),
      });
    } catch {
      // The message is already saved in KV, so a Telegram failure isn't fatal.
    }
  }

  return json({ ok: true });
}

export const onRequest = () => bad('Use POST.', 405);
