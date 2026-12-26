// Local stand-in for the TMS, built from the API docs. Response shapes are assumptions.
import { createServer } from 'node:http';

export const sampleNdr = (i, over = {}) => ({
  ndr_id: `NDRMOCK${i}`, awb: `DLVMOCK${100000 + i}`, brand: 'boAt', reason_code: 'CUSTOMER_NOT_REACHABLE',
  courier_remark: 'Phone switched off', attempt_no: 1, attempted_at: new Date().toISOString(), payment_mode: 'COD', cod_amount: 649,
  customer: { name: 'Test Customer', phone: `90000${String(10000 + i)}`, preferred_language: null },
  address: { line1: '1, MG Road', city: 'Mumbai', pincode: '400012' }, items: [], ...over,
});

export function createMockTms({ events = [sampleNdr(1)], faults = [] } = {}) {
  const writes = [];
  const dedupe = new Map();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    // faults: '500' (not applied), 'lost' (applied, response lost), '429'
    const fault = faults.shift();
    if (fault === '500') return send(500, { error: 'flaky' });
    if (fault === '429') return send(429, { error: 'slow down' }, { 'Retry-After': '0' });

    const reply = (status, body) => (fault === 'lost' ? req.socket.destroy() : send(status, body));
    let m;
    if (url.pathname === '/v1/ndr') {
      const awb = url.searchParams.get('awb');
      if (awb) return reply(200, { data: events.filter((e) => e.awb === awb), next_page: null });
      const page = Number(url.searchParams.get('page') || 1);
      const per = Number(url.searchParams.get('per_page') || 50);
      return reply(200, { data: events.slice((page - 1) * per, page * per), next_page: page * per < events.length ? page + 1 : null });
    }
    if ((m = url.pathname.match(/^\/v1\/pincodes\/(\d+)$/))) {
      const ok = /^[1-9]\d{5}$/.test(m[1]) && m[1] !== '999999';
      return ok ? reply(200, { pincode: m[1], serviceable: true }) : reply(404, { serviceable: false });
    }
    if (req.method === 'POST' && (m = url.pathname.match(/^\/v1\/shipments\/([\w-]+)\/([\w-]+)$/))) {
      const key = req.headers['idempotency-key'];
      if (key && dedupe.has(key)) return reply(200, dedupe.get(key));
      writes.push({ awb: m[1], action: m[2], body: JSON.parse(raw || '{}'), key });
      const out = { ok: true };
      if (key) dedupe.set(key, out);
      return reply(200, out);
    }
    return send(404, { error: 'not found' });
  });
  return {
    writes, faults,
    async listen(port = 0) {
      await new Promise((r) => server.listen(port, r));
      return `http://127.0.0.1:${server.address().port}`;
    },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

if (process.argv[1]?.endsWith('mock/tms.js')) {
  const events = [1, 2, 3, 4, 5].map((i) => sampleNdr(i, { reason_code: ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'][i - 1] }));
  console.log(await createMockTms({ events }).listen(4000));
}
