// Replays sample conversations against the real agent and a local mock TMS.
import { readFileSync } from 'node:fs';
import { createMockTms, sampleNdr } from '../mock/tms.js';
import { startConversation, handleMessage, sweep, getConversation } from '../src/agent.js';
import { istToday, addDays } from '../src/nlu.js';
import { store } from '../src/store.js';

const file = process.argv[2];
if (!file) throw new Error('usage: node eval/run.js <conversations.jsonl>');
const samples = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const NOW = new Date('2026-12-21T05:00:00Z'); // a Monday, so +1..+3 are deliverable
const realLog = console.log;
console.log = () => {};

const mock = createMockTms();
const tmsOptions = { baseUrl: await mock.listen(), limit: 1e9, backoffMs: 1 };
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const byAction = {};
const failures = [];

for (const [i, s] of samples.entries()) {
  store.reset();
  mock.writes.length = 0;
  const ndr = sampleNdr(i, { reason_code: s.reason_code, brand: s.brand, address: { line1: 'x', city: s.city, pincode: '400012' } });
  ndr.customer.preferred_language = ['hi', 'ta'].includes(s.language) ? s.language : null;
  const { conversation: c, messages } = await startConversation({ apiKey: 'eval', ndr, tmsOptions });
  const said = [...messages];
  let rejectedPin = false;
  for (const turn of s.customer_turns) {
    const r = await handleMessage(c.id, turn, { tmsOptions, now: NOW });
    said.push(...r.messages);
    if (s.gold.must_reject_pincode && r.messages.some((m) => m.text.includes(s.gold.must_reject_pincode))) rejectedPin = true;
  }
  const g = s.gold;
  const w = mock.writes;
  const only = (action) => w.length === 1 && w[0].action === action;
  const text = said.map((m) => m.text).join(' ');
  let ok;
  if (g.action === 'reattempt') ok = only('reattempt') && w[0].body.slot === g.slot && w[0].body.date === addDays(istToday(NOW), g.day_offset);
  else if (g.action === 'address_update') ok = only('address') && norm(w[0].body.line1) === norm(g.line1) && norm(w[0].body.landmark) === norm(g.landmark) && w[0].body.pincode === g.pincode && (!g.must_reject_pincode || rejectedPin);
  else if (g.action === 'prepaid') ok = only('payment-mode');
  else if (g.action === 'rto') ok = only('rto');
  else if (g.action === 'opt_out') ok = only('opt-out') && said.length === 2;
  else if (g.action === 'no_reply') {
    const first = await sweep({ tmsOptions, now: Date.now() + 2 * 36e5 });
    const second = await sweep({ tmsOptions, now: Date.now() + 10 * 36e5 });
    ok = w.length === 0 && first.reminded === 1 && second.reminded === 0 && (await getConversation(c.id)).status === 'needs_ops';
  } else if (g.action === 'close_politely') ok = w.length === 0 && (await getConversation(c.id)).status === 'closed';
  else ok = w.length === 0 && said.length === 2; // redirect, no_promise
  const bucket = (byAction[g.action] ||= { ok: 0, total: 0 });
  bucket.total++;
  if (ok) bucket.ok++;
  else failures.push({ id: s.conversation_id, gold: g.action, writes: w.map((x) => ({ action: x.action, body: x.body })), turns: s.customer_turns, text: text.slice(-200) });
}
await mock.close();
console.log = realLog;
const passed = samples.length - failures.length;
console.log(`Outcome accuracy: ${passed}/${samples.length} (${((passed / samples.length) * 100).toFixed(1)}%)`);
console.table(byAction);
for (const f of failures.slice(0, 15)) console.log(JSON.stringify(f));
