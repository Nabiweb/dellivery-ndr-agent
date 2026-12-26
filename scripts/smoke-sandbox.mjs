// Checks the client and agent against the REAL sandbox, using a throwaway tenant.
// Run: node scripts/smoke-sandbox.mjs   (prints no API key, phone number or address)
import { createTms } from '../src/tms.js';
import { startConversation, handleMessage, getConversation } from '../src/agent.js';

const base = (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, '');
const shape = (v) => (Array.isArray(v) ? [v.length ? shape(v[0]) : 'empty'] : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'api_key' || k === 'key' ? 'hidden' : shape(x)])) : typeof v);
const show = (label, v) => console.log(`\n## ${label}\n${JSON.stringify(shape(v))}`);

// The sandbox is flaky, so creating the tenant is retried too.
let created;
for (let attempt = 1; ; attempt++) {
  const res = await fetch(`${base}/v1/sandbox/tenants`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'smoke-test' }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (res?.ok) { created = await res.json(); break; }
  if (attempt === 6) throw new Error(`Could not create a tenant (${res?.status || 'no response'})`);
  await new Promise((r) => setTimeout(r, 3000 * attempt));
}
show('tenant', created);
const apiKey = created.api_key || created.key || created.apiKey || created.token || created.data?.api_key;
if (!apiKey) throw new Error('No key found in tenant response (see shape above)');
const tms = createTms(apiKey);

const list = await tms.request('GET', '/v1/ndr?status=open&page=1&per_page=2');
show('ndr list', list);
const { events, nextPage } = await tms.listNdr({ perPage: 2 });
console.log('events parsed:', events.length, 'next page:', nextPage);
show('ndr by awb', await tms.request('GET', `/v1/ndr?awb=${events[0].awb}`));
show('shipment', await tms.getShipment(events[0].awb));
show('pincode', await tms.request('GET', '/v1/pincodes/400001'));

const eventFor = async (reason) => {
  for await (const e of tms.allNdr()) if (e.reason_code === reason) return e;
};
const cases = [
  ['CUSTOMER_NOT_REACHABLE', ['day after tomorrow evening', 'yes']],
  ['COD_NOT_READY', ['can I pay online', 'yes']],
  ['ADDRESS_ISSUE', ['Flat 302, Shanti Apartments, near SBI ATM, pincode 400001', 'yes']],
  ['CUSTOMER_REFUSED', ['I never ordered this', 'yes']],
  ['FUTURE_DELIVERY_REQUESTED', ['STOP']],
];
let failed = 0;
for (const [reason, turns] of cases) {
  const ndr = await eventFor(reason);
  const { conversation } = await startConversation({ apiKey, awb: ndr.awb });
  for (const text of turns) await handleMessage(conversation.id, text);
  const c = await getConversation(conversation.id);
  const ok = ['resolved', 'opted_out'].includes(c.status) && !c.optOutUnsynced;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${reason}: ${c.status} ${c.outcome || ''}`);
  show(`shipment after ${reason}`, await tms.getShipment(ndr.awb));
}
process.exit(failed ? 1 : 0);
