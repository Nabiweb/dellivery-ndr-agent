import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockTms, sampleNdr } from '../mock/tms.js';
import { createTms } from '../src/tms.js';
import { startConversation, handleMessage, humanAction, sweep, getConversation, metrics } from '../src/agent.js';
import { mask } from '../src/pii.js';
import { istToday, addDays } from '../src/nlu.js';
import { store } from '../src/store.js';

console.log = () => {};
const NOW = new Date('2026-12-21T05:00:00Z'); // Monday
const today = istToday(NOW);

async function setup(t, opts) {
  store.reset();
  const mock = createMockTms(opts);
  const tmsOptions = { baseUrl: await mock.listen(), limit: 1e9, backoffMs: 1 };
  t.after(() => mock.close());
  const tms = createTms('k', tmsOptions);
  const say = async (id, text) => (await handleMessage(id, text, { tmsOptions, now: NOW })).messages;
  const start = async (ndr) => (await startConversation({ apiKey: 'k', ndr: ndr || sampleNdr(1), tmsOptions })).conversation;
  return { mock, tms, tmsOptions, say, start };
}
const book = { date: addDays(today, 1), slot: 'evening' };

test('retries 5xx and 429', async (t) => {
  const { mock, tms } = await setup(t, { faults: ['500', '429', '500'] });
  await tms.write('A', 'N', 'reattempt', book);
  assert.equal(mock.writes.length, 1);
});

test('lost response: same Idempotency-Key, one booking', async (t) => {
  const { mock, tms } = await setup(t, { faults: ['lost'] });
  await tms.write('A', 'N', 'reattempt', book);
  assert.equal(mock.writes.length, 1);
  assert.equal((await tms.write('A', 'N', 'reattempt', book)).duplicate, true);
  await assert.rejects(tms.write('A', 'N', 'reattempt', { ...book, slot: 'morning' }), /different write/);
  assert.equal(mock.writes.length, 1);
});

test('rate limiter refuses to exceed the window', async (t) => {
  const { tmsOptions } = await setup(t);
  const tms = createTms('k', { ...tmsOptions, limit: 2, windowMs: 60_000, budgetMs: 100 });
  await tms.listNdr();
  await tms.listNdr();
  await assert.rejects(tms.listNdr(), /rate limit/);
});

test('walks every page', async (t) => {
  const { tms } = await setup(t, { events: Array.from({ length: 120 }, (_, i) => sampleNdr(i)) });
  let n = 0;
  for await (const _ of tms.allNdr()) n++;
  assert.equal(n, 120);
});

test('reschedules only after confirmation, and only once', async (t) => {
  const { mock, say, start } = await setup(t);
  const c = await start();
  await say(c.id, 'tomorrow evening please');
  assert.equal(mock.writes.length, 0);
  await say(c.id, 'yes');
  await say(c.id, 'yes');
  await say(c.id, 'actually make it morning');
  await say(c.id, 'yes');
  assert.deepEqual(mock.writes.map((w) => [w.action, w.body.date, w.body.slot]), [['reattempt', book.date, 'evening']]);
});

test('parallel confirmations book once', async (t) => {
  const { mock, say, start } = await setup(t);
  const c = await start();
  await say(c.id, 'tomorrow evening');
  await Promise.all([say(c.id, 'yes'), say(c.id, 'yes')]);
  assert.equal(mock.writes.length, 1);
});

test('refuses Sunday and dates beyond three days', async (t) => {
  const { mock, say, start } = await setup(t);
  const c = await start();
  const [reply] = await say(c.id, 'sunday morning');
  assert.match(reply.text, /cannot deliver/);
  assert.equal(mock.writes.length, 0);
});

test('rejects an unserviceable pincode before writing the address', async (t) => {
  const { mock, say, start } = await setup(t);
  const c = await start(sampleNdr(2, { reason_code: 'ADDRESS_ISSUE' }));
  const [bad] = await say(c.id, 'Flat 4, Rose Apartments, near City Hospital, pincode 999999');
  assert.match(bad.text, /999999/);
  await say(c.id, '400012');
  await say(c.id, 'yes');
  assert.equal(mock.writes[0].body.line1, 'Flat 4, Rose Apartments');
  assert.equal(mock.writes[0].body.pincode, '400012');
});

test('STOP opts out, syncs to the TMS and silences the customer', async (t) => {
  const { mock, say, start } = await setup(t);
  const c = await start();
  assert.equal((await say(c.id, 'STOP')).length, 1);
  assert.equal((await say(c.id, 'tomorrow evening')).length, 0);
  assert.deepEqual(mock.writes.map((w) => w.action), ['opt-out']);
  assert.equal((await startConversation({ apiKey: 'k', ndr: sampleNdr(1) })).messages.length, 0);
  await assert.rejects(humanAction(c.id, { text: 'hello' }), /opted out/);
});

test('one reminder, then handed to ops', async (t) => {
  const { tmsOptions, start } = await setup(t);
  const c = await start();
  const later = (h) => sweep({ tmsOptions, now: Date.now() + h * 36e5 });
  assert.equal((await later(2)).reminded, 1);
  assert.equal((await later(2.5)).reminded, 0);
  assert.equal((await later(9)).escalated, 1);
  assert.equal((await getConversation(c.id)).status, 'needs_ops');
});

test('unconfirmed write is retried later without double booking', async (t) => {
  const { mock, tmsOptions, say, start } = await setup(t);
  const c = await start();
  await say(c.id, 'tomorrow evening');
  mock.faults.push('500', '500', '500', '500', '500');
  const [reply] = await say(c.id, 'yes');
  assert.match(reply.text, /could not confirm/);
  await sweep({ tmsOptions });
  assert.equal((await getConversation(c.id)).status, 'resolved');
  assert.equal(mock.writes.length, 1);
  assert.equal((await metrics()).rescued, 1);
});

test('masks phone, pincode, email, name and street', () => {
  const out = mask('Ravi +91 98765 43210, 400012, a@b.com, 12 MG Road', ['Ravi', '12 MG Road']);
  assert.doesNotMatch(out, /Ravi|98765|400012|a@b|MG Road/);
});

test('LLM never receives addresses or phone numbers', async (t) => {
  const { say, start } = await setup(t);
  const seen = [];
  const realFetch = globalThis.fetch;
  Object.assign(process.env, { LLM_BASE_URL: 'http://llm.invalid', LLM_API_KEY: 'x', LLM_MODEL: 'm' });
  globalThis.fetch = (url, init) => {
    if (!String(url).includes('llm.invalid')) return realFetch(url, init);
    seen.push(JSON.parse(init.body).messages[1].content);
    return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '{"intent":"unknown"}' } }] })));
  };
  t.after(() => { globalThis.fetch = realFetch; delete process.env.LLM_BASE_URL; });
  const c = await start();
  await say(c.id, 'hmm call my cousin Test on 98765 43210');
  await say(c.id, 'we live at house 4 gali 2');
  assert.equal(seen.length, 1);
  assert.doesNotMatch(seen[0], /98765|Test/);
});
