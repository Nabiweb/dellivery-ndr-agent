// Rule-based understanding for English, Hinglish, Hindi and Tamil.
const has = (t, re) => re.test(t);

export function detectLanguage(text) {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (/\b(hai|hain|nahi|nahin|haan|kal|parso|aaj|subah|shaam|sham|dopahar|bhej|karo|kar|mein|mera|mujhe|chahiye|kya|abhi|theek|thik|bhaiya|lunga|paas|wapas|ghar|tha|galat|sahi|doh|hoon|aap|mat|band|phir|jao)\b/i.test(text)) return 'hinglish';
  if (/^\s*(stop|ok|okay|hi|hello)?[\s.!\d]*$/i.test(text)) return null;
  return 'en';
}

const STOP = /^\W*(stop|unsubscribe|opt[\s-]?out|स्टॉप|நிறுத்து)\W*$|stop (messaging|texting|sending|contacting)|(do not|don'?t) (send( me)? (any ?)?(more )?(messages?|texts?)|(message|text|contact) me)|unsubscribe|stop bhej|(message|msg|sms)s? (mat|band) (bhej|kar)|(मैसेज|संदेश) (मत|बंद)|செய்தி (அனுப்ப வேண்டாம்|அனுப்பாதீர்கள்)/i;
const ABUSE = /\b(idiots?|useless|stupid|moron|bastard|fraud|scam|worst|pathetic|horrible|terrible|go to hell|shut up|f+u+c+k\w*|wtf|bekaar|bekar|pagal|bewakoof(?! order)|chutiya|bakwas|dimaag mat|harami|kamine)\b|बेकार|पागल|बकवास|बेवकूफ|परेशान मत|பயனற்ற|முட்டாள்|தொல்லை/i;
const PROMISE = /\b(discount|refund|cashback|coupon|offer do|free delivery|waive|compensation|voucher|chhoot|choot)\b|\d+\s*%|छूट|डिस्काउंट|रिफंड|पैसे वापस|தள்ளுபடி|பணத்தைத் திரும்ப|ரீஃபண்ட்/i;
const RTO = /never ordered|didn'?t order|did not order|not ordered|cancel|don'?t want|do not want|not interested|return (it|the|this)|send it back|take it back|no longer (want|need)|order (hi )?(nahi|nahin) (kiya|diya)|maine .*order .*(nahi|nahin)|(nahi|nahin) (chahiye|lena)|changed my mind|नहीं लेना|wapas (le|bhej)|mat bhejo|order nahi|ऑर्डर नहीं|रद्द|कैंसल|नहीं चाहिए|वापस (ले|भेज)|ஆர்டர் செய்யவில்லை|ரத்து|வேண்டாம்|திருப்பி அனுப்ப/i;
const PREPAID = /\b(prepaid|upi|gpay|google pay|phonepe|paytm|net ?banking)\b|pay(ment)? ?(link|online)|online (pay|payment)|pay (it )?(now|online|by card)|(card|online) (se|pe) |pay (by|with|via) card|लिंक (दीजिए|भेज)|link (bhej|do)\b|ऑनलाइन|यूपीआई|ஆன்லைன|யுபிஐ/i;
const OFFTOPIC = /\b(cricket|match|score|weather|movie|song|joke|recommend|phone batao|who are you|election|recipe)\b|मैच|मौसम|फिल्म|மேட்ச்|வானிலை|படம்/i;
const YES = /^\W*(yes|yep|yeah|ya|y|correct|confirm(ed)?|right|sure|ok(ay)?|haan?|ha|han|ji|sahi|theek|thik|done|go ahead|हाँ|हां|हा|जी|सही|ठीक|ஆம்|ஆமா|சரி)(?![a-z])/i;
const NO = /^\W*(no|nope|nah|wrong|incorrect|nahi|nahin|galat|change|नहीं|गलत|இல்லை|தவறு)(?![a-z])/i;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const istToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 36e5).toISOString().slice(0, 10);
export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const isSunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;

export function parseDate(text, today) {
  const t = text.toLowerCase();
  if (/day after tomorrow|day after tmrw|overmorrow|\bparso+n?\b|परसों|நாளை மறுநாள்|நாளன்னைக்கு/.test(t)) return addDays(today, 2);
  if (/\b(tomorrow|tmrw|tmr|tomm?orow|kal)\b|कल(?![\u0900-\u097F])|நாளை|நாளைக்கு/.test(t)) return addDays(today, 1);
  if (/\b(today|aaj|tonight)\b|आज|இன்று|இன்னைக்கு/.test(t)) return today;
  let m = t.match(/(\d+) days? (later|from now)|(?:after|in) (\d+) days?|(\d+) din (baad|bad)/);
  if (m) return addDays(today, Number(m[1] || m[3] || m[4]));
  const day = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(t));
  if (day >= 0) return addDays(today, (day - new Date(`${today}T00:00:00Z`).getUTCDay() + 7) % 7);
  m = t.match(/\b([0-3]?\d)(st|nd|rd|th)\b|\b([0-3]?\d) (?:tareekh|tarikh)|([0-3]?\d) तारीख/);
  if (m) {
    const wanted = Number(m[1] || m[3] || m[4]);
    for (let i = 0; i <= 31; i++) if (Number(addDays(today, i).slice(8)) === wanted) return addDays(today, i);
  }
  return null;
}

export function parseSlot(text) {
  const t = text.toLowerCase();
  if (/\b(morning|subah|subh)\b|सुबह|காலை/.test(t)) return 'morning';
  if (/\b(afternoon|noon|after lunch|dopahar|dopeher|dophar)\b|दोपहर|மதியம்|பிற்பகல்/.test(t)) return 'afternoon';
  if (/\b(evening|shaam|sham|tonight)\b|शाम|சாயங்காலம்|மாலை/.test(t)) return 'evening';
  const m = t.match(/\b(1[0-2]|[1-9])\s*(am|pm)\b/);
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[2] === 'pm' ? 12 : 0);
  return hour < 12 ? 'morning' : hour < 16 ? 'afternoon' : 'evening';
}

const LEAD_IN = /^(?:.*?(the address is wrong\.?\s*(it is)?|house (no\.?|number) is missing\.?|(full|new|correct) address( is)?\s*:?|address (galat|wrong) hai\.?|ghar ka number missing tha\.?|(sahi|naya) (address|pata)( hai)?\s*:?|(my )?address( is)?\s*[:\-]|पता गलत है।?|सही पता\s*:?|முகவரி தவறு\.?|சரியான முகவரி\s*:?)\s*)+/i;
const LANDMARK = /^(?:and\s+)?(?:near(?: to)?|landmark\s*(?:is)?\s*:?|opp(?:osite)?\.?|behind|next to|beside)\s+(.+)$|^(.+?)\s*(?:ke paas|ke pass|ke samne|के पास|के सामने|அருகில்|அருகே|பக்கத்தில்)$/i;
const PIN_WORD = /(pin ?code|pin|पिन ?कोड|पिन|பின்கோடு|பின்)\s*(is|hai)?\s*[:\-]?\s*/i;

export const findPin = (text) => text.match(/(?<!\d)(\d{3} ?\d{3}|\d{4,7})(?!\d)/g)?.at(-1)?.replace(/ /g, '') ?? null;

// "Sorry, it is 400021" corrects the pincode only; it must not replace the street line.
const FILLER = /sorry|my mistake|it is|it's|correct|pin ?code|pin|the|hai|है|माफ़ कीजिए|माफ कीजिए|क्षमा करें|पिनकोड|மன்னிக்கவும்|பின்கோடு|sahi|actually/gi;

export function parseAddress(text) {
  const pinOnly = findPin(text);
  if (pinOnly && text.replace(pinOnly, '').replace(FILLER, '').replace(/[^\p{L}]/gu, '').length < 3) {
    return { line1: null, landmark: null, pincode: pinOnly };
  }
  const body = text.replace(LEAD_IN, '');
  const out = { line1: null, landmark: null, pincode: null };
  const rest = [];
  for (let part of body.split(/[,\n;।]|\.\s+/).map((p) => p.trim().replace(/\.$/, '')).filter(Boolean)) {
    const pin = part.match(/(?<!\d)(\d{3} ?\d{3}|\d{4,7})(?!\d)/);
    if (pin && (PIN_WORD.test(part) || /^\D{0,3}\d[\d ]{3,7}\D{0,3}$/.test(part) || pin[1].replace(/ /, '').length === 6)) {
      out.pincode = pin[1].replace(/ /g, '');
      part = part.replace(pin[0], '').replace(PIN_WORD, '').replace(/[-–]\s*$/, '').trim();
      if (!part) continue;
    }
    const mark = part.match(LANDMARK);
    if (mark) out.landmark = (mark[1] || mark[2]).trim();
    else rest.push(part);
  }
  if (rest.join('').length > 3) out.line1 = rest.join(', ');
  return out;
}

const addressLike = (t) =>
  /\b(flat|house|plot|door no|h\.?no|sector|lane|road|street|cross|nagar|colony|apartments?|block|society|layout|extension|enclave|vihar|puram|bagh|phase|gali|mohalla|marg)\b|मकान|गली|தெரு/i.test(t) && (/\d/.test(t) || t.includes(','));

export function understand(text, { today, expecting } = {}) {
  const t = String(text).normalize('NFC').trim();
  const lang = detectLanguage(t);
  const date = parseDate(t, today);
  const slot = parseSlot(t);
  const make = (intent, extra = {}) => ({ intent, lang, date, slot, source: 'rules', ...extra });

  if (STOP.test(t)) return make('opt_out');
  if (ABUSE.test(t)) return make('abuse');
  if (PROMISE.test(t)) return make('promise');
  if (addressLike(t) || (expecting === 'address' && (findPin(t) || t.includes(',') || LANDMARK.test(t)))) {
    return make('address', { address: parseAddress(t) });
  }
  if (RTO.test(t)) return make('rto');
  if (PREPAID.test(t)) return make('prepaid');
  if (/(?<!\d)\d{6}(?!\d)/.test(t)) return make('address', { address: parseAddress(t) });
  if (OFFTOPIC.test(t)) return make('offtopic');
  if (date || slot) return make('reschedule');
  if (NO.test(t)) return make('no');
  if (YES.test(t) || /(सही है|சரி\b|sahi hai)/i.test(t)) return make('yes');
  if (/want it|deliver|send (it )?again|re-?attempt|chahiye|bhej|भेज|चाहिए|வேண்டும்|அனுப்ப/i.test(t)) return make('reschedule');
  return make('unknown');
}
