// TMS client: rate limit, retries with backoff, pagination, idempotent writes.
import { createHash } from 'node:crypto';
import { store } from './store.js';
import { log } from './pii.js';

export const sha = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canonical = (v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v);

export class TmsError extends Error {
  constructor(message, { status = 0, body = null, unknownOutcome = false } = {}) {
    super(message);
    Object.assign(this, { status, body, unknownOutcome });
  }
}

export function createTms(apiKey, opts = {}) {
  const base = (opts.baseUrl || process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, '');
  const limit = opts.limit ?? Number(process.env.TMS_RPM || 30);
  const windowMs = opts.windowMs ?? 60_000;
  const maxAttempts = opts.maxAttempts ?? 5;
  const backoff = opts.backoffMs ?? 300;
  const timeout = opts.timeoutMs ?? 8000;
  const budgetMs = opts.budgetMs ?? 40_000;
  const tenant = sha(apiKey);

  async function request(method, path, body, idempotencyKey) {
    const started = Date.now();
    const write = method !== 'GET';
    let sent = false;
    let last;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      for (let wait; (wait = await store.window(`rl:${tenant}`, limit, windowMs)) > 0; ) {
        if (Date.now() - started + wait > budgetMs) {
          throw new TmsError('TMS rate limit budget exhausted', { status: 429, unknownOutcome: write && sent });
        }
        await sleep(wait + 5);
      }
      let delay = backoff * 2 ** (attempt - 1) * (0.5 + Math.random());
      try {
        const res = await fetch(base + path, {
          method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            ...(body && { 'Content-Type': 'application/json' }),
            ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(timeout),
        });
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
        if (res.ok && json !== null) return json;
        if (res.status === 429) delay = Math.max(delay, Number(res.headers.get('retry-after') || 1) * 1000);
        else if (res.status < 500 && !res.ok) {
          throw new TmsError(`TMS ${res.status} on ${method}`, { status: res.status, body: json });
        } else sent = true;
        last = new TmsError(`TMS ${res.status} on ${method}`, { status: res.status });
      } catch (err) {
        if (err instanceof TmsError) throw err;
        sent = true; // timeout or dropped connection: the write may have landed
        last = new TmsError(`TMS network error on ${method}: ${err.name}`);
      }
      log('tms_retry', { method, path: path.split('?')[0], attempt, status: last.status });
      if (attempt === maxAttempts || Date.now() - started + delay > budgetMs) break;
      await sleep(delay);
    }
    last.unknownOutcome = write && sent;
    throw last;
  }

  const rows = (res) => (Array.isArray(res) ? res : res?.data ?? res?.items ?? res?.events ?? res?.results ?? res?.ndrs ?? null);
  const q = encodeURIComponent;

  return {
    tenant,
    request,
    async listNdr({ status = 'open', page = 1, perPage = 50 } = {}) {
      const res = await request('GET', `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`);
      return { events: rows(res) || [], nextPage: res?.next_page ?? null };
    },
    async *allNdr(params = {}) {
      for (let page = 1; page; ) {
        const res = await this.listNdr({ ...params, page });
        yield* res.events;
        page = res.nextPage;
      }
    },
    async getNdr(awb) {
      const res = await request('GET', `/v1/ndr?awb=${q(awb)}`);
      const list = rows(res);
      const event = list ? list.find((e) => e.awb === awb) : res?.ndr ?? res?.event ?? res;
      if (!event?.awb) throw new TmsError('NDR not found', { status: 404 });
      return event;
    },
    getShipment: (awb) => request('GET', `/v1/shipments/${q(awb)}`),
    async pincode(pin) {
      try {
        const res = await request('GET', `/v1/pincodes/${q(pin)}`);
        const flag = res.serviceable ?? res.is_serviceable ?? res.data?.serviceable;
        return { serviceable: flag !== false, city: res.city ?? res.data?.city };
      } catch (err) {
        if ([400, 404, 422].includes(err.status)) return { serviceable: false };
        throw err;
      }
    },
    // One logical write per shipment + NDR + action. The same Idempotency-Key is reused on
    // every retry (also across later runs), and a different second write is refused.
    async write(awb, ndrId, action, body = {}) {
      const ledger = `write:${tenant}:${awb}:${ndrId}:${action}`;
      const key = sha(`${ledger}:${canonical(body)}`);
      const claim = { key, status: 'pending' };
      if (!(await store.setIfAbsent(ledger, claim, 30 * 864e5))) {
        const prior = await store.get(ledger);
        if (prior?.key !== key) throw new TmsError('A different write already exists for this shipment', { status: 409 });
        if (prior.status === 'done') return { duplicate: true, result: prior.result };
      }
      try {
        const result = await request('POST', `/v1/shipments/${q(awb)}/${action}`, body, key);
        await store.set(ledger, { key, status: 'done', result });
        return { duplicate: false, result };
      } catch (err) {
        if (!err.unknownOutcome) await store.del(ledger); // definitely not applied
        throw err;
      }
    },
    registerWebhook: (url) => request('POST', '/v1/webhooks', { url }),
    createNdr: (body) => request('POST', '/v1/sandbox/ndr', body),
  };
}
