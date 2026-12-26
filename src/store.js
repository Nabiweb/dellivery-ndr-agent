// Small key-value store: Upstash Redis REST in production, in-memory for local runs and tests.
const url = () => process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

const mem = new Map();
const sets = new Map();
const lists = new Map();
const hits = new Map();
const alive = (k) => {
  const e = mem.get(k);
  if (e && e.exp && e.exp < Date.now()) mem.delete(k);
  return mem.get(k);
};

async function redis(...command) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token()}` },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(5000),
      });
      const body = await res.json();
      if (!res.ok || body.error) throw new Error(`store: ${body.error || res.status}`);
      return body.result;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

// Sliding-window limiter, atomic across serverless instances. Returns ms to wait (0 = go).
const WINDOW_LUA = `redis.call('ZREMRANGEBYSCORE',KEYS[1],0,ARGV[1]-ARGV[2])
if redis.call('ZCARD',KEYS[1]) < tonumber(ARGV[3]) then
redis.call('ZADD',KEYS[1],ARGV[1],ARGV[4]) redis.call('PEXPIRE',KEYS[1],ARGV[2]) return 0 end
local o=redis.call('ZRANGE',KEYS[1],0,0,'WITHSCORES') return tonumber(o[2])+tonumber(ARGV[2])-tonumber(ARGV[1])`;

export const store = {
  durable: () => Boolean(url() && token()),
  async get(key) {
    if (!url()) return structuredClone(alive(key)?.v ?? null);
    const raw = await redis('GET', key);
    return raw == null ? null : JSON.parse(raw);
  },
  async set(key, value) {
    if (!url()) return void mem.set(key, { v: structuredClone(value) });
    await redis('SET', key, JSON.stringify(value));
  },
  async setIfAbsent(key, value, ttlMs) {
    if (!url()) {
      if (alive(key)) return false;
      mem.set(key, { v: value, exp: Date.now() + ttlMs });
      return true;
    }
    return (await redis('SET', key, JSON.stringify(value), 'NX', 'PX', ttlMs)) === 'OK';
  },
  async del(key) {
    if (!url()) return void mem.delete(key);
    await redis('DEL', key);
  },
  async add(key, member) {
    if (!url()) return void (sets.get(key) || sets.set(key, new Set()).get(key)).add(member);
    await redis('SADD', key, member);
  },
  async members(key) {
    if (!url()) return [...(sets.get(key) || [])];
    return redis('SMEMBERS', key);
  },
  async push(key, value) {
    if (!url()) return void (lists.get(key) || lists.set(key, []).get(key)).push(structuredClone(value));
    await redis('RPUSH', key, JSON.stringify(value));
  },
  async list(key) {
    if (!url()) return structuredClone(lists.get(key) || []);
    return (await redis('LRANGE', key, 0, -1)).map((v) => JSON.parse(v));
  },
  async window(key, limit, windowMs) {
    const now = Date.now();
    if (!url()) {
      const recent = (hits.get(key) || []).filter((t) => t > now - windowMs);
      hits.set(key, recent);
      if (recent.length < limit) return recent.push(now), 0;
      return recent[0] + windowMs - now;
    }
    return redis('EVAL', WINDOW_LUA, 1, key, now, windowMs, limit, `${now}-${Math.random()}`);
  },
  reset() {
    mem.clear(); sets.clear(); lists.clear(); hits.clear();
  },
};
