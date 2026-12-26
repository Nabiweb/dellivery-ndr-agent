// Orchestrator: one deterministic state machine per shipment.
import { randomUUID, randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { store } from './store.js';
import { createTms, sha } from './tms.js';
import { understand, detectLanguage, istToday, addDays, isSunday, findPin } from './nlu.js';
import { classify } from './llm.js';
import { T, slotName, dateName } from './templates.js';
import { log, mask } from './pii.js';

const brands = JSON.parse(readFileSync(new URL('../config/brands.json', import.meta.url)));
export const brandConfig = (name) => ({ ...brands.default, ...brands[name] });

// TMS keys supplied per conversation are encrypted at rest.
const cipherKey = () => createHash('sha256').update(process.env.APP_SECRET || 'local-dev-only').digest();
const seal = (text) => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', cipherKey(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
};
const open = (sealed) => {
  const raw = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', cipherKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
};

export const timelineKey = (c) => `timeline:${c.tenant}:${c.awb}`;
const event = (c, type, data = {}) => store.push(timelineKey(c), { at: new Date().toISOString(), type, ...data });
const known = (c) => [c.ndr.customer?.name, ...String(c.ndr.customer?.name || '').split(' '), c.ndr.customer?.phone, c.ndr.address?.line1];
const optKey = (c) => `optout:${c.tenant}:${sha(c.ndr.customer?.phone || c.awb)}`;

async function say(c, key, params = {}, from = 'agent') {
  const text = T[c.lang][key](params);
  c.messages.push({ from, text, at: new Date().toISOString() });
  await event(c, 'message_out', { from, template: key, text });
  return { text };
}

const save = async (c) => {
  c.updatedAt = new Date().toISOString();
  await store.set(`conv:${c.id}`, c);
  await store.add('convs', c.id);
};
export const getConversation = (id) => store.get(`conv:${id}`);
export const listConversations = async () =>
  (await Promise.all((await store.members('convs')).map(getConversation))).filter(Boolean);

export async function withLock(id, fn) {
  const key = `lock:${id}`;
  for (let i = 0; !(await store.setIfAbsent(key, 1, 60_000)); i++) {
    if (i > 250) throw new Error('conversation busy');
    await new Promise((r) => setTimeout(r, 200));
  }
  try { return await fn(); } finally { await store.del(key); }
}

export async function startConversation({ awb, apiKey, ndr, tmsOptions }) {
  const tms = createTms(apiKey, tmsOptions);
  const event_ = ndr || (await tms.getNdr(awb));
  const preferred = event_.customer?.preferred_language;
  const config = brandConfig(event_.brand);
  const c = {
    id: randomUUID(), token: randomBytes(16).toString('hex'),
    tenant: tms.tenant, sealedKey: seal(apiKey),
    awb: event_.awb, ndr: event_,
    lang: config.languages.includes(preferred) ? preferred : 'en',
    status: 'awaiting_reply', stage: 'open', draft: {}, pending: null, outcome: null,
    messages: [], reminders: 0, tokens: 0, unclear: 0,
    createdAt: new Date().toISOString(),
  };
  await event(c, 'ndr_received', { reason: event_.reason_code, ndr_id: event_.ndr_id, attempted_at: event_.attempted_at });
  if (await store.get(optKey(c))) {
    c.status = 'opted_out';
    await event(c, 'suppressed_opted_out');
    await save(c);
    return { conversation: c, messages: [] };
  }
  const params = { name: String(event_.customer?.name || '').split(' ')[0], brand: event_.brand, awb: event_.awb, amount: event_.cod_amount };
  const reason = T.en[event_.reason_code] ? event_.reason_code : 'CUSTOMER_NOT_REACHABLE';
  const t = T[c.lang];
  const greeting = config.tone === 'formal' ? t.hello(params).replace(/^Hello /, 'Dear ') : t.hello(params);
  const text = `${greeting} ${t[reason](params)} ${t.stopHint()}`;
  c.messages.push({ from: 'agent', text, at: c.createdAt });
  c.contactedAt = c.createdAt;
  await event(c, 'message_out', { from: 'agent', template: reason, text });
  await save(c);
  return { conversation: c, messages: [{ text }] };
}

const deliveryDays = (today) => [0, 1, 2, 3].map((n) => addDays(today, n)).filter((d) => !isSunday(d));

async function propose(c, action, body, key, params) {
  if (!brandConfig(c.ndr.brand).allowedActions.includes(action)) return handoff(c, 'action_not_allowed');
  c.pending = { action, body };
  c.stage = 'confirm';
  return say(c, key, params);
}

async function handoff(c, why) {
  c.status = 'needs_ops';
  c.pending = null;
  await event(c, 'handoff', { why });
  return say(c, 'handoff');
}

async function reschedule(c, u, today) {
  c.stage = 'open';
  if (u.date) c.draft.date = u.date;
  if (u.slot) c.draft.slot = u.slot;
  const { date, slot } = c.draft;
  if (date && !deliveryDays(today).includes(date)) {
    delete c.draft.date;
    return say(c, 'badDay', { days: deliveryDays(today).map((d) => dateName(c.lang, d)).join(', ') });
  }
  if (!date) return say(c, 'askDay');
  if (!slot) return say(c, 'askSlot', { date: dateName(c.lang, date) });
  return propose(c, 'reattempt', { date, slot, note: 'Customer confirmed on chat' }, 'confirmReattempt',
    { date: dateName(c.lang, date), slot: slotName(c.lang, slot) });
}

async function address(c, parts, tms) {
  c.stage = 'address';
  c.pending = null;
  const a = (c.draft.address ||= {});
  for (const k of ['line1', 'landmark', 'pincode']) if (parts[k]) a[k] = parts[k];
  if (parts.pincode) {
    let check;
    try {
      check = /^[1-9]\d{5}$/.test(a.pincode) ? await tms.pincode(a.pincode) : { serviceable: false };
    } catch {
      return handoff(c, 'pincode_check_failed');
    }
    await event(c, 'pincode_check', { ok: check.serviceable });
    if (!check.serviceable) {
      const pin = a.pincode;
      delete a.pincode;
      return say(c, 'badPin', { pin });
    }
    a.city = check.city || c.ndr.address?.city;
  }
  if (!a.line1) return say(c, 'askLine');
  if (!a.pincode) return say(c, 'askPin');
  if (!a.landmark && !c.draft.askedLandmark) {
    c.draft.askedLandmark = true;
    return say(c, 'askLandmark');
  }
  const body = { line1: a.line1, landmark: a.landmark || '', city: a.city || c.ndr.address?.city, pincode: a.pincode };
  return propose(c, 'address', body, 'confirmAddress',
    { address: [body.line1, body.landmark, body.city, body.pincode].filter(Boolean).join(', ') });
}

const DONE = { reattempt: ['doneReattempt', 'reattempt_scheduled'], address: ['doneAddress', 'address_updated'], 'payment-mode': ['donePrepaid', 'switched_to_prepaid'], rto: ['doneRto', 'rto_confirmed'] };

// quiet: background retries must not repeat the "still pending" message to the customer.
async function commit(c, tms, { quiet = false } = {}) {
  const { action, body } = c.pending;
  await event(c, 'tms_write_started', { action });
  try {
    const res = await tms.write(c.awb, c.ndr.ndr_id, action, body);
    const [template, outcome] = DONE[action];
    Object.assign(c, { status: 'resolved', stage: 'done', outcome, resolvedAt: new Date().toISOString(), pending: null });
    await event(c, 'tms_write_ok', { action, duplicate: res.duplicate });
    return say(c, template, action === 'reattempt' ? { date: dateName(c.lang, body.date), slot: slotName(c.lang, body.slot) } : {});
  } catch (err) {
    log('tms_write_failed', { awb: c.awb, action, status: err.status, error: err.message });
    await event(c, 'tms_write_failed', { action, status: err.status, unknown_outcome: err.unknownOutcome });
    if (err.status === 409 || (err.status >= 400 && err.status < 500 && err.status !== 429)) return handoff(c, 'tms_rejected');
    c.status = 'write_pending'; // retried by the worker with the same Idempotency-Key
    return quiet ? null : say(c, 'pending');
  }
}

async function optOut(c, tms) {
  await store.set(optKey(c), { at: new Date().toISOString() }); // local suppression first
  Object.assign(c, { status: 'opted_out', outcome: 'opted_out', pending: null });
  await event(c, 'opted_out');
  try {
    await tms.write(c.awb, c.ndr.ndr_id, 'opt-out', {});
    await event(c, 'tms_write_ok', { action: 'opt-out' });
  } catch (err) {
    c.optOutUnsynced = true;
    await event(c, 'tms_write_failed', { action: 'opt-out', status: err.status });
  }
  return say(c, 'optedOut');
}

export async function handleMessage(id, text, { tmsOptions, now } = {}) {
  return withLock(id, async () => {
    const c = await getConversation(id);
    if (!c) return null;
    const tms = createTms(open(c.sealedKey), tmsOptions);
    const at = new Date().toISOString();
    const today = istToday(now);
    c.messages.push({ from: 'customer', text, at });
    c.repliedAt ||= at;
    await event(c, 'message_in', { text });
    log('message_in', { conversation: id, awb: c.awb, chars: text.length });

    let u = understand(text, { today, expecting: c.stage === 'address' || (c.stage === 'open' && c.ndr.reason_code === 'ADDRESS_ISSUE') ? 'address' : null });
    const spoken = detectLanguage(text);
    if (spoken && brandConfig(c.ndr.brand).languages.includes(spoken)) c.lang = spoken;

    const reply = async (message) => {
      await save(c);
      return { conversation: c, messages: message ? [message] : [] };
    };
    if (c.status === 'opted_out') return reply(null);
    if (u.intent === 'opt_out') return reply(await optOut(c, tms));
    if (c.status === 'human') return reply(null);

    if (['unknown', 'reschedule'].includes(u.intent) && !(u.date || u.slot) && c.stage !== 'address') {
      const smart = await classify(text, { today, known: known(c), reason: c.ndr.reason_code });
      if (smart) {
        c.tokens += smart.tokens;
        u = { ...u, ...smart };
        if (u.intent === 'opt_out') return reply(await optOut(c, tms));
      }
    }
    await event(c, 'understood', { intent: u.intent, source: u.source });

    if (u.intent === 'abuse') {
      if (c.status !== 'resolved') Object.assign(c, { status: 'closed', outcome: 'closed_politely', pending: null });
      return reply(await say(c, 'abuse'));
    }
    if (u.intent === 'promise') return reply(await say(c, 'noPromise'));
    if (u.intent === 'offtopic') return reply(await say(c, 'redirect'));

    if (c.status === 'write_pending') return reply(await say(c, 'pending'));
    if (c.status === 'resolved') {
      // Never write twice: any change after a successful write goes to a person.
      return reply(u.intent === 'yes' ? null : await handoff(c, 'change_after_resolution'));
    }
    if (c.status === 'needs_ops') return reply(null);
    c.status = 'in_progress';

    if (c.stage === 'confirm' && u.intent === 'yes' && !u.date && !u.slot) return reply(await commit(c, tms));
    if (c.stage === 'confirm' && u.intent === 'no') {
      c.stage = c.pending.action === 'address' ? 'address' : 'open';
      c.pending = null;
      c.draft = {};
      return reply(await say(c, 'change'));
    }
    switch (u.intent) {
      case 'rto':
        return reply(await propose(c, 'rto', { reason: /order/i.test(text) || /ऑर्डर|ஆர்டர்/.test(text) ? 'customer_says_not_ordered' : 'customer_refused' }, 'confirmRto', {}));
      case 'prepaid':
        return reply(await propose(c, 'payment-mode', { mode: 'prepaid' }, 'confirmPrepaid', { amount: c.ndr.cod_amount }));
      case 'address':
        return reply(await address(c, u.address, tms));
      case 'reschedule':
        return reply(await reschedule(c, u, today));
    }
    if (c.stage === 'address') {
      const a = c.draft.address || {};
      const pin = findPin(text);
      if (pin) return reply(await address(c, { pincode: pin }, tms));
      if (!['yes', 'no'].includes(u.intent) && text.trim().length > 2) {
        return reply(await address(c, { [a.line1 ? 'landmark' : 'line1']: text.trim() }, tms));
      }
      return reply(await say(c, a.line1 ? (a.pincode ? 'askLandmark' : 'askPin') : 'askLine'));
    }
    if (++c.unclear >= 3) return reply(await handoff(c, 'not_understood'));
    if (u.intent === 'no') {
      // "No" to "do you still want it?" means cancel; confirm before writing.
      if (c.ndr.reason_code === 'CUSTOMER_REFUSED') return reply(await propose(c, 'rto', { reason: 'customer_refused' }, 'confirmRto', {}));
      return reply(await say(c, 'redirect'));
    }
    return reply(await say(c, u.intent === 'yes' ? 'askDay' : 'redirect'));
  });
}

export async function humanAction(id, { takeover, release, text }) {
  return withLock(id, async () => {
    const c = await getConversation(id);
    if (!c) return null;
    if (takeover) { c.status = 'human'; c.pending = null; await event(c, 'human_takeover'); }
    if (release) { c.status = 'in_progress'; c.stage = 'open'; c.draft = {}; c.unclear = 0; await event(c, 'human_release'); }
    if (text) {
      if (await store.get(optKey(c))) throw Object.assign(new Error('Customer has opted out'), { status: 409 });
      c.status = 'human';
      c.messages.push({ from: 'ops', text, at: new Date().toISOString() });
      await event(c, 'message_out', { from: 'ops', text });
    }
    await save(c);
    return c;
  });
}

// Reminder, escalation and retry of unconfirmed writes.
export async function sweep({ tmsOptions, now = Date.now() } = {}) {
  const remindAfter = Number(process.env.REMINDER_AFTER_MINUTES || 60) * 60_000;
  const escalateAfter = Number(process.env.ESCALATE_AFTER_MINUTES || 120) * 60_000;
  const out = { reminded: 0, escalated: 0, retried: 0 };
  for (const summary of await listConversations()) {
    await withLock(summary.id, async () => {
      const c = await getConversation(summary.id);
      if (c.optOutUnsynced) {
        try {
          await createTms(open(c.sealedKey), tmsOptions).write(c.awb, c.ndr.ndr_id, 'opt-out', {});
          delete c.optOutUnsynced;
          await event(c, 'tms_write_ok', { action: 'opt-out' });
          out.retried++;
        } catch { return; }
      } else if (c.status === 'write_pending' && c.pending) {
        await commit(c, createTms(open(c.sealedKey), tmsOptions), { quiet: true });
        out.retried++;
      } else if (c.status === 'awaiting_reply' && !c.repliedAt) {
        if (await store.get(optKey(c))) return;
        if (!c.reminders && now - Date.parse(c.contactedAt) >= remindAfter) {
          c.reminders = 1;
          c.remindedAt = new Date(now).toISOString();
          await say(c, 'reminder');
          out.reminded++;
        } else if (c.reminders && now - Date.parse(c.remindedAt) >= escalateAfter) {
          c.status = 'needs_ops';
          await event(c, 'handoff', { why: 'no_reply' });
          out.escalated++;
        } else return;
      } else return;
      await save(c);
    });
  }
  return out;
}

// Poll one page per tick (the webhook can drop events) and start new conversations.
export async function poll({ apiKey, tmsOptions, maxStarts = Number(process.env.MAX_STARTS_PER_TICK || 3) }) {
  const tms = createTms(apiKey, tmsOptions);
  const cursorKey = `cursor:${tms.tenant}`;
  const page = (await store.get(cursorKey)) || 1;
  const { events, nextPage } = await tms.listNdr({ page });
  let started = 0;
  let left = false;
  for (const ndr of events) {
    const seen = `seen:${tms.tenant}:${ndr.ndr_id}`;
    if (await store.get(seen)) continue;
    if (started >= maxStarts) { left = true; break; }
    await contactOnce({ apiKey, ndr, tmsOptions }) && started++;
  }
  if (!left) await store.set(cursorKey, nextPage || 1);
  return { page, started };
}

export async function contactOnce({ apiKey, ndr, tmsOptions }) {
  const seen = `seen:${sha(apiKey)}:${ndr.ndr_id}`;
  if (!(await store.setIfAbsent(seen, 1, 30 * 864e5))) return null;
  try {
    return await startConversation({ apiKey, ndr, tmsOptions });
  } catch (err) {
    await store.del(seen);
    throw err;
  }
}

export async function metrics() {
  const all = await listConversations();
  const contacted = all.filter((c) => c.contactedAt);
  const resolved = contacted.filter((c) => c.status === 'resolved');
  const rescued = resolved.filter((c) => c.outcome !== 'rto_confirmed');
  const times = resolved.map((c) => (Date.parse(c.resolvedAt) - Date.parse(c.createdAt)) / 60_000).sort((a, b) => a - b);
  const outbound = contacted.reduce((n, c) => n + c.messages.filter((m) => m.from === 'agent').length, 0);
  const tokens = all.reduce((n, c) => n + c.tokens, 0);
  const costInr = outbound * Number(process.env.MESSAGE_INR || 0.35) + (tokens / 1000) * Number(process.env.LLM_INR_PER_1K_TOKENS || 0);
  return {
    contacted: contacted.length,
    replied: contacted.filter((c) => c.repliedAt).length,
    resolved: resolved.length,
    rescued: rescued.length,
    rescuedPct: contacted.length ? Math.round((rescued.length / contacted.length) * 1000) / 10 : 0,
    medianMinutesToResolve: times.length ? Math.round(times[Math.floor((times.length - 1) / 2)] * 10) / 10 : null,
    costPerRescuedInr: rescued.length ? Math.round((costInr / rescued.length) * 100) / 100 : null,
  };
}

export const publicView = (c) => {
  const { sealedKey, token, ...rest } = c;
  const phone = rest.ndr.customer?.phone || '';
  return { ...rest, ndr: { ...rest.ndr, customer: { ...rest.ndr.customer, phone: phone ? `******${phone.slice(-4)}` : '' } } };
};
export { mask };
