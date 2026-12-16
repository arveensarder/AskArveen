const crypto = require('crypto');

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...command) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(command),
  });
  const data = await r.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}

const hash = s => crypto.createHash('sha256').update(String(s)).digest();

// Counts attempts per key and resets after `seconds`
async function tooMany(key, max, seconds) {
  const n = await redis('INCR', key);
  if (n === 1) await redis('EXPIRE', key, seconds);
  return n > max;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const reply = (code, data) => res.status(code).json(data);
  try {
    const ip = hash(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '')
      .toString('hex').slice(0, 16);

    if (req.method === 'POST') {
      const text = String(req.body?.text || '').trim();
      if (!text || text.length > 300) return reply(400, { error: 'Write 1 to 300 characters.' });
      if (await tooMany('rate:' + ip, 5, 60))
        return reply(429, { error: 'Too many questions. Wait a minute and try again.' });
      const item = { id: crypto.randomUUID(), text, at: Date.now() };
      await redis('LPUSH', 'questions', JSON.stringify(item));
      await redis('LTRIM', 'questions', 0, 999);
      return reply(200, { ok: true });
    }

    // Everything below is for you only
    const secret = process.env.ADMIN_PASSWORD;
    if (!secret) return reply(500, { error: 'ADMIN_PASSWORD is not set in Vercel.' });
    const failKey = 'fail:' + ip;
    if (Number(await redis('GET', failKey)) >= 10)
      return reply(429, { error: 'Too many wrong passwords. Try again in 15 minutes.' });
    const given = decodeURIComponent(req.headers['x-admin-password'] || '');
    if (!crypto.timingSafeEqual(hash(given), hash(secret))) {
      await tooMany(failKey, 10, 900);
      return reply(401, { error: 'Wrong password.' });
    }

    const rows = await redis('LRANGE', 'questions', 0, -1);
    if (req.method === 'GET') return reply(200, { questions: rows.map(r => JSON.parse(r)) });
    if (req.method === 'DELETE') {
      const row = rows.find(r => JSON.parse(r).id === req.body?.id);
      if (row) await redis('LREM', 'questions', 1, row);
      return reply(200, { ok: true });
    }
    return reply(405, { error: 'Method not allowed.' });
  } catch (err) {
    console.error(err);
    return reply(500, { error: 'Server error. Check the database connection in Vercel.' });
  }
};
