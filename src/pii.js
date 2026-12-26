// Masking for anything that leaves the app: LLM prompts and logs.
export function mask(text, known = []) {
  let out = String(text ?? '');
  for (const value of known.filter((v) => v && String(v).length > 2)) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[REDACTED]');
  }
  return out
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)*/g, '[ID]')
    .replace(/(\+?91[\s-]?)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, '[PHONE]')
    .replace(/(?<![A-Za-z\d])\d{5,6}(?!\d)/g, '[PIN]');
}

const ADDRESS_CUES = /\b(flat|house|plot|door|h\.?no|sector|lane|road|street|cross|nagar|colony|apartments?|floor|block|near|landmark|opposite|behind|pincode|pin code|address|gali|mohalla|chowk|marg|layout|society|tower)\b|ke paas|के पास|पता|गली|मकान|पिन|அருகில்|முகவரி|தெரு|பின்கோடு|\d{5,6}|\d+\s*[\/-]\s*\d+/i;
export const looksLikeAddress = (text) => ADDRESS_CUES.test(String(text));

export function log(event, data = {}, known = []) {
  console.log(mask(JSON.stringify({ t: new Date().toISOString(), event, ...data }), known));
}
