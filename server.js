const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20kb' }));

const USER = process.env.ADMIN_USER || 'admin';
const PASS = process.env.ADMIN_PASS || 'admin123';
// Tuxum yigʻuvchilar sahifasi (/yigim) uchun alohida parol — faqat tuxum yigʻimini kirita oladi
const WPASS = process.env.WORKER_PASS || 'tuxum123';
// Yem chiqaruvchilar sahifasi (/yem) paroli
const YPASS = process.env.YEM_PASS || 'yem123';
const SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('ferma|' + USER + '|' + PASS).digest('hex');

/* ---------- Saqlash: Upstash Redis yoki fayl ---------- */
const R_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const R_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
// DATA_FILE ning papkasi ishlatiladi (yozuvlar shu papkadagi entries.json ga tushadi)
const FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'params.json');

async function redis(cmd) {
  const r = await fetch(R_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + R_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd)
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || 'redis error');
  return j.result;
}

/* ---------- Kunlik kirim-chiqim yozuvlari (har oy alohida hash) ---------- */
const EFILE = path.join(path.dirname(FILE), 'entries.json');
const EKEY = m => 'ferma:e:' + m;
const readEF = () => { try { return JSON.parse(fs.readFileSync(EFILE, 'utf8')); } catch { return {}; } };
const writeEF = d => { fs.mkdirSync(path.dirname(EFILE), { recursive: true }); fs.writeFileSync(EFILE, JSON.stringify(d)); };

async function pipeline(cmds) {
  const r = await fetch(R_URL.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + R_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds)
  });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j)) throw new Error('redis error');
  return j.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}
async function getEntries(months) {
  if (R_URL && R_TOKEN) {
    const res = await pipeline(months.map(m => ['HGETALL', EKEY(m)]));
    const out = [];
    for (const a of res) for (let i = 1; i < (a || []).length; i += 2) out.push(JSON.parse(a[i]));
    return out;
  }
  const d = readEF();
  return months.flatMap(m => Object.values(d[m] || {}));
}
async function putEntry(e) {
  const m = e.date.slice(0, 7);
  if (R_URL && R_TOKEN) return redis(['HSET', EKEY(m), e.id, JSON.stringify(e)]);
  const d = readEF();
  (d[m] = d[m] || {})[e.id] = e;
  writeEF(d);
}
async function delEntry(id) {
  const m = id.slice(0, 7);
  if (R_URL && R_TOKEN) return (await redis(['HDEL', EKEY(m), id])) > 0;
  const d = readEF();
  if (!d[m] || !d[m][id]) return false;
  delete d[m][id];
  writeEF(d);
  return true;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^\d{4}-\d{2}\.[0-9a-f]{12}$/;
const validDate = s => DATE_RE.test(s || '') && !isNaN(Date.parse(s + 'T00:00:00Z')) &&
  new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
function monthsBetween(from, to) {
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const end = to.slice(0, 7), out = [];
  for (;;) {
    const k = y + '-' + String(m).padStart(2, '0');
    out.push(k);
    if (k >= end || out.length >= 36) return out;
    if (++m > 12) { m = 1; y++; }
  }
}
function cleanEntry(b) {
  b = b || {};
  if (!validDate(b.date)) return 'Sana notoʻgʻri';
  if (b.type !== 'in' && b.type !== 'out') return 'Turi notoʻgʻri';
  if (!/^[a-z_]{1,20}$/.test(b.cat || '')) return 'Toifa notoʻgʻri';
  const amount = Math.round(Number(b.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e13) return 'Summa notoʻgʻri';
  const qty = b.qty === '' || b.qty == null ? null : Number(b.qty);
  if (qty !== null && (!Number.isFinite(qty) || qty < 0 || qty > 1e9)) return 'Miqdor notoʻgʻri';
  // Oylik chiqimlar uchun: qaysi oy hisobiga tushishi (masalan, oktyabr maoshi noyabrda toʻlansa)
  const period = b.period ? String(b.period) : null;
  if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return 'Oy notoʻgʻri';
  // Kirim yozuviga xaridor (kontragent ID) bogʻlanishi mumkin
  const contact = b.type === 'in' && b.contact ? String(b.contact) : null;
  if (contact && !CID_RE.test(contact)) return 'Xaridor notoʻgʻri';
  // Kassa: «Kassadan toʻlandi / kassaga tushdi» — 'naqd'; boʻsh — kassaga taʼsir qilmaydi
  const cash = b.cash ? String(b.cash) : null;
  if (cash && !ACC_IDS.includes(cash)) return 'Hisob notoʻgʻri';
  return { date: b.date, type: b.type, cat: b.cat, amount, qty, period, ...(contact ? { contact } : {}), ...(cash ? { cash } : {}), note: String(b.note || '').trim().slice(0, 200) };
}
const CID_RE = /^[a-z0-9_]{1,30}$/;
// Kassa faqat naqd (fermada karta oʻtkazmalari deyarli yoʻq — foydalanuvchi qarori, 2026-12-13)
const ACC_IDS = ['naqd'];

/* ---------- Tuxum sotuvidan avtomatik chiqimlar ---------- */
// Tuxum sotuvi kiritilsa/oʻzgarsa/oʻchirilsa, oʻsha kunning feleka chiqimi qayta hisoblanadi
// (sotilgan klitka × FELEKA_PRICE) va kunlik ish haqi (oylik ÷ 30) yoʻq boʻlsa qoʻshiladi.
const FELEKA_PRICE = Number(process.env.FELEKA_PRICE) || 550;
const SALARY_MONTH = Number(process.env.SALARY_MONTH) || 112600000;
// Avtomatik yozuvlar koʻrinmaydigan `auto` maydoni bilan belgilanadi (eski yozuvlarda izoh boʻlgan)
// Feleka oddiy tuxum ham, siniq tuxum sotuviga ham ketadi
const isEgg = c => c === 'tuxum' || c === 'siniq';
const isAutoFel = e => e.cat === 'klitka' && (e.auto === 'fel' || e.note === 'feleka, avtomatik');
const newId = date => date.slice(0, 7) + '.' + crypto.randomBytes(6).toString('hex');
async function syncAuto(date) {
  const day = (await getEntries([date.slice(0, 7)])).filter(e => e.date === date);
  const qty = day.filter(e => isEgg(e.cat)).reduce((a, e) => a + (e.qty || 0), 0);
  const fel = day.filter(isAutoFel);
  for (const e of fel.slice(qty ? 1 : 0)) await delEntry(e.id);
  if (qty) {
    const amount = Math.round(qty * FELEKA_PRICE);
    if (!fel[0] || fel[0].qty !== qty || fel[0].amount !== amount || fel[0].note)
      await putEntry({ date, type: 'out', cat: 'klitka', amount, qty, period: null, note: '', auto: 'fel', id: fel[0] ? fel[0].id : newId(date), ts: Date.now() });
    if (!day.some(e => e.cat === 'ish'))
      await putEntry({ date, type: 'out', cat: 'ish', amount: Math.round(SALARY_MONTH / 30), qty: null, period: null, note: '', auto: 'ish', id: newId(date), ts: Date.now() });
  }
}
const syncSafe = async (...dates) => { for (const d of new Set(dates)) try { await syncAuto(d); } catch (e) { console.error('syncAuto', d, e.message); } };

/* ---------- Sessiya (imzolangan cookie) ---------- */
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const h = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(h(a), h(b));
const makeToken = (role, days = 7) => {
  const p = Buffer.from(JSON.stringify({ exp: Date.now() + days * 864e5, ...(role ? { role } : {}) })).toString('base64url');
  return p + '.' + sign(p);
};
const readToken = t => {
  if (!t) return null;
  const [p, s] = t.split('.');
  if (!p || !s || !same(sign(p), s)) return null;
  try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return j.exp > Date.now() ? j : null; } catch { return null; }
};
// Admin tokenida role boʻlmaydi; ishchi tokeni (role: 'w') admin sifatida qabul qilinmaydi
const okToken = t => { const j = readToken(t); return !!j && !j.role; };
const okWorker = t => { const j = readToken(t); return !!j && j.role === 'w'; };
const okYem = t => { const j = readToken(t); return !!j && j.role === 'y'; };
const isAdmin = req => okToken(getCookie(req, 'fa'));
const getCookie = (req, n) => {
  const c = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(n + '='));
  return c ? c.slice(n.length + 1) : '';
};
const setCookie = (req, res, val, maxAge, name = 'fa') =>
  res.setHeader('Set-Cookie', `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}` + (req.secure ? '; Secure' : ''));
const auth = (req, res, next) => okToken(getCookie(req, 'fa')) ? next() : res.status(401).json({ error: 'Kirish kerak' });
const authY = (req, res, next) => okYem(getCookie(req, 'fy')) || okToken(getCookie(req, 'fa')) ? next() : res.status(401).json({ error: 'Kirish kerak' });
const authW = (req, res, next) => okWorker(getCookie(req, 'fw')) || okToken(getCookie(req, 'fa')) ? next() : res.status(401).json({ error: 'Kirish kerak' });

/* ---------- Login urinishlarini cheklash ---------- */
const tries = new Map();
function blocked(ip) { const t = tries.get(ip); return t && t.n >= 5 && Date.now() - t.t < 10 * 60e3; }

/* ---------- API ---------- */
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

app.post('/api/login', (req, res) => {
  if (blocked(req.ip)) return res.status(429).json({ error: 'Koʻp urinish. 10 daqiqadan keyin qayta urinib koʻring.' });
  const { username, password } = req.body || {};
  if (same(username || '', USER) && same(password || '', PASS)) {
    tries.delete(req.ip);
    setCookie(req, res, makeToken(), 7 * 86400);
    return res.json({ ok: true });
  }
  const t = tries.get(req.ip) || { n: 0, t: 0 };
  tries.set(req.ip, { n: t.n + 1, t: Date.now() });
  res.status(401).json({ error: 'Login yoki parol notoʻgʻri' });
});

app.post('/api/logout', (req, res) => { setCookie(req, res, '', 0); res.json({ ok: true }); });

// Tuxum yigʻuvchilar: faqat parol, sessiya 60 kun
app.post('/api/wlogin', (req, res) => {
  if (blocked(req.ip)) return res.status(429).json({ error: 'Koʻp urinish. 10 daqiqadan keyin qayta urinib koʻring.' });
  if (same((req.body || {}).password || '', WPASS)) {
    tries.delete(req.ip);
    setCookie(req, res, makeToken('w', 60), 60 * 86400, 'fw');
    return res.json({ ok: true });
  }
  const t = tries.get(req.ip) || { n: 0, t: 0 };
  tries.set(req.ip, { n: t.n + 1, t: Date.now() });
  res.status(401).json({ error: 'Parol notoʻgʻri' });
});
// Yigʻim / yem sahifasidagi «Chiqish» — admin kirishi ham oʻchadi (aks holda admin brauzerida sahifa yana parolsiz ochilardi)
const clearCookies = (req, res, ...names) => res.setHeader('Set-Cookie', names.map(n => `${n}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` + (req.secure ? '; Secure' : '')));
app.post('/api/wlogout', (req, res) => { clearCookies(req, res, 'fw', 'fa'); res.json({ ok: true }); });
app.get('/api/wme', (req, res) => { const admin = okToken(getCookie(req, 'fa')); res.json({ ok: okWorker(getCookie(req, 'fw')) || admin, admin }); });
// Yem chiqaruvchilar: faqat parol, sessiya 60 kun
app.post('/api/ylogin', (req, res) => {
  if (blocked(req.ip)) return res.status(429).json({ error: 'Koʻp urinish. 10 daqiqadan keyin qayta urinib koʻring.' });
  if (same((req.body || {}).password || '', YPASS)) {
    tries.delete(req.ip);
    setCookie(req, res, makeToken('y', 60), 60 * 86400, 'fy');
    return res.json({ ok: true });
  }
  const t = tries.get(req.ip) || { n: 0, t: 0 };
  tries.set(req.ip, { n: t.n + 1, t: Date.now() });
  res.status(401).json({ error: 'Parol notoʻgʻri' });
});
app.post('/api/ylogout', (req, res) => { clearCookies(req, res, 'fy', 'fa'); res.json({ ok: true }); });
app.get('/api/yme', (req, res) => res.json({ ok: okYem(getCookie(req, 'fy')) || isAdmin(req), admin: isAdmin(req) }));
app.get('/api/me', (req, res) => res.json({ admin: okToken(getCookie(req, 'fa')) }));

app.get('/api/entries', async (req, res) => {
  const { from, to } = req.query;
  if (!validDate(from) || !validDate(to) || from > to) return res.status(400).json({ error: 'Sana oraligʻi notoʻgʻri' });
  try {
    const list = (await getEntries(monthsBetween(from, to)))
      .filter(e => e.date >= from && e.date <= to)
      .sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
    res.json(list);
  } catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});

app.post('/api/entries', auth, async (req, res) => {
  const e = cleanEntry(req.body);
  if (typeof e === 'string') return res.status(400).json({ error: e });
  e.id = newId(e.date);
  e.ts = Date.now();
  try { await putEntry(e); if (isEgg(e.cat)) await syncSafe(e.date); res.json(e); }
  catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi. Bazani (Upstash) ulang.' }); }
});

app.put('/api/entries/:id', auth, async (req, res) => {
  const id = req.params.id;
  if (!ID_RE.test(id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  const e = cleanEntry(req.body);
  if (typeof e === 'string') return res.status(400).json({ error: e });
  // Oy oʻzgarsa, yozuv boshqa hashga koʻchadi va yangi ID oladi
  e.id = e.date.slice(0, 7) === id.slice(0, 7) ? id : e.date.slice(0, 7) + '.' + id.slice(8);
  e.ts = Date.now();
  try {
    const old = (await getEntries([id.slice(0, 7)])).find(x => x.id === id);
    if (!old) return res.status(404).json({ error: 'Yozuv topilmadi' });
    if (old.auto) e.auto = old.auto;
    if (e.id !== id) await delEntry(id);
    await putEntry(e);
    if (isEgg(old.cat) || isEgg(e.cat)) await syncSafe(old.date, e.date);
    res.json(e);
  } catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});

app.delete('/api/entries/:id', auth, async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try {
    const id = req.params.id, old = (await getEntries([id.slice(0, 7)])).find(x => x.id === id);
    const ok = await delEntry(id);
    if (ok && isEgg(old.cat)) await syncSafe(old.date);
    res.json({ ok });
  }
  catch (err) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Tuxum yigʻimi: sexlardagi tovuqlar soni va har kuni yigʻilgan tuxum ---------- */
// Har kungi yozuv oʻsha kundagi tovuqlar sonini ham saqlaydi — keyin son oʻzgarsa, eski foizlar buzilmaydi.
const SEX_N = 4;
// Boshlangʻich holat: faqat 3-sexda tovuq bor
const DEFAULT_HENS = [0, 0, 65000, 0];
const LFILE = path.join(path.dirname(FILE), 'lay.json');
const readLF = () => { try { return JSON.parse(fs.readFileSync(LFILE, 'utf8')); } catch { return {}; } };
const writeLF = d => { fs.mkdirSync(path.dirname(LFILE), { recursive: true }); fs.writeFileSync(LFILE, JSON.stringify(d)); };
async function getLay() {
  if (R_URL && R_TOKEN) {
    const [s, h] = await pipeline([['GET', 'ferma:sex'], ['HGETALL', 'ferma:lay']]);
    const recs = [];
    for (let i = 1; i < (h || []).length; i += 2) recs.push(JSON.parse(h[i]));
    return { hens: s ? JSON.parse(s) : DEFAULT_HENS, recs };
  }
  const d = readLF();
  return { hens: d.hens || DEFAULT_HENS, recs: Object.values(d.recs || {}) };
}
async function putLay(r, hens) {
  if (R_URL && R_TOKEN) {
    const cmds = [['HSET', 'ferma:lay', r.date, JSON.stringify(r)]];
    if (hens) cmds.push(['SET', 'ferma:sex', JSON.stringify(hens)]);
    return pipeline(cmds);
  }
  const d = readLF();
  (d.recs = d.recs || {})[r.date] = r;
  if (hens) d.hens = hens;
  writeLF(d);
}
async function delLay(date) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:lay', date])) > 0;
  const d = readLF();
  if (!d.recs || !d.recs[date]) return false;
  delete d.recs[date]; writeLF(d); return true;
}
const LAY_NAME = { dead: 'Oʻlgan tovuqlar', broken: 'Siniq tuxum', trays: 'Chiqqan klitka' };
const countArr = (a, max) => Array.isArray(a) && a.length === SEX_N &&
  a.every(v => v === null || (Number.isInteger(v) && v >= 0 && v <= max));

app.get('/api/lay', async (req, res) => {
  const { from, to } = req.query;
  if (!validDate(from) || !validDate(to) || from > to) return res.status(400).json({ error: 'Sana oraligʻi notoʻgʻri' });
  try {
    const d = await getLay();
    res.json({ hens: d.hens, recs: d.recs.filter(r => r.date >= from && r.date <= to).sort((a, b) => a.date.localeCompare(b.date)) });
  } catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
// {hens: [4], eggs: [4], dead?: [4], broken?: [4]} — dona; null = shu sex boʻyicha kiritilmagan
app.put('/api/lay/:date', auth, async (req, res) => {
  const date = req.params.date, b = req.body || {};
  if (!validDate(date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  if (!countArr(b.hens, 1e6)) return res.status(400).json({ error: 'Tovuqlar soni notoʻgʻri' });
  if (!countArr(b.eggs, 1e6) || b.eggs.every(v => v === null)) return res.status(400).json({ error: 'Tuxum soni notoʻgʻri' });
  const hens = b.hens.map(v => v || 0);
  if (b.eggs.some((v, i) => v && !hens[i])) return res.status(400).json({ error: 'Tuxum kiritilgan sexda tovuqlar soni yoʻq' });
  // Ixtiyoriy: padej (oʻlgan tovuq) va siniq tuxum, sexlar boʻyicha
  for (const k of ['dead', 'broken', 'trays']) if (b[k] != null && !countArr(b[k], 1e6)) return res.status(400).json({ error: LAY_NAME[k] + ' soni notoʻgʻri' });
  const r = { date, hens, eggs: b.eggs, ts: Date.now() };
  for (const k of ['dead', 'broken', 'trays']) if (b[k] && b[k].some(v => v != null)) r[k] = b[k];
  try {
    // Joriy tovuqlar soni faqat eng oxirgi sana kiritilganda yangilanadi (eski kunni tuzatish uni orqaga qaytarmaydi)
    const d = await getLay();
    const latest = d.recs.every(x => x.date <= date);
    await putLay(r, latest ? hens : null);
    await syncIfSale(date);
    res.json(r);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
// Tuxum yigʻuvchilar sahifasidan: bitta sex boʻyicha bir kunlik yozuv (oʻsha kunning boshqa sexlari saqlanib qoladi).
// Faqat oxirgi 7 kun va bugun uchun — eski kunlarni faqat admin tuzatadi.
const tashkentToday = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const shiftDate = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
app.put('/api/wlay/:date', authW, async (req, res) => {
  const date = req.params.date, b = req.body || {}, t = tashkentToday(), adm = okToken(getCookie(req, 'fa'));
  if (!validDate(date) || date > shiftDate(t, 1) || (!adm && date < shiftDate(t, -7))) return res.status(400).json({ error: 'Faqat oxirgi 7 kunni kiritish mumkin' });
  const sex = b.sex;
  if (!Number.isInteger(sex) || sex < 0 || sex >= SEX_N) return res.status(400).json({ error: 'Sex notoʻgʻri' });
  const n = (v, max, req) => v == null || v === '' ? (req ? undefined : null) : Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;
  const v = { hens: n(b.hens, 1e6, true), eggs: n(b.eggs, 1e6, true), dead: n(b.dead, 1e6), broken: n(b.broken, 1e6), trays: n(b.trays, 1e5) };
  if (!v.hens) return res.status(400).json({ error: 'Tovuqlar sonini kiriting' });
  if (v.eggs === undefined) return res.status(400).json({ error: 'Olingan tuxum sonini kiriting' });
  for (const k of ['dead', 'broken', 'trays']) if (v[k] === undefined) return res.status(400).json({ error: LAY_NAME[k] + ' soni notoʻgʻri' });
  try {
    const d = await getLay();
    const old = d.recs.find(x => x.date === date);
    const arr = k => (old && old[k] ? old[k].slice() : Array(SEX_N).fill(null));
    const hens = old ? old.hens.slice() : d.hens.slice();
    hens[sex] = v.hens;
    const r = { date, hens, eggs: arr('eggs'), ts: Date.now() };
    r.eggs[sex] = v.eggs;
    for (const k of ['dead', 'broken', 'trays']) { const a = arr(k); a[sex] = v[k]; if (a.some(x => x != null)) r[k] = a; }
    const latest = d.recs.every(x => x.date <= date);
    await putLay(r, latest ? hens : null);
    await syncIfSale(date);
    res.json(r);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/lay/:date', auth, async (req, res) => {
  if (!validDate(req.params.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  try { res.json({ ok: await delLay(req.params.date) }); }
  catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Tuxum sotuvi yigʻimdan: kimga necha klitka ketdi + kunlik narx ---------- */
// Ishchi /yigim da kuniga xaridorlar boʻyicha klitka sonini kiritadi ({date, items: {xaridorID: klitka}}).
// Har biri kirim-chiqimga avtomatik «Tuxum sotuvi» boʻlib tushadi (auto: 'sale', contact: xaridor): klitka × shu kungi narx.
// Narx — admin qoʻygan oxirgi narx (shu kundan oldingi yoki shu kun); hech qoʻyilmagan boʻlsa — oxirgi qoʻlda kiritilgan tuxum sotuvi narxi.
const SFILE2 = path.join(path.dirname(FILE), 'sales.json');
const readS2 = () => { try { return JSON.parse(fs.readFileSync(SFILE2, 'utf8')); } catch { return {}; } };
const writeS2 = d => { fs.mkdirSync(path.dirname(SFILE2), { recursive: true }); fs.writeFileSync(SFILE2, JSON.stringify(d)); };
async function getSalesAll() {
  if (R_URL && R_TOKEN) {
    const [a, b] = await pipeline([['HGETALL', 'ferma:sales'], ['HGETALL', 'ferma:eggprice']]);
    const vals = x => { const o = []; for (let i = 1; i < (x || []).length; i += 2) o.push(JSON.parse(x[i])); return o; };
    return { sales: vals(a), prices: vals(b) };
  }
  const d = readS2();
  return { sales: Object.values(d.sales || {}), prices: Object.values(d.prices || {}) };
}
async function putH(key, field, v) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:' + key, field, JSON.stringify(v)]);
  const d = readS2(); (d[key === 'eggprice' ? 'prices' : 'sales'] = d[key === 'eggprice' ? 'prices' : 'sales'] || {})[field] = v; writeS2(d);
}
async function delH(key, field) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:' + key, field])) > 0;
  const d = readS2(), k = key === 'eggprice' ? 'prices' : 'sales';
  if (!d[k] || !d[k][field]) return false; delete d[k][field]; writeS2(d); return true;
}
async function eggPriceAt(date, prices) {
  let p = null;
  for (const x of [...prices].sort((a, b) => a.date.localeCompare(b.date))) if (x.date <= date) p = x.price;
  if (p != null) return p;
  // Narx hali qoʻyilmagan: oxirgi qoʻlda kiritilgan tuxum sotuvining 1 klitka narxi (shu va oldingi 2 oy)
  const m0 = date.slice(0, 7), ms = [m0]; let [y, mo] = m0.split('-').map(Number);
  for (let i = 0; i < 2; i++) { if (--mo < 1) { mo = 12; y--; } ms.push(y + '-' + String(mo).padStart(2, '0')); }
  const L = (await getEntries(ms)).filter(e => e.cat === 'tuxum' && e.qty > 0 && !e.auto && e.date <= date).sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
  return L.length ? Math.round(L[0].amount / L[0].qty) : null;
}
// Shu kungi avtomatik tuxum sotuvlarini yigʻim yozuviga moslash; feleka (tuxum soniga bogʻliq) ham qayta hisoblanadi
// Maydalab sotilgan (retail): [{who, q, kind: 'tuxum'|'siniq', pay: 'naqd'|'oylik'|'qarz', price?}] — har biri alohida kirim (auto: 'retail'),
// izohida kimga ketgani; naqd boʻlsa kassaga tushadi. Narx: qatorda yozilgani, boʻlmasa butun — shu kungi narx, siniq — SINIQ_PRICE.
const SINIQ_PRICE = Number(process.env.SINIQ_PRICE) || 20000;
const PAY_NOTE = { oylik: 'oyligidan ushlanadi', qarz: 'qarzga' };
// Shu kungi chiqqan klitka va siniq (barcha sexlar)
function layTotals(r) {
  let trays = 0, broken = 0;
  if (r) r.eggs.forEach((e, i) => {
    if (e == null) return;
    trays += r.trays && r.trays[i] != null ? r.trays[i] : Math.floor(e / 30);
    broken += (r.broken && r.broken[i]) || 0;
  });
  return { trays, broken };
}
// «Qoldi» boʻlmaydi: chiqqan − siniq − optom = maydalab sotilgan. Qatorlarda kimga ketgani yozilmagan qismi
// ham kirimga tushadi («kimga yozilmagan»); siniq ham shunday (hammasi sotiladi).
async function syncSales(date, all) {
  all = all || await getSalesAll();
  const rec = all.sales.find(x => x.date === date), items = rec ? rec.items : {}, retail = ((rec && rec.retail) || []).slice();
  if (rec) {
    const { trays, broken } = layTotals((await getLay()).recs.find(r => r.date === date));
    const opt = Object.values(items).reduce((a, v) => a + v, 0), sq = k => retail.filter(r => r.kind === k).reduce((a, r) => a + r.q, 0);
    const restB = trays - broken - opt - sq('tuxum'), restS = broken - sq('siniq');
    if (trays && restB > 0) retail.push({ who: 'kimga yozilmagan', q: restB, kind: 'tuxum', pay: 'naqd' });
    if (restS > 0) retail.push({ who: 'kimga yozilmagan', q: restS, kind: 'siniq', pay: 'naqd' });
  }
  const day = (await getEntries([date.slice(0, 7)])).filter(e => e.date === date), auto = day.filter(e => e.auto === 'sale');
  const needDaily = Object.keys(items).length || retail.some(r => r.kind === 'tuxum' && !r.price);
  const price = needDaily ? await eggPriceAt(date, all.prices) : null;
  if (needDaily && !price) return false; // narx yoʻq — eski yozuvlarga tegilmaydi
  for (const e of auto) if (!items[e.contact]) await delEntry(e.id);
  for (const [c, q] of Object.entries(items)) {
    const ex = auto.find(e => e.contact === c), amount = Math.round(q * price);
    if (!ex || ex.qty !== q || ex.amount !== amount)
      await putEntry({ date, type: 'in', cat: 'tuxum', amount, qty: q, period: null, contact: c, note: '', auto: 'sale', id: ex ? ex.id : newId(date), ts: Date.now() });
  }
  // Maydalab: tartib boʻyicha mavjud yozuvlarni qayta ishlatamiz, ortiqchasini oʻchiramiz
  const old = day.filter(e => e.auto === 'retail').sort((a, b) => (a.ri ?? 0) - (b.ri ?? 0));
  for (let i = 0; i < retail.length; i++) {
    const r = retail[i], p = r.price || (r.kind === 'siniq' ? SINIQ_PRICE : price);
    const note = [r.who, PAY_NOTE[r.pay]].filter(Boolean).join(' · ');
    const e = { date, type: 'in', cat: r.kind, amount: Math.round(r.q * p), qty: r.q, period: null, ...(r.pay === 'naqd' ? { cash: 'naqd' } : {}),
      note, auto: 'retail', ri: i, pay: r.pay, id: old[i] ? old[i].id : newId(date), ts: Date.now() };
    const o = old[i];
    if (!o || o.cat !== e.cat || o.qty !== e.qty || o.amount !== e.amount || o.note !== e.note || o.cash !== e.cash || o.ri !== i) await putEntry(e);
  }
  for (const e of old.slice(retail.length)) await delEntry(e.id);
  await syncSafe(date);
  return true;
}
function cleanRetail(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > 40) return 'Juda koʻp qator';
  const out = [];
  for (const x of list) {
    const q = Number(x && x.q);
    if (!q) continue;
    if (!Number.isInteger(q) || q < 0 || q > 1e5) return 'Klitka soni notoʻgʻri';
    const who = String(x.who || '').trim().slice(0, 60);
    if (!who) return 'Maydalab sotilganda kimga ketganini yozing';
    const kind = x.kind === 'siniq' ? 'siniq' : 'tuxum', pay = ['naqd', 'oylik', 'qarz'].includes(x.pay) ? x.pay : 'naqd';
    const price = x.price == null || x.price === '' ? null : Math.round(Number(x.price));
    if (price !== null && (!(price > 0) || price > 1e7)) return 'Narx notoʻgʻri';
    out.push({ who, q, kind, pay, ...(price ? { price } : {}) });
  }
  return out;
}
// 2026-12-14: qogʻoz daftardan (rasmlar) 1–13 dekabr sotuvlari — kim optom oldi, maydalab kimga ketdi.
// Optom xaridor hafta kuni boʻyicha (CT_WD). «Д.В» yozuvlari foydalanuvchi aytgani boʻyicha hisobga olinmaydi.
// Shu kunlardagi qoʻlda kiritilgan umumiy «Tuxum sotuvi» / «Siniq tuxum sotuvi» yozuvlari oʻrniga avtomatik yozuvlar turadi.
// 8-dekabr yigʻimi 1 100 klitka (foydalanuvchi aniqlashtirdi). Faqat BIR MARTA bajariladi (ferma:sales:dec26).
const DB_ = (who, q) => ({ who, q, kind: 'tuxum', pay: 'naqd' }), DS_ = (who, q) => ({ who, q, kind: 'siniq', pay: 'naqd' });
const DEC_SALES = {
  '2026-12-01': ['muxammadjon', 1040, [DB_('Hakim aka', 2), DB_('Kaminterin X.', 100), DB_('Qizlar', 20), DB_('Qizlar (gibrit)', 4), DS_('Qizlar', 1), DS_('Sotildi', 1)]],
  '2026-12-02': ['otabek', 1257, [DB_('Hakim aka', 2), DB_('Qizlar', 10), DB_('Abdulhafiz', 2)]],
  '2026-12-03': ['jahongir', 1117, [DB_('Qizlar', 10), DB_('Otchi Iskandar', 2), DB_('Doʻkon', 50)]],
  '2026-12-04': ['muxammadjon', 1122, [DS_('Otchilar', 2)]],
  '2026-12-05': ['ixtiyor', 1001, [DB_('Abdulhafiz', 4), DB_('Sotildi (donalab)', 100)]],
  '2026-12-06': ['jahongir', 1138, [DB_('Hakim aka', 1), DB_('Bahodir polvon', 2)]],
  '2026-12-07': ['muxammadjon', 1057, [DB_('Hakim aka', 2), DB_('Qizlar', 20), DS_('Ilhomjon', 1), DS_('Elektrik Adham aka', 1), DS_('Otga', 2)]],
  '2026-12-08': ['muxammadjon', 1073, [DB_('Qorovul X.', 10), DB_('Hakim aka', 2), DB_('Ilhomjon', 1)]],
  '2026-12-09': ['otabek', 1028, [DB_('Qorovul X.', 10), DB_('Athamhoji', 10), DB_('Qizlar', 5)]],
  '2026-12-10': ['jahongir', 1045, [DB_('Hakim aka', 2), DB_('Obidga ot', 2), DB_('Xusanjon', 2), DB_('Qizlar', 6)]],
  '2026-12-11': ['muxammadjon', 954, [DB_('Otchi polvonlar', 2), DB_('Akmalxon doktor', 2), DB_('Mirzabdulla', 20), DB_('Hakim aka', 2), DS_('Otxona', 3), DB_('Qizlar', 2)]],
  '2026-12-12': ['ixtiyor', 1036, [DB_('Qizlar', 4), DS_('Qizlar', 1), DB_('Hakim aka', 2), DS_('Islom aka', 1), DB_('Sotildi', 10), DS_('Otxona', 1)]],
  '2026-12-13': ['jahongir', 1009, [DS_('Qizlar', 4), DB_('Qizlar', 3), DB_('Hakim aka', 1), DB_('Ilhomjon aka', 1), DB_('Sotildi', 5), DB_('Mirzabdulla', 1)]]
};
let decSeeded = false;
async function seedDecSales() {
  if (decSeeded) return;
  // Bayroq oxirida qoʻyiladi (yarim yoʻlda uzilsa, keyingi soʻrov davom ettiradi — qadamlar takrorlansa ham natija bir xil)
  if (R_URL && R_TOKEN) {
    if (await redis(['GET', 'ferma:sales:dec26'])) { decSeeded = true; return; }
    if ((await redis(['SET', 'ferma:sales:dec26:lock', '1', 'NX', 'EX', '120'])) !== 'OK') return;
  } else if (readS2().dec26) { decSeeded = true; return; }
  try {
    let all = await getSalesAll();
    // Kunlik narx 1-dekabrdan: 36 000 (noyabr–dekabr qoʻlda kiritilgan sotuvlar narxi)
    if (!all.prices.some(p => p.date <= '2026-12-01')) await putH('eggprice', '2026-12-01', { date: '2026-12-01', price: 36000, ts: Date.now() });
    // 8-dekabr: 1 100 klitka
    const L = await getLay(), r8 = L.recs.find(r => r.date === '2026-12-08');
    if (r8) {
      const i = r8.eggs.findIndex(e => e != null);
      if (i >= 0) { const tr = r8.trays ? r8.trays.slice() : Array(SEX_N).fill(null); tr[i] = 1100; r8.eggs[i] = 33000; r8.trays = tr; await putLay(r8, null); }
    }
    all = await getSalesAll();
    for (const [date, [buyer, q, retail]] of Object.entries(DEC_SALES)) {
      const ex = all.sales.find(x => x.date === date);
      const items = ex && Object.keys(ex.items || {}).length ? ex.items : { [buyer]: q };
      await putH('sales', date, { date, items, retail: ex && ex.retail && ex.retail.length ? ex.retail : retail, by: 'daftar', ts: Date.now() });
    }
    all = await getSalesAll();
    const dates = new Set(all.sales.map(x => x.date));
    for (const e of await getEntries(['2026-12']))
      if (!e.auto && (e.cat === 'tuxum' || e.cat === 'siniq') && e.date >= '2026-12-01' && dates.has(e.date)) await delEntry(e.id);
    for (const s of all.sales) if (s.date >= '2026-12-01') await syncSales(s.date, all);
    if (R_URL && R_TOKEN) await redis(['SET', 'ferma:sales:dec26', '1']); else { const d = readS2(); d.dec26 = 1; writeS2(d); }
    decSeeded = true;
  } catch (e) { console.error('seedDecSales', e.message); }
}
// 2026-12-14: foydalanuvchi daftardagi noaniq ismlarni aniqlashtirdi — bir marta almashtiriladi (ferma:sales:ren1)
const NAME_FIX = { 'Kalentershi X.': 'Kaminterin X.', 'Mehatxoʻja': 'Athamhoji', 'Xiyarjon': 'Xusanjon' };
let renDone = false;
async function renameRetail() {
  if (renDone) return;
  if (R_URL && R_TOKEN) {
    if (await redis(['GET', 'ferma:sales:ren1'])) { renDone = true; return; }
    if ((await redis(['SET', 'ferma:sales:ren1:lock', '1', 'NX', 'EX', '60'])) !== 'OK') return;
  } else if (readS2().ren1) { renDone = true; return; }
  try {
    const all = await getSalesAll();
    for (const s of all.sales) {
      if (!(s.retail || []).some(r => NAME_FIX[r.who])) continue;
      s.retail = s.retail.map(r => NAME_FIX[r.who] ? { ...r, who: NAME_FIX[r.who] } : r);
      await putH('sales', s.date, s);
      await syncSales(s.date);
    }
    if (R_URL && R_TOKEN) await redis(['SET', 'ferma:sales:ren1', '1']); else { const d = readS2(); d.ren1 = 1; writeS2(d); }
    renDone = true;
  } catch (e) { console.error('renameRetail', e.message); }
}
// Yigʻim (chiqqan klitka / siniq) oʻzgarsa, shu kunning sotuvi qayta hisoblanadi
async function syncIfSale(date) {
  try { const all = await getSalesAll(); if (all.sales.some(x => x.date === date)) await syncSales(date, all); }
  catch (e) { console.error('syncIfSale', date, e.message); }
}
app.get('/api/sales', async (req, res) => {
  const { from, to } = req.query;
  try {
    await seedDecSales();
    await renameRetail();
    const a = await getSalesAll();
    res.json({ sales: a.sales.filter(x => (!validDate(from) || x.date >= from) && (!validDate(to) || x.date <= to)).sort((x, y) => x.date.localeCompare(y.date)),
      prices: a.prices.sort((x, y) => x.date.localeCompare(y.date)), siniq: SINIQ_PRICE });
  } catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
// Ishchi (yoki admin): shu kuni kimga necha klitka ketdi. Ishchi — oxirgi 7 kun, admin — istalgan kun.
app.put('/api/wsales/:date', authW, async (req, res) => {
  const date = req.params.date, t = tashkentToday(), adm = okToken(getCookie(req, 'fa'));
  if (!validDate(date) || (!adm && (date > shiftDate(t, 1) || date < shiftDate(t, -7)))) return res.status(400).json({ error: 'Faqat oxirgi 7 kunni kiritish mumkin' });
  try {
    const ct = (await getCt()).contacts, items = {};
    for (const [k, v] of Object.entries((req.body || {}).items || {})) {
      if (v == null || v === '' || v === 0) continue;
      if (!ct.some(c => c.id === k && c.kind === 'buyer')) return res.status(400).json({ error: 'Xaridor notoʻgʻri' });
      if (!Number.isInteger(v) || v < 0 || v > 1e6) return res.status(400).json({ error: 'Klitka soni notoʻgʻri' });
      items[k] = v;
    }
    const retail = cleanRetail((req.body || {}).retail);
    if (typeof retail === 'string') return res.status(400).json({ error: retail });
    const r = { date, items, retail, by: adm ? 'admin' : 'ishchi', ts: Date.now() };
    if (Object.keys(items).length || retail.length) await putH('sales', date, r); else await delH('sales', date);
    const ok = await syncSales(date);
    res.json({ ...r, priced: ok });
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
// Kunlik tuxum narxi (1 klitka, soʻm): shu kundan boshlab, keyingi narx qoʻyilguncha amal qiladi
async function resyncFrom(date) {
  const all = await getSalesAll(), next = all.prices.map(p => p.date).filter(d => d > date).sort()[0];
  for (const s of all.sales) if (s.date >= date && (!next || s.date < next)) await syncSales(s.date, all);
}
app.put('/api/eggprice/:date', auth, async (req, res) => {
  const date = req.params.date, price = Math.round(Number((req.body || {}).price));
  if (!validDate(date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  if (!(price > 0) || price > 1e7) return res.status(400).json({ error: 'Narx notoʻgʻri' });
  try { const r = { date, price, ts: Date.now() }; await putH('eggprice', date, r); await resyncFrom(date); res.json(r); }
  catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/eggprice/:date', auth, async (req, res) => {
  if (!validDate(req.params.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  try { const ok = await delH('eggprice', req.params.date); await resyncFrom(req.params.date); res.json({ ok }); }
  catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Yem ombori: kelgan xomashyo, retsept va kunlik sarf ---------- */
// Monokalsiy va Xolin hozir yemga qoʻshilmaydi (retseptda 0 kg), lekin roʻyxatda qoladi
// Qoldiq (common.js stockCalc) = oxirgi ombor sanogʻi (sanoq boʻlmasa boshlangʻich qoldiq, start kuni ertalab)
// + keyin kelgan − (kunlik sarf × retseptdagi ulush) har kun uchun.
// Sozlama Redis'da `ferma:stockcfg`, kelganlar `ferma:stockin` hash'da; fayl rejimida data/stock.json.
const DEFAULT_STOCK = {
  items: [
    ['bugdoy', 'Bugʻdoy', 2300, 4000], ['soya', 'Soya', 447, 10650], ['semichka', 'Semichka', 680, 3900],
    ['yog', 'Yogʻ', 140, 18500], ['lizin', 'Lizin', 2, 23000], ['metionin', 'Metionin', 1.5, 80000],
    ['monokalsiy', 'Monokalsiy', 0, 19000], ['soda', 'Soda', 6, 9000], ['tuz', 'Tuz', 12, 1300],
    ['izviz', 'Izviz', 374, 300], ['xolin', 'Xolin', 0, 25000], ['premiks', 'Premiks', 4, 130000]
  ].map(([id, name, kg, price]) => ({ id, name, kg, price })),
  daily: [{ from: '2026-11-01', kg: 7200 }],
  start: '2026-11-01',
  open: {}
};
const SFILE = path.join(path.dirname(FILE), 'stock.json');
const readSF = () => { try { return JSON.parse(fs.readFileSync(SFILE, 'utf8')); } catch { return {}; } };
const writeSF = d => { fs.mkdirSync(path.dirname(SFILE), { recursive: true }); fs.writeFileSync(SFILE, JSON.stringify(d)); };
// Joʻja retsepti (1 qorishma, kg) — 2026-12-05 foydalanuvchi bergan. Sozlamaga faqat BIR MARTA qoʻshiladi
// (Redis bayrogʻi ferma:stockcfg:jrcp), keyin admin /ombor/admin da oʻzgartiradi. [id, nom, kg, narx soʻm/kg]
const JOJA_RCP = [
  ['bugdoy', 'Bugʻdoy', 332.1, 4000], ['makka', 'Makka', 251, 3800], ['soya', 'Soya', 325.5, 11000],
  ['semichka', 'Semichka shrot', 40, 3800], ['yog', 'Semichka yogʻ', 13, 18000], ['izviz', 'Izves', 20, 300],
  ['monokalsiy', 'Monokalsiy', 10, 18000], ['joja_premiks', 'Joʻja premiks', 1, 120000], ['tuz', 'Tuz', 2, 1000],
  ['metionin', 'Metionin', 0.5, 80000], ['lizin', 'Lizin', 1.5, 25000], ['xolin', 'Xolin', 0.3, 25000],
  ['adsarben', 'Adsarben', 1, 35000], ['trabiotik', 'Trabiotik', 0.5, 120000]
];
function addJojaRcp(cfg) {
  const items = cfg.items.map(i => ({ ...i }));
  for (const [id, name, jkg, price] of JOJA_RCP) {
    const it = items.find(i => i.id === id);
    // Mavjud mahsulot narxi ham shu roʻyxatdagi narxga yangilanadi (foydalanuvchi soʻrovi, 2026-12-05)
    if (it) { it.jkg = jkg; it.price = price; } else items.push({ id, name, kg: 0, jkg, price });
  }
  return { ...cfg, items };
}
async function getStock() {
  if (R_URL && R_TOKEN) {
    const [c, h, k, o, j] = await pipeline([['GET', 'ferma:stockcfg'], ['HGETALL', 'ferma:stockin'], ['HGETALL', 'ferma:stockcount'], ['HGETALL', 'ferma:stockout'], ['GET', 'ferma:stockcfg:jrcp']]);
    const vals = a => { const o = []; for (let i = 1; i < (a || []).length; i += 2) o.push(JSON.parse(a[i])); return o; };
    let cfg = c ? JSON.parse(c) : DEFAULT_STOCK;
    if (!j && (await redis(['SET', 'ferma:stockcfg:jrcp', '1', 'NX'])) === 'OK') {
      cfg = addJojaRcp(cfg); await redis(['SET', 'ferma:stockcfg', JSON.stringify(cfg)]);
    }
    const st = fifoCost({ cfg, recs: vals(h), counts: vals(k), outs: vals(o) });
    // Bir marta: avtomatik «Yem» yozuvi paydo boʻlishidan oldin kiritilgan tovuq chiqimlari ham kirim-chiqimga tushadi
    if ((await redis(['SET', 'ferma:yemsync', '1', 'NX'])) === 'OK')
      for (const x of st.outs) if (x.grp === 'tovuq') await syncYemSafe(x.date, st);
    // Bir marta (2026-12-17): «Yem» yozuvlari partiya narxlari boʻyicha qayta hisoblanadi
    if ((await redis(['SET', 'ferma:yemfifo', '1', 'NX'])) === 'OK') await syncYemFrom(cfg.start, null, st);
    return st;
  }
  const d = readSF();
  if (!d.jrcp) { d.cfg = addJojaRcp(d.cfg || DEFAULT_STOCK); d.jrcp = 1; writeSF(d); }
  return fifoCost({ cfg: d.cfg || DEFAULT_STOCK, recs: Object.values(d.recs || {}), counts: Object.values(d.counts || {}), outs: Object.values(d.outs || {}) });
}
// Chiqim tannarxi partiyalar boʻyicha (2026-12-17 foydalanuvchi: soya avval 10 800, keyin Eldordan 9 900 dan kelgan —
// tannarx shu ishlatilayotgan partiya narxida chiqsin). Har mahsulot uchun navbat: birinchi kelgan — birinchi ishlatiladi.
// Kun tartibi: kelgan → chiqarilgan → ombor sanogʻi (kechqurun). Sanoq navbatni toʻgʻrilaydi: kam boʻlsa eng eskisidan
// olib tashlanadi, koʻp boʻlsa farq eng oldiga qoʻyiladi. Narxi yozilmagan partiya — ombordagi narx; navbat boʻsh
// boʻlsa — oxirgi maʼlum narx. Natija: har chiqimga o.cost = {mahsulot: soʻm}.
function fifoCost(st) {
  const cfg = st.cfg, s0 = shiftDate(cfg.start, -1), E = 1e-9;
  const cp = id => (cfg.items.find(i => i.id === id) || {}).price || 0;
  const byTs = (a, b) => (a.ts || 0) - (b.ts || 0);
  for (const o of st.outs) o.cost = {};
  const outs = st.outs.filter(o => o.date > s0);
  for (const { id } of cfg.items) {
    const open = (cfg.open || {})[id];
    let Q = open ? [{ kg: open, p: cp(id) }] : [], last = cp(id);
    const R = st.recs.filter(r => r.item === id && r.date > s0), C = st.counts.filter(c => c.date >= s0 && id in c.items), O = outs.filter(o => o.items[id]);
    const days = [...new Set([...R, ...C, ...O].map(x => x.date))].sort();
    for (const d of days) {
      for (const r of R.filter(r => r.date === d).sort(byTs)) { const p = r.price != null ? r.price : cp(id); Q.push({ kg: r.kg, p }); last = p; }
      for (const o of O.filter(o => o.date === d).sort(byTs)) {
        let need = o.items[id], sum = 0;
        while (need > E && Q.length) { const l = Q[0], t = Math.min(l.kg, need); sum += t * l.p; l.kg -= t; need -= t; last = l.p; if (l.kg <= E) Q.shift(); }
        o.cost[id] = Math.round(sum + Math.max(0, need) * last);
      }
      const c = C.find(c => c.date === d);
      if (c) {
        const have = Q.reduce((a, l) => a + l.kg, 0), want = c.items[id];
        if (want > have + E) Q.unshift({ kg: want - have, p: Q.length ? Q[0].p : last });
        else { let drop = have - want; while (drop > E && Q.length) { const l = Q[0], t = Math.min(l.kg, drop); l.kg -= t; drop -= t; if (l.kg <= E) Q.shift(); } }
      }
    }
  }
  for (const o of st.outs) for (const [k, v] of Object.entries(o.items)) if (!(k in o.cost)) o.cost[k] = Math.round(v * cp(k));
  return st;
}
const outCost = o => Object.values(o.cost || {}).reduce((a, b) => a + b, 0);
// Kunlik yem chiqimi: kuniga har guruh (tovuq / joʻja) uchun bitta yozuv, kaliti "sana.guruh"
const OUT_GRPS = ['tovuq', 'joja'];
async function putStockOut(r) {
  const k = r.date + '.' + r.grp;
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:stockout', k, JSON.stringify(r)]);
  const d = readSF(); (d.outs = d.outs || {})[k] = r; writeSF(d);
}
// Tovuqlarga chiqarilgan yem kirim-chiqim yozuvlariga (admin panel) avtomatik «Yem» chiqimi boʻlib tushadi:
// miqdor = jami kg, summa = kg × ombordagi narx. Shu kunga qoʻlda yozilgan «Yem» boʻlsa — oʻsha yozuv yangilanadi
// (ikki marta hisoblanmasin). Joʻja yemi fermaning kirim-chiqimiga qoʻshilmaydi (joʻja hisobi alohida).
async function syncYem(date, st, ents) {
  st = st || await getStock();
  const o = st.outs.find(x => x.date === date && x.grp === 'tovuq');
  const day = (ents || await getEntries([date.slice(0, 7)])).filter(e => e.date === date && e.type === 'out' && e.cat === 'yem');
  const auto = day.filter(e => e.auto === 'yem');
  if (!o) { for (const e of auto) await delEntry(e.id); return; }
  const qty = Math.round(Object.values(o.items).reduce((a, b) => a + b, 0) * 100) / 100;
  const amount = Math.round(outCost(o));
  const keep = auto[0] || day[0];
  for (const e of auto) if (e !== keep) await delEntry(e.id);
  if (keep && keep.auto === 'yem' && keep.qty === qty && keep.amount === amount) return;
  await putEntry({ date, type: 'out', cat: 'yem', amount, qty, period: null, note: 'ombordan avtomatik', auto: 'yem',
    id: keep ? keep.id : newId(date), ts: Date.now() });
}
const syncYemSafe = async (date, st) => { try { await syncYem(date, st); } catch (e) { console.error('syncYem', date, e.message); } };
// Partiya narxi, kelgan yem, sanoq yoki chiqim oʻzgarsa, keyingi kunlarning tannarxi ham oʻzgaradi — shu kundan boshlab
// barcha tovuq chiqimlarining «Yem» yozuvi yangilanadi (oʻzgarmaganlari tegilmaydi). date — oʻchirilgan chiqim kuni ham.
async function syncYemFrom(from, date, st) {
  try {
    st = st || await getStock();
    const D = [...new Set([...st.outs.filter(o => o.grp === 'tovuq' && o.date >= from).map(o => o.date), ...(date ? [date] : [])])].sort();
    const M = [...new Set(D.map(d => d.slice(0, 7)))], ents = await getEntries(M);
    for (const d of D) await syncYem(d, st, ents);
  } catch (e) { console.error('syncYemFrom', from, e.message); }
}
async function delStockOut(date, grp) {
  const k = date + '.' + grp;
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:stockout', k])) > 0;
  const d = readSF();
  if (!d.outs || !d.outs[k]) return false;
  delete d.outs[k]; writeSF(d); return true;
}
// Ombor sanogʻi: shu kuni kechqurun omborda qolgan (sanab chiqilgan) miqdor, mahsulotlar boʻyicha kg
async function putStockCount(r) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:stockcount', r.date, JSON.stringify(r)]);
  const d = readSF(); (d.counts = d.counts || {})[r.date] = r; writeSF(d);
}
async function delStockCount(date) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:stockcount', date])) > 0;
  const d = readSF();
  if (!d.counts || !d.counts[date]) return false;
  delete d.counts[date]; writeSF(d); return true;
}
async function putStockCfg(cfg) {
  if (R_URL && R_TOKEN) return redis(['SET', 'ferma:stockcfg', JSON.stringify(cfg)]);
  const d = readSF(); d.cfg = cfg; writeSF(d);
}
async function putStockIn(r) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:stockin', r.id, JSON.stringify(r)]);
  const d = readSF(); (d.recs = d.recs || {})[r.id] = r; writeSF(d);
}
async function delStockIn(id) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:stockin', id])) > 0;
  const d = readSF();
  if (!d.recs || !d.recs[id]) return false;
  delete d.recs[id]; writeSF(d); return true;
}
const kgOk = (v, max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
function cleanStockCfg(b) {
  b = b || {};
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40) return 'Mahsulotlar roʻyxati notoʻgʻri';
  const items = [], ids = new Set();
  for (const i of b.items) {
    if (!i || !/^[a-z_]{1,20}$/.test(i.id || '') || ids.has(i.id)) return 'Mahsulot ID notoʻgʻri';
    const name = String(i.name || '').trim().slice(0, 40);
    if (!name) return 'Mahsulot nomi boʻsh';
    if (!kgOk(i.kg, 1e6)) return name + ': retseptdagi kg notoʻgʻri';
    if (!kgOk(i.price, 1e9)) return name + ': narx notoʻgʻri';
    if (i.jkg != null && !kgOk(i.jkg, 1e6)) return name + ': joʻja retseptidagi kg notoʻgʻri';
    ids.add(i.id); items.push({ id: i.id, name, kg: i.kg, ...(i.jkg > 0 ? { jkg: i.jkg } : {}), price: Math.round(i.price) });
  }
  if (!items.some(i => i.kg > 0)) return 'Retsept boʻsh';
  if (!Array.isArray(b.daily) || !b.daily.length || b.daily.length > 100) return 'Kunlik sarf notoʻgʻri';
  const daily = [], froms = new Set();
  for (const r of b.daily) {
    if (!r || !validDate(r.from) || froms.has(r.from) || !kgOk(r.kg, 1e6)) return 'Kunlik sarf notoʻgʻri';
    froms.add(r.from); daily.push({ from: r.from, kg: r.kg });
  }
  daily.sort((x, y) => x.from.localeCompare(y.from));
  if (!validDate(b.start)) return 'Boshlanish sanasi notoʻgʻri';
  const open = {};
  for (const [k, v] of Object.entries(b.open || {})) {
    if (!ids.has(k) || !kgOk(v, 1e7)) return 'Boshlangʻich qoldiq notoʻgʻri';
    if (v) open[k] = v;
  }
  return { items, daily, start: b.start, open };
}

app.get('/api/stock', async (req, res) => {
  try { res.json(await getStock()); }
  catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
app.put('/api/stock/cfg', auth, async (req, res) => {
  const cfg = cleanStockCfg(req.body);
  if (typeof cfg === 'string') return res.status(400).json({ error: cfg });
  try { await putStockCfg(cfg); await syncYemFrom(cfg.start); res.json(cfg); }
  catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
// Omborga kelgan xomashyo: {date, item, kg, note?}
// Yem ishchisi faqat oxirgi 7 kunni kiritadi/oʻchiradi; admin — istalgan kunni
const yemDateOk = (req, date) => validDate(date) && (isAdmin(req) || (date <= shiftDate(tashkentToday(), 1) && date >= shiftDate(tashkentToday(), -7)));
const OLD_MSG = 'Faqat oxirgi 7 kunni kiritish yoki oʻzgartirish mumkin';
// Kelgan partiya narxi, soʻm/kg: boʻsh — null (narx yozilmagan), notoʻgʻri — undefined
const inPriceOf = v => v == null || v === '' ? null : Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 1e9 ? Math.round(Number(v) * 100) / 100 : undefined;
// Omborga kelgan yemni faqat admin kiritadi
app.post('/api/stock/in', auth, async (req, res) => {
  const b = req.body || {};
  if (!validDate(b.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  const kg = Number(b.kg);
  if (!(kg > 0) || kg > 1e6) return res.status(400).json({ error: 'Ogʻirlik (kg) notoʻgʻri' });
  try {
    const { cfg } = await getStock();
    if (!cfg.items.some(i => i.id === b.item)) return res.status(400).json({ error: 'Mahsulot notoʻgʻri' });
    const price = inPriceOf(b.price);
    if (price === undefined) return res.status(400).json({ error: 'Narx notoʻgʻri' });
    const supplier = b.supplier ? String(b.supplier) : null;
    if (supplier && !CID_RE.test(supplier)) return res.status(400).json({ error: 'Yetkazuvchi notoʻgʻri' });
    const r = { id: newId(b.date), date: b.date, item: b.item, kg: Math.round(kg * 100) / 100, ...(price != null ? { price } : {}), ...(supplier ? { supplier } : {}), note: String(b.note || '').trim().slice(0, 200), ts: Date.now() };
    await putStockIn(r);
    await syncYemFrom(r.date);
    res.json(r);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
// Kelgan yemning narxini (soʻm/kg) yoki yetkazuvchisini keyin qoʻyish/oʻzgartirish: {price} va/yoki {supplier};
// boʻsh qiymat — olib tashlanadi. Yuborilmagan maydon oʻzgarmaydi.
app.put('/api/stock/in/:id', auth, async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  const b = req.body || {}, price = 'price' in b ? inPriceOf(b.price) : null;
  if (price === undefined) return res.status(400).json({ error: 'Narx notoʻgʻri' });
  const supplier = b.supplier ? String(b.supplier) : null;
  if (supplier && !CID_RE.test(supplier)) return res.status(400).json({ error: 'Yetkazuvchi notoʻgʻri' });
  try {
    const old = (await getStock()).recs.find(x => x.id === req.params.id);
    if (!old) return res.status(404).json({ error: 'Yozuv topilmadi' });
    const r = { ...old };
    if ('price' in b) { delete r.price; if (price != null) r.price = price; }
    if ('supplier' in b) { delete r.supplier; if (supplier) r.supplier = supplier; }
    await putStockIn(r);
    await syncYemFrom(r.date);
    res.json(r);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/stock/in/:id', auth, async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try { const ok = await delStockIn(req.params.id); await syncYemFrom('2000-01-01'); res.json({ ok }); }
  catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

// Ombor sanogʻi: {items: {id: kg}} — faqat sanalgan mahsulotlar
app.put('/api/stock/count/:date', auth, async (req, res) => {
  const date = req.params.date, b = req.body || {};
  if (!validDate(date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  try {
    const { cfg } = await getStock(), items = {};
    for (const [k, v] of Object.entries(b.items || {})) {
      if (!cfg.items.some(i => i.id === k)) return res.status(400).json({ error: 'Mahsulot notoʻgʻri' });
      if (v === null || v === '') continue;
      if (!kgOk(v, 1e7)) return res.status(400).json({ error: 'Miqdor notoʻgʻri' });
      items[k] = Math.round(v * 100) / 100;
    }
    if (!Object.keys(items).length) return res.status(400).json({ error: 'Hech boʻlmasa bitta mahsulot qoldigʻini kiriting' });
    const r = { date, items, ts: Date.now() };
    await putStockCount(r);
    await syncYemFrom(date);
    res.json(r);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/stock/count/:date', auth, async (req, res) => {
  if (!validDate(req.params.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  try { const ok = await delStockCount(req.params.date); await syncYemFrom(req.params.date); res.json({ ok }); }
  catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

// Kunlik chiqim: {items: {id: kg}, note?} — shu kun shu guruhga chiqarilgan yem (almashtiriladi)
app.put('/api/stock/out/:date/:grp', authY, async (req, res) => {
  const { date, grp } = req.params, b = req.body || {};
  if (!validDate(date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  if (!yemDateOk(req, date)) return res.status(400).json({ error: OLD_MSG });
  if (!OUT_GRPS.includes(grp)) return res.status(400).json({ error: 'Guruh notoʻgʻri' });
  try {
    const { cfg } = await getStock(), items = {};
    for (const [k, v] of Object.entries(b.items || {})) {
      if (!cfg.items.some(i => i.id === k)) return res.status(400).json({ error: 'Mahsulot notoʻgʻri' });
      if (v === null || v === '' || v === 0) continue;
      if (!kgOk(v, 1e6)) return res.status(400).json({ error: 'Miqdor notoʻgʻri' });
      items[k] = Math.round(v * 100) / 100;
    }
    if (!Object.keys(items).length) return res.status(400).json({ error: 'Hech boʻlmasa bitta mahsulot miqdorini kiriting' });
    const r = { date, grp, items, note: String(b.note || '').trim().slice(0, 200), by: isAdmin(req) ? 'admin' : 'ishchi', ts: Date.now() };
    await putStockOut(r);
    await syncYemFrom(date, grp === 'tovuq' ? date : null);
    res.json(r);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/stock/out/:date/:grp', authY, async (req, res) => {
  const { date, grp } = req.params;
  if (!validDate(date) || !OUT_GRPS.includes(grp)) return res.status(400).json({ error: 'Sana yoki guruh notoʻgʻri' });
  if (!yemDateOk(req, date)) return res.status(400).json({ error: OLD_MSG });
  try { const ok = await delStockOut(date, grp); await syncYemFrom(date, grp === 'tovuq' ? date : null); res.json({ ok }); }
  catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Kontragentlar: yem yetkazuvchilar va tuxum xaridorlari, toʻlovlar ---------- */
// Kontragent: {id, kind: 'supplier'|'buyer', name, phone, note, items: [mahsulot ID] (yetkazuvchi), days (xaridor: haftada necha kunlik oladi),
//   open: boshlangʻich qarz (openDate kuni ertalab; yetkazuvchi — bizning qarzimiz, xaridor — uning qarzi), openDate}
// Toʻlov: {id, date, contact, amount, note} — yetkazuvchiga berilgan yoki xaridordan olingan pul.
// Qarz = open + openDate dan boshlab (yetkazuvchi: kelgan yem kg × narx | xaridor: unga sotilgan kirim yozuvlari) − toʻlovlar.
const CT_OPEN = '2026-12-12';
const VIT = ['premiks', 'lizin', 'metionin', 'monokalsiy', 'xolin', 'joja_premiks', 'adsarben', 'trabiotik'];
// 2026-12-12 foydalanuvchi bergan roʻyxat; faqat BIR MARTA yoziladi (ferma:contacts:seeded), keyin /hamkorlar da oʻzgartiriladi
const CT_SEED = [
  ['aziz', 'supplier', 'Aziz aka', '', ['bugdoy'], 430e6],
  ['eldor', 'supplier', 'Eldor', 'Toshkent', ['soya', 'semichka'], 160e6],
  ['ulugbek', 'supplier', 'Ulugʻbek', '', ['soya'], 110e6],
  ['akmal', 'supplier', 'Akmal aka (doktor)', 'premiks va barcha vitaminlar', VIT, 80e6],
  ['olim', 'supplier', 'Olim aka', 'Namangan', ['yog'], 0],
  ['shirsov', 'supplier', 'Shirsov', 'Angren', ['izviz'], 0],
  ['muxammadjon', 'buyer', 'Muxammadjon', '', 3, 0],
  ['jahongir', 'buyer', 'Jahongir', '', 2, 0],
  ['ixtiyor', 'buyer', 'Ixtiyor', '', 1, 0],
  ['otabek', 'buyer', 'Otabek', '', 1, 0]
].map(([id, kind, name, note, x, open]) => ({ id, kind, name, phone: '', note, ...(kind === 'supplier' ? { items: x } : { days: x }), open, openDate: CT_OPEN, ts: 0 }));
const CFILE = path.join(path.dirname(FILE), 'contacts.json');
const readCF = () => { try { return JSON.parse(fs.readFileSync(CFILE, 'utf8')); } catch { return null; } };
const writeCF = d => { fs.mkdirSync(path.dirname(CFILE), { recursive: true }); fs.writeFileSync(CFILE, JSON.stringify(d)); };
// 2026-12-14 foydalanuvchi aytgan jadval: Du, Se, Ju — Muxammadjon; Chor — Otabek; Pay, Yak — Jahongir; Shan — Ixtiyor.
// Faqat BIR MARTA qoʻyiladi (ferma:contacts:wd), keyin admin panelda oʻzgartiriladi.
const CT_WD = { muxammadjon: [1, 2, 5], otabek: [3], jahongir: [0, 4], ixtiyor: [6] };
const withWd = c => CT_WD[c.id] && !c.wd ? { ...c, wd: CT_WD[c.id], days: CT_WD[c.id].length } : c;
// 2026-12-14 foydalanuvchi: tuxum xaridorlarining qarzi dekabr boshidan hisoblanadi (ferma:contacts:od1, bir marta)
const BUY_OPEN = '2026-12-01';
const withOd = c => c.kind === 'buyer' && c.openDate === CT_OPEN ? { ...c, openDate: BUY_OPEN } : c;
async function getCt() {
  if (R_URL && R_TOKEN) {
    if ((await redis(['SET', 'ferma:contacts:seeded', '1', 'NX'])) === 'OK')
      await redis(['HSET', 'ferma:contacts', ...CT_SEED.flatMap(c => [c.id, JSON.stringify(c)])]);
    let [c, p, wdDone, odDone] = await pipeline([['HGETALL', 'ferma:contacts'], ['HGETALL', 'ferma:pays'], ['GET', 'ferma:contacts:wd'], ['GET', 'ferma:contacts:od1']]);
    const vals = a => { const o = []; for (let i = 1; i < (a || []).length; i += 2) o.push(JSON.parse(a[i])); return o; };
    let cs = vals(c);
    if (!wdDone && (await redis(['SET', 'ferma:contacts:wd', '1', 'NX'])) === 'OK') {
      const upd = cs.map(withWd).filter((x, i) => x !== cs[i]);
      if (upd.length) await redis(['HSET', 'ferma:contacts', ...upd.flatMap(x => [x.id, JSON.stringify(x)])]);
      cs = cs.map(withWd);
    }
    if (!odDone && (await redis(['SET', 'ferma:contacts:od1', '1', 'NX'])) === 'OK') {
      const upd = cs.map(withOd).filter((x, i) => x !== cs[i]);
      if (upd.length) await redis(['HSET', 'ferma:contacts', ...upd.flatMap(x => [x.id, JSON.stringify(x)])]);
      cs = cs.map(withOd);
    }
    return { contacts: cs, pays: vals(p) };
  }
  let d = readCF();
  if (!d) { d = { contacts: Object.fromEntries(CT_SEED.map(c => [c.id, c])), pays: {} }; writeCF(d); }
  if (!d.wdDone) { for (const k in d.contacts) d.contacts[k] = withWd(d.contacts[k]); d.wdDone = 1; writeCF(d); }
  if (!d.od1) { for (const k in d.contacts) d.contacts[k] = withOd(d.contacts[k]); d.od1 = 1; writeCF(d); }
  return { contacts: Object.values(d.contacts), pays: Object.values(d.pays) };
}
async function putCt(c) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:contacts', c.id, JSON.stringify(c)]);
  await getCt(); const d = readCF(); d.contacts[c.id] = c; writeCF(d);
}
async function delCt(id) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:contacts', id])) > 0;
  await getCt(); const d = readCF(); if (!d.contacts[id]) return false; delete d.contacts[id]; writeCF(d); return true;
}
async function putPay(p) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:pays', p.id, JSON.stringify(p)]);
  await getCt(); const d = readCF(); d.pays[p.id] = p; writeCF(d);
}
async function delPay(id) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:pays', id])) > 0;
  await getCt(); const d = readCF(); if (!d.pays[id]) return false; delete d.pays[id]; writeCF(d); return true;
}
const money0 = v => v === '' || v == null ? 0 : Number(v);
function cleanCt(b, old) {
  b = b || {};
  const kind = old ? old.kind : b.kind;
  if (kind !== 'supplier' && kind !== 'buyer') return 'Turi notoʻgʻri';
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) return 'Ismini yozing';
  const open = money0(b.open);
  if (!Number.isFinite(open) || Math.abs(open) > 1e13) return 'Boshlangʻich qarz notoʻgʻri';
  const openDate = b.openDate || (old && old.openDate) || CT_OPEN;
  if (!validDate(openDate)) return 'Sana notoʻgʻri';
  const c = { id: old ? old.id : '', kind, name, phone: String(b.phone || '').trim().slice(0, 40), note: String(b.note || '').trim().slice(0, 200),
    open: Math.round(open), openDate, ts: Date.now() };
  if (kind === 'supplier') {
    const items = Array.isArray(b.items) ? b.items.filter(x => /^[a-z_]{1,20}$/.test(x)).slice(0, 40) : [];
    c.items = [...new Set(items)];
  } else {
    // wd: qaysi hafta kunlari oladi (0 = yakshanba … 6 = shanba); days = shu kunlar soni
    const wd = Array.isArray(b.wd) ? [...new Set(b.wd.map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6))].sort() : (old && old.wd) || [];
    const days = wd.length || Number(b.days || 0);
    if (!Number.isInteger(days) || days < 0 || days > 7) return 'Haftada necha kunlik — 0–7';
    c.days = days; c.wd = wd;
  }
  return c;
}
app.get('/api/contacts', async (req, res) => {
  try { res.json(await getCt()); } catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
app.post('/api/contacts', auth, async (req, res) => {
  const c = cleanCt(req.body);
  if (typeof c === 'string') return res.status(400).json({ error: c });
  c.id = 'k' + crypto.randomBytes(5).toString('hex');
  try { await putCt(c); res.json(c); } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.put('/api/contacts/:id', auth, async (req, res) => {
  if (!CID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try {
    const old = (await getCt()).contacts.find(x => x.id === req.params.id);
    if (!old) return res.status(404).json({ error: 'Topilmadi' });
    const c = cleanCt(req.body, old);
    if (typeof c === 'string') return res.status(400).json({ error: c });
    await putCt(c); res.json(c);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
// Toʻlovlari bor kontragent oʻchirilmaydi (tarix yoʻqolmasin)
app.delete('/api/contacts/:id', auth, async (req, res) => {
  if (!CID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try {
    if ((await getCt()).pays.some(p => p.contact === req.params.id)) return res.status(400).json({ error: 'Bu kontragentda toʻlovlar bor — avval ularni oʻchiring' });
    res.json({ ok: await delCt(req.params.id) });
  } catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});
app.post('/api/pays', auth, async (req, res) => {
  const b = req.body || {}, amount = Math.round(Number(b.amount));
  if (!validDate(b.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  if (!(amount > 0) || amount > 1e13) return res.status(400).json({ error: 'Summa notoʻgʻri' });
  try {
    if (!(await getCt()).contacts.some(c => c.id === b.contact)) return res.status(400).json({ error: 'Kontragent notoʻgʻri' });
    const acc = ACC_IDS.includes(b.acc) ? b.acc : 'naqd';
    const p = { id: newId(b.date), date: b.date, contact: b.contact, amount, acc, note: String(b.note || '').trim().slice(0, 200), ts: Date.now() };
    await putPay(p); res.json(p);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/pays/:id', auth, async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try { res.json({ ok: await delPay(req.params.id) }); } catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Kassa (naqd pul) ---------- */
// Sozlama: {openDate, accounts: [{id: 'naqd', name, open}]} — open: openDate kuni ertalab kassadagi pul.
// Qoʻlda harakatlar (ferma:kassaops): {id, date, type: 'in'|'out', acc: 'naqd', amount, note} —
// kirim-chiqim hisobiga (foyda) kirmaydigan pullar: egasi pul qoʻshdi yoki oldi va h.k.
// Kassa qoldigʻi (common.js kassaLedger) = open + toʻlovlar (xaridordan +, yetkazuvchiga −) + «kassadan» belgili yozuvlar
//   + kunlik avtomatik ish haqi (naqddan) + qoʻlda harakatlar.
const KASSA_DEF = { openDate: '2026-12-12', accounts: [{ id: 'naqd', name: 'Naqd', open: 0 }] };
const KFILE = path.join(path.dirname(FILE), 'kassa.json');
const readKF = () => { try { return JSON.parse(fs.readFileSync(KFILE, 'utf8')); } catch { return {}; } };
const writeKF = d => { fs.mkdirSync(path.dirname(KFILE), { recursive: true }); fs.writeFileSync(KFILE, JSON.stringify(d)); };
async function getKassa() {
  if (R_URL && R_TOKEN) {
    const [c, o] = await pipeline([['GET', 'ferma:kassa'], ['HGETALL', 'ferma:kassaops']]);
    const ops = []; for (let i = 1; i < (o || []).length; i += 2) ops.push(JSON.parse(o[i]));
    return { cfg: c ? JSON.parse(c) : KASSA_DEF, ops };
  }
  const d = readKF();
  return { cfg: d.cfg || KASSA_DEF, ops: Object.values(d.ops || {}) };
}
app.get('/api/kassa', async (req, res) => {
  try { res.json(await getKassa()); } catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
app.put('/api/kassa/cfg', auth, async (req, res) => {
  const b = req.body || {};
  if (!validDate(b.openDate)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  const accounts = KASSA_DEF.accounts.map(a => {
    const x = (b.accounts || []).find(y => y && y.id === a.id) || {}, open = Math.round(Number(x.open || 0));
    return { ...a, open: Number.isFinite(open) && Math.abs(open) <= 1e13 ? open : NaN };
  });
  if (accounts.some(a => Number.isNaN(a.open))) return res.status(400).json({ error: 'Qoldiq notoʻgʻri' });
  const cfg = { openDate: b.openDate, accounts };
  try {
    if (R_URL && R_TOKEN) await redis(['SET', 'ferma:kassa', JSON.stringify(cfg)]);
    else { const d = readKF(); d.cfg = cfg; writeKF(d); }
    res.json(cfg);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.post('/api/kassa/ops', auth, async (req, res) => {
  const b = req.body || {}, amount = Math.round(Number(b.amount));
  if (!validDate(b.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  if (!['in', 'out'].includes(b.type)) return res.status(400).json({ error: 'Turi notoʻgʻri' });
  if (!(amount > 0) || amount > 1e13) return res.status(400).json({ error: 'Summa notoʻgʻri' });
  const o = { id: newId(b.date), date: b.date, type: b.type, acc: 'naqd', amount, note: String(b.note || '').trim().slice(0, 200), ts: Date.now() };
  try {
    if (R_URL && R_TOKEN) await redis(['HSET', 'ferma:kassaops', o.id, JSON.stringify(o)]);
    else { const d = readKF(); (d.ops = d.ops || {})[o.id] = o; writeKF(d); }
    res.json(o);
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/kassa/ops/:id', auth, async (req, res) => {
  if (!ID_RE.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try {
    let ok;
    if (R_URL && R_TOKEN) ok = (await redis(['HDEL', 'ferma:kassaops', req.params.id])) > 0;
    else { const d = readKF(); ok = !!(d.ops && d.ops[req.params.id]); if (ok) { delete d.ops[req.params.id]; writeKF(d); } }
    res.json({ ok });
  } catch (e) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Dashboardga kirishlar: sana, qurilma, shahar ---------- */
const VFILE = path.join(path.dirname(FILE), 'visits.json');
const VMAX = 1000;
// Havola oldindan koʻrinishi (Telegram, WhatsApp) va botlar kirish hisoblanmaydi
const BOT_RE = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram(bot)?\b|slurp|curl|wget|python|node-fetch|headless/i;
function parseUA(ua) {
  const t = ua || '';
  let dev = 'Kompyuter', os = '';
  if (/iPhone/.test(t)) { dev = 'Telefon'; os = 'iPhone'; }
  else if (/iPad/.test(t) || (/Macintosh/.test(t) && /Mobile/.test(t))) { dev = 'Planshet'; os = 'iPad'; }
  else if (/Android/.test(t)) { dev = /Mobile/.test(t) ? 'Telefon' : 'Planshet'; os = 'Android'; const m = t.match(/;\s*([^;)]+?)\s+Build\//); if (m && !/^(K|wv)$/.test(m[1])) os += ' · ' + m[1].trim().slice(0, 30); }
  else if (/Windows/.test(t)) os = 'Windows';
  else if (/Mac OS X|Macintosh/.test(t)) os = 'Mac';
  else if (/Linux/.test(t)) os = 'Linux';
  const br = /YaBrowser/.test(t) ? 'Yandex' : /EdgA?\//.test(t) ? 'Edge' : /OPR\/|Opera/.test(t) ? 'Opera' : /SamsungBrowser/.test(t) ? 'Samsung' :
    /Firefox|FxiOS/.test(t) ? 'Firefox' : /CriOS|Chrome\//.test(t) ? 'Chrome' : /Safari\//.test(t) ? 'Safari' : '';
  return { dev, os, br };
}
const hdr = (req, n) => { const v = req.headers[n]; try { return v ? decodeURIComponent(String(v)) : ''; } catch { return String(v || ''); } };
app.post('/api/visit', async (req, res) => {
  const ua = String(req.headers['user-agent'] || '');
  if (BOT_RE.test(ua)) return res.json({ ok: true });
  const v = {
    ts: Date.now(), ...parseUA(ua),
    city: hdr(req, 'x-vercel-ip-city').slice(0, 60),
    region: hdr(req, 'x-vercel-ip-country-region').slice(0, 10),
    country: hdr(req, 'x-vercel-ip-country').slice(0, 4),
    admin: okToken(getCookie(req, 'fa')) || undefined
  };
  try {
    if (R_URL && R_TOKEN) await pipeline([['LPUSH', 'ferma:visits', JSON.stringify(v)], ['LTRIM', 'ferma:visits', 0, VMAX - 1]]);
    else {
      let a = []; try { a = JSON.parse(fs.readFileSync(VFILE, 'utf8')); } catch {}
      a.unshift(v); fs.mkdirSync(path.dirname(VFILE), { recursive: true }); fs.writeFileSync(VFILE, JSON.stringify(a.slice(0, VMAX)));
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.get('/api/visits', auth, async (req, res) => {
  try {
    let a;
    if (R_URL && R_TOKEN) a = ((await redis(['LRANGE', 'ferma:visits', 0, VMAX - 1])) || []).map(x => JSON.parse(x));
    else { try { a = JSON.parse(fs.readFileSync(VFILE, 'utf8')); } catch { a = []; } }
    res.json(a);
  } catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});

/* ---------- Otxona xarajatlari (tovuq fermadan alohida) ---------- */
// Yozuv: {id, date, cat, name, amount}. Baza boʻsh boʻlsa, daftardan koʻchirilgan yozuvlar (seed/otxona.json) bir marta yuklanadi.
const OT_CATS = ['ish', 'yem', 'dori', 'yoqilgi', 'yol', 'taqa', 'anjom', 'qurilish', 'ovqat', 'boshqa'];
const OT_SEED = require('./seed/otxona.json');
const OFILE = path.join(path.dirname(FILE), 'otxona.json');
const OT_ID = /^[a-z0-9]{1,20}$/;
async function getOt() {
  if (R_URL && R_TOKEN) {
    const [h, seeded] = await pipeline([['HGETALL', 'ferma:ot'], ['GET', 'ferma:ot:seeded']]);
    if (!seeded && (await redis(['SET', 'ferma:ot:seeded', '1', 'NX'])) === 'OK') {
      await redis(['HSET', 'ferma:ot', ...OT_SEED.flatMap(e => [e.id, JSON.stringify(e)])]);
      return OT_SEED.slice();
    }
    const out = [];
    for (let i = 1; i < (h || []).length; i += 2) out.push(JSON.parse(h[i]));
    return out;
  }
  try { return Object.values(JSON.parse(fs.readFileSync(OFILE, 'utf8'))); }
  catch { writeOF(Object.fromEntries(OT_SEED.map(e => [e.id, e]))); return OT_SEED.slice(); }
}
function writeOF(d) { fs.mkdirSync(path.dirname(OFILE), { recursive: true }); fs.writeFileSync(OFILE, JSON.stringify(d)); }
async function putOt(e) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:ot', e.id, JSON.stringify(e)]);
  const d = Object.fromEntries((await getOt()).map(x => [x.id, x])); d[e.id] = e; writeOF(d);
}
async function delOt(id) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:ot', id])) > 0;
  const d = Object.fromEntries((await getOt()).map(x => [x.id, x]));
  if (!d[id]) return false;
  delete d[id]; writeOF(d); return true;
}
function cleanOt(b) {
  b = b || {};
  if (!validDate(b.date)) return 'Sana notoʻgʻri';
  if (!OT_CATS.includes(b.cat)) return 'Toifa notoʻgʻri';
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) return 'Nima uchun ekanini yozing';
  const amount = Math.round(Number(b.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) return 'Summa notoʻgʻri';
  return { date: b.date, cat: b.cat, name, amount };
}
app.get('/api/ot', async (req, res) => {
  try { res.json((await getOt()).sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0))); }
  catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
app.post('/api/ot', auth, async (req, res) => {
  const e = cleanOt(req.body);
  if (typeof e === 'string') return res.status(400).json({ error: e });
  e.id = crypto.randomBytes(6).toString('hex'); e.ts = Date.now();
  try { await putOt(e); res.json(e); } catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.put('/api/ot/:id', auth, async (req, res) => {
  if (!OT_ID.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  const e = cleanOt(req.body);
  if (typeof e === 'string') return res.status(400).json({ error: e });
  e.id = req.params.id; e.ts = Date.now();
  try { await putOt(e); res.json(e); } catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/ot/:id', auth, async (req, res) => {
  if (!OT_ID.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try { res.json({ ok: await delOt(req.params.id) }); } catch (err) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- 1-sex joʻja partiyasi xarajatlari (fermaning kirim-chiqimidan alohida) ---------- */
// Yozuv: {id, date, cat, name, qty?, amount}. Baza boʻsh boʻlsa, boshlangʻich yozuvlar bir marta yuklanadi.
const JOJA_CATS = ['joja', 'vaksina', 'yoqilgi', 'yem', 'ish', 'elektr', 'boshqa'];
const JOJA_SEED = [
  { id: 'seedjoja1', date: '2026-12-04', cat: 'joja', name: '58 000 ta joʻja × 10 800 soʻm', qty: 58000, amount: 626400000, ts: 1 },
  { id: 'seedjoja2', date: '2026-12-03', cat: 'yoqilgi', name: 'Saralka 200 litr × 14 500 soʻm (joʻjaxonaga)', qty: null, amount: 2900000, ts: 2 },
  { id: 'seedjoja3', date: '2026-12-03', cat: 'vaksina', name: 'Joʻja vaksinasi', qty: null, amount: 9400000, ts: 3 },
  { id: 'seedjoja4', date: '2026-12-03', cat: 'yoqilgi', name: 'Propan (joʻjaxonani isitish)', qty: null, amount: 2800000, ts: 4 }
];
const JFILE = path.join(path.dirname(FILE), 'joja.json');
const writeJF = d => { fs.mkdirSync(path.dirname(JFILE), { recursive: true }); fs.writeFileSync(JFILE, JSON.stringify(d)); };
async function getJojaAll() {
  if (R_URL && R_TOKEN) {
    const [h, seeded] = await pipeline([['HGETALL', 'ferma:joja'], ['GET', 'ferma:joja:seeded']]);
    if (!seeded && (await redis(['SET', 'ferma:joja:seeded', '1', 'NX'])) === 'OK') {
      await redis(['HSET', 'ferma:joja', ...JOJA_SEED.flatMap(e => [e.id, JSON.stringify(e)])]);
      return JOJA_SEED.slice();
    }
    const out = [];
    for (let i = 1; i < (h || []).length; i += 2) out.push(JSON.parse(h[i]));
    return out;
  }
  try { return Object.values(JSON.parse(fs.readFileSync(JFILE, 'utf8'))); }
  catch { writeJF(Object.fromEntries(JOJA_SEED.map(e => [e.id, e]))); return JOJA_SEED.slice(); }
}
// 2026-12-15: joʻjaxona daftaridan (foydalanuvchi bergan rasm) — joʻja ikki kunda keldi: 4-dek 30 000, 5-dek 29 200 (jami 59 200).
// Pul 58 000 tasiga toʻlangan (× 10 800 = 626 400 000), 1 200 tasi bonus. Kunlik padej 5–14-dek; 10-dekabr qatori tagidagi
// qoʻshimcha 59 ta foydalanuvchi aytgani boʻyicha 10-dekabrga qoʻshildi (100 + 59). Oxirgi qoldiq 58 466 — daftar bilan mos.
// Faqat BIR MARTA (ferma:joja:dec26); padej faqat oʻsha kunga yozuv boʻlmasa qoʻyiladi.
const JOJA_ARR = [
  { id: 'seedjoja1', date: '2026-12-04', cat: 'joja', name: '30 000 ta joʻja × 10 800 soʻm (1-partiya)', qty: 30000, amount: 324000000, ts: 1 },
  { id: 'seedjoja5', date: '2026-12-05', cat: 'joja', name: '29 200 ta joʻja (2-partiya: 28 000 × 10 800 soʻm + 1 200 bonus)', qty: 29200, amount: 302400000, ts: 5 }
];
const JOJA_DEAD = { '2026-12-05': 16, '2026-12-06': 80, '2026-12-07': 91, '2026-12-08': 195, '2026-12-09': 74, '2026-12-10': 159,
  '2026-12-11': 42, '2026-12-12': 41, '2026-12-13': 20, '2026-12-14': 16 };
let jojaDecDone = false, jojaSeedP = null;
// Sahifa ikkala soʻrovni birga yuboradi — ikkalasi ham bitta yozish tugashini kutadi
const jojaSeedOnce = () => (jojaSeedP = jojaSeedP || seedJojaDec());
async function seedJojaDec() {
  if (jojaDecDone) return;
  if (R_URL && R_TOKEN) {
    if ((await redis(['SET', 'ferma:joja:dec26', '1', 'NX'])) !== 'OK') { jojaDecDone = true; return; }
  } else {
    const f = path.join(path.dirname(FILE), 'joja-dec26.flag');
    if (fs.existsSync(f)) { jojaDecDone = true; return; }
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '1');
  }
  jojaDecDone = true;
  try {
    await getJojaAll();
    for (const e of JOJA_ARR) await putJoja(e);
    const have = new Set((await getJDead()).map(d => d.date));
    for (const [date, dead] of Object.entries(JOJA_DEAD)) if (!have.has(date)) await putJDead({ date, dead, ts: Date.now() });
  } catch (e) { console.error('seedJojaDec', e.message); }
}
async function putJoja(e) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:joja', e.id, JSON.stringify(e)]);
  const d = Object.fromEntries((await getJojaAll()).map(x => [x.id, x])); d[e.id] = e; writeJF(d);
}
async function delJoja(id) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:joja', id])) > 0;
  const d = Object.fromEntries((await getJojaAll()).map(x => [x.id, x]));
  if (!d[id]) return false;
  delete d[id]; writeJF(d); return true;
}
function cleanJoja(b) {
  b = b || {};
  if (!validDate(b.date)) return 'Sana notoʻgʻri';
  if (!JOJA_CATS.includes(b.cat)) return 'Toifa notoʻgʻri';
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) return 'Nima uchun ekanini yozing';
  const amount = Math.round(Number(b.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) return 'Summa notoʻgʻri';
  let qty = null;
  if (b.qty != null && b.qty !== '') {
    qty = Number(b.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1e8) return 'Miqdor notoʻgʻri';
  }
  return { date: b.date, cat: b.cat, name, qty, amount };
}
// 2026-12-17 foydalanuvchi: omborda joʻjaga chiqarilgan yem joʻja xarajatiga tushadi. Alohida saqlanmaydi — har soʻrovda
// ombor chiqimidan hosil qilinadi (kg × ombordagi narx, tovuq yemi kabi), shuning uchun chiqim oʻzgarsa xarajat ham oʻzgaradi.
// Fermaning kirim-chiqimiga qoʻshilmaydi (joʻja hisobi alohida).
// Makka va vitaminlar joʻja uchun alohida xarid qilinib, joʻja xarajatiga oldin kiritilgan — ular ikki marta
// hisoblanmasin (foydalanuvchi, 2026-12-17): bunday mahsulotlar x:1 bilan belgilanadi va summaga qoʻshilmaydi.
const JOJA_YEM_SKIP = new Set(['makka', ...VIT]);
async function jojaYemRows() {
  const st = await getStock();
  return st.outs.filter(o => o.grp === 'joja').map(o => {
    const items = Object.entries(o.items).map(([id, kg]) => {
      const it = st.cfg.items.find(i => i.id === id) || { name: id, price: 0 };
      const sum = (o.cost || {})[id] != null ? o.cost[id] : kg * (it.price || 0);
      return { id, name: it.name, kg, price: kg ? Math.round(sum / kg) : 0, sum, ...(JOJA_YEM_SKIP.has(id) ? { x: 1 } : {}) };
    });
    const qty = Math.round(items.reduce((a, i) => a + i.kg, 0) * 100) / 100;
    return { id: 'ombor' + o.date.replace(/-/g, ''), date: o.date, cat: 'yem', name: 'Ombordan chiqarilgan yem', qty,
      amount: Math.round(items.reduce((a, i) => a + (i.x ? 0 : i.sum), 0)), auto: 'ombor', items, ts: o.ts || 0 };
  });
}
app.get('/api/joja', async (req, res) => {
  try {
    await jojaSeedOnce();
    const [L, Y] = await Promise.all([getJojaAll(), jojaYemRows().catch(e => { console.error('jojaYem', e.message); return []; })]);
    res.json([...L, ...Y].sort((a, b) => b.date.localeCompare(a.date) || (b.ts || 0) - (a.ts || 0)));
  }
  catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
app.post('/api/joja', auth, async (req, res) => {
  const e = cleanJoja(req.body);
  if (typeof e === 'string') return res.status(400).json({ error: e });
  e.id = crypto.randomBytes(6).toString('hex'); e.ts = Date.now();
  try { await putJoja(e); res.json(e); } catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.put('/api/joja/:id', auth, async (req, res) => {
  if (!OT_ID.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  const e = cleanJoja(req.body);
  if (typeof e === 'string') return res.status(400).json({ error: e });
  e.id = req.params.id; e.ts = Date.now();
  try { await putJoja(e); res.json(e); } catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/joja/:id', auth, async (req, res) => {
  if (!OT_ID.test(req.params.id)) return res.status(400).json({ error: 'ID notoʻgʻri' });
  try { res.json({ ok: await delJoja(req.params.id) }); } catch (err) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

// Joʻja oʻlimi: har kuni bitta yozuv {date, dead} (bosh). Redis: ferma:jojadead hash (sana → yozuv); fayl: joja-dead.json
const JDFILE = path.join(path.dirname(FILE), 'joja-dead.json');
async function getJDead() {
  if (R_URL && R_TOKEN) {
    const h = await redis(['HGETALL', 'ferma:jojadead']), out = [];
    for (let i = 1; i < (h || []).length; i += 2) out.push(JSON.parse(h[i]));
    return out;
  }
  try { return Object.values(JSON.parse(fs.readFileSync(JDFILE, 'utf8'))); } catch { return []; }
}
async function putJDead(r) {
  if (R_URL && R_TOKEN) return redis(['HSET', 'ferma:jojadead', r.date, JSON.stringify(r)]);
  const d = Object.fromEntries((await getJDead()).map(x => [x.date, x])); d[r.date] = r;
  fs.mkdirSync(path.dirname(JDFILE), { recursive: true }); fs.writeFileSync(JDFILE, JSON.stringify(d));
}
async function delJDead(date) {
  if (R_URL && R_TOKEN) return (await redis(['HDEL', 'ferma:jojadead', date])) > 0;
  const d = Object.fromEntries((await getJDead()).map(x => [x.date, x]));
  if (!d[date]) return false;
  delete d[date]; fs.writeFileSync(JDFILE, JSON.stringify(d)); return true;
}
app.get('/api/joja/dead', async (req, res) => {
  try { await jojaSeedOnce(); res.json((await getJDead()).sort((a, b) => b.date.localeCompare(a.date))); }
  catch (e) { res.status(500).json({ error: 'Bazaga ulanib boʻlmadi' }); }
});
// Shu kunga yozuv boʻlsa — almashtiriladi (kuniga bitta son)
app.put('/api/joja/dead/:date', auth, async (req, res) => {
  const date = req.params.date, dead = Number((req.body || {}).dead);
  if (!validDate(date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  if (!Number.isInteger(dead) || dead < 0 || dead > 1e6) return res.status(400).json({ error: 'Oʻlganlar soni notoʻgʻri' });
  const r = { date, dead, ts: Date.now() };
  try { await putJDead(r); res.json(r); } catch (err) { res.status(500).json({ error: 'Saqlab boʻlmadi' }); }
});
app.delete('/api/joja/dead/:date', auth, async (req, res) => {
  if (!validDate(req.params.date)) return res.status(400).json({ error: 'Sana notoʻgʻri' });
  try { res.json({ ok: await delJDead(req.params.date) }); } catch (err) { res.status(500).json({ error: 'Oʻchirib boʻlmadi' }); }
});

/* ---------- Sahifalar ---------- */
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/yigim', (req, res) => res.sendFile(path.join(__dirname, 'public', 'yigim.html')));
app.get('/otxona', (req, res) => res.sendFile(path.join(__dirname, 'public', 'otxona.html')));
app.get('/otxona/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'otxona-admin.html')));
app.get('/joja', (req, res) => res.sendFile(path.join(__dirname, 'public', 'joja.html')));
app.get('/joja/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'joja-admin.html')));
app.get('/ombor', (req, res) => res.sendFile(path.join(__dirname, 'public', 'ombor.html')));
app.get('/ombor/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'ombor-admin.html')));
app.get('/yem', (req, res) => res.sendFile(path.join(__dirname, 'public', 'yem.html')));
app.get('/hamkorlar', (req, res) => res.sendFile(path.join(__dirname, 'public', 'hamkorlar.html')));
// Eski havolalar (alohida sahifalar olib tashlandi) — roʻyxat sahifasida oyna ochiladi
app.get('/hamkorlar/:id', (req, res) => res.redirect('/hamkorlar?id=' + encodeURIComponent(req.params.id)));
app.get('/ombor/:id', (req, res) => res.redirect('/ombor?i=' + encodeURIComponent(req.params.id)));
app.get('/kassa', (req, res) => res.sendFile(path.join(__dirname, 'public', 'kassa.html')));
app.use(express.static(path.join(__dirname, 'public')));

module.exports = app;
if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log('Ferma dashboard: http://localhost:' + port))
    .on('error', e => {
      if (e.code !== 'EADDRINUSE') throw e;
      console.error(`${port}-port band: server allaqachon boshqa oynada ishlayapti.\n` +
        `Oʻsha oynani yoping (Ctrl+C) yoki boshqa portda ishga tushiring: $env:PORT=3001; npm start`);
      process.exit(1);
    });
}
