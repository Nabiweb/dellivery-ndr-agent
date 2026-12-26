import { timingSafeEqual } from 'node:crypto';
import * as agent from './agent.js';
import { createTms, sha } from './tms.js';
import { store } from './store.js';
import { log } from './pii.js';

const fail = (status, error) => Object.assign(new Error(error), { status });
const same = (a, b) => Boolean(a && b) && timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const defaultKey = () => process.env.TMS_API_KEY || (() => { throw fail(503, 'TMS_API_KEY is not set'); })();

export async function route(method, path, query, body, headers) {
  const bearer = String(headers.authorization || '').replace(/^Bearer /, '');
  const ops = () => { if (!same(bearer, process.env.OPS_PASSWORD)) throw fail(401, 'Ops password required'); };
  let m;

  if (path === 'health') return { ok: true, durableStore: store.durable(), evalHooks: process.env.EVAL_HOOKS === 'true' };

  // In-memory storage does not survive between serverless requests.
  if (process.env.VERCEL && !store.durable()) throw fail(503, 'Connect an Upstash Redis store to this project (see README)');

  if (path.startsWith('eval/')) {
    if (process.env.EVAL_HOOKS !== 'true') throw fail(404, 'Not found');
    if (path === 'eval/conversations' && method === 'POST') {
      if (!body.awb || !body.tms_api_key) throw fail(400, 'awb and tms_api_key are required');
      const r = await agent.startConversation({ awb: body.awb, apiKey: body.tms_api_key });
      return { conversation_id: r.conversation.id, messages: r.messages };
    }
    if ((m = path.match(/^eval\/conversations\/([\w-]+)\/messages$/)) && method === 'POST') {
      if (typeof body.text !== 'string') throw fail(400, 'text is required');
      const r = await agent.handleMessage(m[1], body.text.slice(0, 1000));
      if (!r) throw fail(404, 'Unknown conversation');
      return { messages: r.messages };
    }
  }

  if ((m = path.match(/^chat\/([\w-]+)$/))) {
    const c = await agent.getConversation(m[1]);
    if (!c || !same(query.t, c.token)) throw fail(404, 'Unknown chat');
    if (method === 'POST') {
      if (!String(body.text || '').trim()) throw fail(400, 'text is required');
      await agent.handleMessage(c.id, String(body.text).slice(0, 1000));
    }
    const fresh = await agent.getConversation(m[1]);
    return { brand: fresh.ndr.brand, messages: fresh.messages };
  }

  if (path === 'cron/tick') {
    if (!same(bearer, process.env.CRON_SECRET) && !same(bearer, process.env.OPS_PASSWORD)) throw fail(401, 'Unauthorized');
    const swept = await agent.sweep();
    const polled = process.env.AUTO_CONTACT === 'true' ? await agent.poll({ apiKey: defaultKey() }) : null;
    return { swept, polled };
  }

  // The webhook body is only a hint: the event is re-read from the TMS.
  if (path === 'webhooks/tms' && method === 'POST') {
    if (!same(query.secret, process.env.CRON_SECRET)) throw fail(401, 'Unauthorized');
    const awb = body.awb || body.data?.awb || body.event?.awb;
    if (!awb) throw fail(400, 'awb missing');
    if (process.env.AUTO_CONTACT !== 'true') return { accepted: true, contacted: false };
    const apiKey = defaultKey();
    const ndr = await createTms(apiKey).getNdr(awb);
    return { accepted: true, contacted: Boolean(await agent.contactOnce({ apiKey, ndr })) };
  }

  if (path.startsWith('ops/')) {
    ops();
    if (path === 'ops/metrics') return agent.metrics();
    if (path === 'ops/conversations' && method === 'GET') {
      const all = await agent.listConversations();
      return all
        .filter((c) => (!query.status || c.status === query.status) && (!query.reason || c.ndr.reason_code === query.reason) &&
          (!query.brand || c.ndr.brand === query.brand) && (!query.lang || c.lang === query.lang))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((c) => ({ id: c.id, awb: c.awb, brand: c.ndr.brand, reason: c.ndr.reason_code, lang: c.lang, status: c.status, outcome: c.outcome, updatedAt: c.updatedAt }));
    }
    if ((m = path.match(/^ops\/conversations\/([\w-]+)$/))) {
      const c = method === 'POST' ? await agent.humanAction(m[1], body) : await agent.getConversation(m[1]);
      if (!c) throw fail(404, 'Unknown conversation');
      return { conversation: agent.publicView(c), chatUrl: `/chat.html?c=${c.id}&t=${c.token}`, timeline: await store.list(agent.timelineKey(c)) };
    }
    if (path === 'ops/ndr' && method === 'GET') return createTms(defaultKey()).listNdr({ page: Number(query.page) || 1, perPage: 20 })
      .then((r) => ({ nextPage: r.nextPage, events: r.events.map((e) => ({ awb: e.awb, brand: e.brand, reason: e.reason_code })) }));
    if (path === 'ops/start' && method === 'POST') {
      const r = await agent.startConversation({ awb: body.awb, apiKey: defaultKey() });
      return { id: r.conversation.id };
    }
    if (path === 'ops/sandbox-ndr' && method === 'POST') return createTms(defaultKey()).createNdr(body);
    if (path === 'ops/webhook' && method === 'POST') {
      if (!process.env.PUBLIC_URL || !process.env.CRON_SECRET) throw fail(503, 'PUBLIC_URL and CRON_SECRET are required');
      return createTms(defaultKey()).registerWebhook(`${process.env.PUBLIC_URL}/api/webhooks/tms?secret=${encodeURIComponent(process.env.CRON_SECRET)}`);
    }
  }
  throw fail(404, 'Not found');
}

export async function handle(req, res, path, query) {
  let status = 200;
  let out;
  try {
    let body = req.body;
    if (body === undefined) {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 20_000) throw fail(413, 'Body too large');
      }
      body = raw;
    }
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      try { body = JSON.parse(String(body) || '{}'); } catch { throw fail(400, 'Invalid JSON'); }
    }
    out = await route(req.method, path, query, body || {}, req.headers);
  } catch (err) {
    const tms = err.name === 'Error' && err.constructor.name === 'TmsError';
    status = tms ? (err.status === 404 ? 404 : 502) : err.status || 500;
    log('request_error', { path: path.replace(/[0-9a-f-]{36}/, ':id'), status, error: err.message });
    out = { error: status === 500 ? 'Internal error' : err.message };
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(out));
}
