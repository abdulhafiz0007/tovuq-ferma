/* Dashboard va admin panel uchun umumiy maʼlumot va yordamchilar */
const CATS = {
  in: [
    ['tuxum', 'Tuxum sotuvi', 'klitka'],
    ['siniq', 'Siniq tuxum sotuvi', 'klitka', 0, 20000],
    ['tovuq', 'Tovuq sotuvi', 'bosh'],
    ['gong', 'Goʻng sotuvi', 'qop'],
    ['boshqa_k', 'Boshqa kirim', '']
  ],
  out: [
    ['yem', 'Yem', 'kg'],
    ['ish', 'Ish haqi', ''],
    ['elektr', 'Elektr', '', 1],
    ['klitka', 'Klitka (lotok) xaridi', 'dona'],
    ['vet', 'Dori / veterinar', ''],
    ['jojo', 'Joʻja / tovuq xaridi', 'bosh'],
    ['transport', 'Transport / yoqilgʻi', ''],
    ['tamir', 'Taʼmir / jihoz', ''],
    ['soliq', 'Soliq / toʻlovlar', ''],
    ['boshqa_c', 'Boshqa chiqim', '']
  ]
};
const CAT = {};
// 4-ustun = 1: oylik chiqim (bir marta toʻlanadi, dashboardda oy kunlariga taqsimlanadi)
// 5-ustun: odatiy narx (admin formada avtomatik qoʻyiladi)
for (const t in CATS) for (const [k, n, u, m, p] of CATS[t]) CAT[k] = { name: n, unit: u, type: t, monthly: !!m, price: p || 0 };
const MONTHLY = new Set(Object.keys(CAT).filter(k => CAT[k].monthly));
const catName = k => (CAT[k] || {}).name || k;

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ');
const fq = n => (Math.round(n * 100) / 100).toLocaleString('ru-RU').replace(/ /g, ' ');
const money = n => (n < 0 ? '−' : '') + fmt(Math.abs(n)) + ' soʻm';
const short = n => {
  const a = Math.abs(n), s = n < 0 ? '−' : '';
  if (a >= 1e9) return s + (a / 1e9).toFixed(1).replace(/\.0$/, '') + ' mlrd';
  if (a >= 1e6) return s + (a / 1e6).toFixed(1).replace(/\.0$/, '') + ' mln';
  if (a >= 1e3) return s + Math.round(a / 1e3) + ' ming';
  return s + fmt(a);
};
const MO = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
const MOS = ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avg', 'sen', 'okt', 'noy', 'dek'];
const WD = ['yakshanba', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba'];
// Xaridor qaysi kunlari tuxum oladi (dushanbadan boshlab): «dushanba, seshanba, juma»
const wdStr = c => [1, 2, 3, 4, 5, 6, 0].filter(d => (c.wd || []).includes(d)).map(d => WD[d]).join(', ');
const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); };
const dayLabel = s => { const d = parseISO(s); return d.getDate() + '-' + MO[d.getMonth()]; };
const hm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const sumBy = (list, type) => list.reduce((a, e) => a + (e.type === type ? e.amount : 0), 0);

/* ---------- Oylik chiqimlarni kunlarga taqsimlash ---------- */
const ym = s => s.slice(0, 7);
const prevYm = m => { let [y, mo] = m.split('-').map(Number); if (--mo < 1) { mo = 12; y--; } return y + '-' + pad(mo); };
const daysIn = m => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo, 0).getDate(); };
const monthName = m => MO[+m.slice(5) - 1];
const periodOf = e => e.period || ym(e.date);
const periodLabel = e => MONTHLY.has(e.cat) ? ' · ' + monthName(periodOf(e)) + ' uchun' : '';
const isFixed = e => e.type === 'out' && MONTHLY.has(e.cat);

// Har oy uchun oylik chiqimlar: {total, cats, est}. Faqat shu oy uchun kiritilgan summa olinadi —
// hali kiritilmagan oyga (masalan, elektr oy oxirida kiritiladi) taxminiy summa qoʻyilmaydi.
function fixedCosts(list, todayIso) {
  const act = {};
  for (const e of list) if (isFixed(e)) {
    const p = periodOf(e);
    (act[p] = act[p] || {})[e.cat] = (act[p][e.cat] || 0) + e.amount;
  }
  const cache = {};
  return m => {
    if (cache[m]) return cache[m];
    const out = { total: 0, cats: {}, est: [] };
    for (const c of MONTHLY) {
      const v = (act[m] || {})[c] || 0;
      if (v) { out.cats[c] = v; out.total += v; }
    }
    return (cache[m] = out);
  };
}
// Bir kun: kirim, chiqim (oʻzgaruvchan + oylik chiqimning kunlik ulushi), shundan doimiy.
// Oylik chiqim ulushi faqat kirimi kiritilgan kunga qoʻshiladi (kun hali kiritilmagan boʻlsa — chiqim ham yoʻq).
function dayStats(list, d, fx) {
  const L = list.filter(e => e.date === d);
  const fix = L.some(e => e.type === 'in') ? fx(ym(d)).total / daysIn(ym(d)) : 0;
  const vo = L.reduce((a, e) => a + (e.type === 'out' && !isFixed(e) ? e.amount : 0), 0);
  return { date: d, in: sumBy(L, 'in'), out: vo + fix, fix };
}
// Oyning 1..n kunlari: oylik chiqimlardan (kirimi kiritilgan kunlar soni)/oy kuni ulushi olinadi.
// full = true (tugagan oy hisoboti) boʻlsa — oylik chiqim toʻliq.
function periodStats(list, m, n, fx, full) {
  const L = list.filter(e => ym(e.date) === m && +e.date.slice(8) <= n);
  const days = full ? n : new Set(L.filter(e => e.type === 'in').map(e => e.date)).size;
  const f = fx(m), share = days / daysIn(m), outCats = {}, inCats = {};
  for (const e of L) {
    if (e.type === 'in') inCats[e.cat] = (inCats[e.cat] || 0) + e.amount;
    else if (!isFixed(e)) outCats[e.cat] = (outCats[e.cat] || 0) + e.amount;
  }
  for (const c in f.cats) outCats[c] = (outCats[c] || 0) + f.cats[c] * share;
  const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
  return { L, in: sum(inCats), out: sum(outCats), fix: f.total * share, fixMonth: f, outCats, inCats, est: f.est };
}

function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- Tez ochilish: oxirgi javob qurilmada saqlanadi ----------
   Koʻrish sahifalari (dashboard, ombor, joʻja) onFresh(qaytaChizish) chaqiradi: shunda sahifa oxirgi saqlangan
   maʼlumot bilan darhol chiqadi, serverdan yangisi kelgach (oʻzgargan boʻlsa) qayta chiziladi.
   onFresh chaqirmagan sahifalar (admin, ishchilar) har doim serverdan oladi. */
let SWR = null;
const onFresh = f => { let t; SWR = () => { clearTimeout(t); t = setTimeout(f, 30); }; };
const swrGet = k => { try { return localStorage.getItem('swr:' + k); } catch (e) { return null; } };
const swrSet = (k, v) => { try { localStorage.setItem('swr:' + k, v); } catch (e) {} };
const swrAt = {};
async function getJSON(url) {
  const net = () => fetch(url, { cache: 'no-store' }).then(async r => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'server javob bermadi (' + r.status + '). Serverni qayta ishga tushiring.');
    const t = await r.text(), changed = swrGet(url) !== t;
    swrSet(url, t); swrAt[url] = Date.now();
    return { t, changed };
  });
  if (!SWR) return JSON.parse((await net()).t);
  const c = swrGet(url);
  if (c == null) return JSON.parse((await net()).t);
  // Yaqinda (5 soniya ichida) yangilangan boʻlsa — qayta soʻralmaydi
  if (!(Date.now() - (swrAt[url] || 0) < 5000)) net().then(x => { if (x.changed) SWR(); }).catch(() => {});
  return JSON.parse(c);
}
async function getEntries(from, to) {
  if (SWR) return getJSON(`/api/entries?from=${from}&to=${to}`);
  const r = await fetch(`/api/entries?from=${from}&to=${to}`, { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'server javob bermadi (' + r.status + '). Serverni qayta ishga tushiring.');
  return r.json();
}

/* ---------- Tuxum berish foizi ---------- */
const SEXES = 4;
async function getLay(from, to) {
  if (SWR) return getJSON(`/api/lay?from=${from}&to=${to}`);
  const r = await fetch(`/api/lay?from=${from}&to=${to}`, { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'server javob bermadi (' + r.status + '). Serverni qayta ishga tushiring.');
  return r.json();
}
// Bir kunlik yozuv: faqat tuxumi kiritilgan sexlar hisobga olinadi
function layDay(r) {
  let eggs = 0, hens = 0;
  r.eggs.forEach((v, i) => { if (v != null && r.hens[i]) { eggs += v; hens += r.hens[i]; } });
  return { date: r.date, eggs, hens, pct: hens ? eggs / hens * 100 : null };
}
const pctStr = p => p == null ? '—' : p.toFixed(1).replace('.', ',') + '%';

/* Kunlik kirim/chiqim juft ustunli grafigi (SVG, tooltip bilan) */
function dailyChart(box, days) {
  const W = Math.max(280, box.clientWidth), H = W > 640 ? 330 : 240, L = 52, R = 8, T = 10, B = 26;
  const max = Math.max(1, ...days.map(d => Math.max(d.in, d.out)));
  const step = niceStep(max / 4), top = Math.ceil(max / step) * step;
  const y = v => T + (H - T - B) * (1 - v / top);
  const cw = (W - L - R) / days.length, bw = Math.max(2, Math.min(14, (cw - 6) / 2));
  const bar = (x, v, cls) => {
    if (v <= 0) return '';
    const yy = y(v), h = y(0) - yy, r = Math.min(4, h, bw / 2);
    return `<path fill="var(${cls})" d="M${x},${y(0)}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + bw - r}Q${x + bw},${yy} ${x + bw},${yy + r}V${y(0)}Z"/>`;
  };
  let s = '';
  for (let v = 0; v <= top + 1e-9; v += step)
    s += `<line class="grid-l" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  const every = Math.ceil(days.length / Math.floor((W - L) / 46));
  days.forEach((d, i) => {
    const x0 = L + i * cw, cx = x0 + cw / 2;
    s += `<rect class="hit" data-i="${i}" x="${x0}" y="${T}" width="${cw}" height="${H - T - B}" rx="4"/>`;
    s += bar(cx - bw - 1, d.in, '--cin') + bar(cx + 1, d.out, '--cout');
    if ((days.length - 1 - i) % every === 0) {
      const dt = parseISO(d.date);
      s += `<text class="ax" x="${cx}" y="${H - 8}" text-anchor="middle">${dt.getDate()} ${MOS[dt.getMonth()]}</text>`;
    }
  });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Kunlik kirim va chiqim grafigi">${s}</svg><div class="tip" hidden></div>`;
  const tip = box.querySelector('.tip'), svg = box.querySelector('svg');
  let on = null;
  const show = el => {
    if (on) on.classList.remove('on');
    on = el; el.classList.add('on');
    const d = days[+el.dataset.i], net = d.in - d.out;
    tip.innerHTML = `<b>${dayLabel(d.date)}</b><div><span><i class="dot d-in"></i>Kirim</span>${fmt(d.in)}</div><div><span><i class="dot d-out"></i>Chiqim</span>${fmt(d.out)}</div>${d.fix ? `<div><span>shundan doimiy</span>${fmt(d.fix)}</div>` : ''}<div><span>Sof</span><strong class="${net < 0 ? 'neg' : 'pos'}">${money(net)}</strong></div>`;
    tip.hidden = false;
    const k = svg.getBoundingClientRect().width / W, bx = (+el.getAttribute('x') + cw / 2) * k;
    const tw = tip.offsetWidth, half = tw / 2, bwid = box.clientWidth;
    tip.style.left = Math.min(bwid - half, Math.max(half, bx)) + 'px';
    tip.style.top = Math.max(tip.offsetHeight + 4, y(Math.max(d.in, d.out)) * k - 8) + 'px';
  };
  box.querySelectorAll('.hit').forEach(el => {
    el.addEventListener('mouseenter', () => show(el));
    el.addEventListener('click', () => show(el));
  });
  svg.addEventListener('mouseleave', () => { tip.hidden = true; if (on) on.classList.remove('on'); });
}
function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x || 1))), f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/* Toifalar boʻyicha taqsimot (gorizontal ustunlar) */
function catBars(by, type, est = []) {
  const rows = Object.entries(by).filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]), tot = rows.reduce((a, r) => a + r[1], 0);
  if (!rows.length) return '<div class="empty">Bu davrda yozuv yoʻq</div>';
  return rows.map(([k, v]) => `<div class="bar ${type}"><div class="t"><span>${esc(catName(k))}${MONTHLY.has(k) ? ` <small class="meta">${est.includes(k) ? 'taxminiy, ' : ''}taqsimlangan</small>` : ''}</span><span>${short(v)} · ${(v / tot * 100).toFixed(0)}%</span></div><div class="b"><i style="width:${v / rows[0][1] * 100}%"></i></div></div>`).join('');
}

/* ---------- Yem ombori ---------- */
async function getStock() {
  if (SWR) return getJSON('/api/stock');
  const r = await fetch('/api/stock', { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'server javob bermadi (' + r.status + '). Serverni qayta ishga tushiring.');
  return r.json();
}
const GRP = { tovuq: 'Tovuqlar', joja: 'Joʻja' };
// Avval retseptdagi (tovuq yoki joʻja) mahsulotlar, keyin qolganlari
const stockItems = cfg => { const r = i => i.kg > 0 || i.jkg > 0; return [...cfg.items.filter(r), ...cfg.items.filter(i => !r(i))]; };
// Kelgan partiya: oʻz narxi yozilgan boʻlsa oʻsha, boʻlmasa ombordagi joriy narx (taxminiy)
const inPrice = (r, cfg) => r.price != null ? r.price : (cfg.items.find(i => i.id === r.item) || {}).price || 0;
const inSum = (r, cfg) => r.kg * inPrice(r, cfg);
const outKg = o => Object.values(o.items).reduce((a, b) => a + b, 0);
// Chiqim summasi — server partiyalar boʻyicha hisoblagan (o.cost, birinchi kelgan — birinchi ishlatiladi); boʻlmasa ombordagi narx
const outItemSum = (o, k, cfg) => o.cost && o.cost[k] != null ? o.cost[k] : (o.items[k] || 0) * ((cfg.items.find(i => i.id === k) || {}).price || 0);
const outSum = (o, cfg) => Object.keys(o.items).reduce((a, k) => a + outItemSum(o, k, cfg), 0);
// Ombor qoldigʻi: oxirgi ombor sanogʻi (shu kuni kechqurun) + keyin kelgan − keyin chiqarilgan (ishchilar kiritgan kunlik chiqim).
// Sanoq boʻlmasa — boshlangʻich qoldiq (start kuni ertalab). Kuniga — oxirgi 7 kunda chiqim kiritilgan kunlar oʻrtachasi.
function stockNow(st, today) {
  const cfg = st.cfg, recs = st.recs || [], outs = st.outs || [], s0 = addDays(cfg.start, -1);
  const cs = (st.counts || []).filter(c => c.date >= s0 && c.date <= today).sort((a, b) => b.date.localeCompare(a.date));
  const w0 = addDays(today, -7), W = outs.filter(o => o.date > w0 && o.date <= today);
  const wDays = new Set(W.map(o => o.date)).size;
  // Har guruhning oʻrtacha kunlik yemi (oxirgi 7 kunda shu guruhga chiqim kiritilgan kunlar boʻyicha)
  const gAvg = {};
  for (const g of Object.keys(GRP)) {
    const G = W.filter(o => o.grp === g), n = new Set(G.map(o => o.date)).size;
    gAvg[g] = n ? G.reduce((a, o) => a + outKg(o), 0) / n : 0;
  }
  if (!gAvg.tovuq && cfg.daily && cfg.daily.length) gAvg.tovuq = cfg.daily[cfg.daily.length - 1].kg;
  const batch = { tovuq: cfg.items.reduce((a, i) => a + (i.kg || 0), 0), joja: cfg.items.reduce((a, i) => a + (i.jkg || 0), 0) };
  const rk = { tovuq: 'kg', joja: 'jkg' };
  const items = stockItems(cfg).map(i => {
    const c = cs.find(c => i.id in c.items), from = c ? c.date : s0;
    const open = c ? c.items[i.id] : (cfg.open || {})[i.id] || 0;
    const came = recs.reduce((a, r) => a + (r.item === i.id && r.date > from && r.date <= today ? r.kg : 0), 0);
    const usedBy = g => outs.reduce((a, o) => a + (o.grp === g && o.date > from && o.date <= today ? o.items[i.id] || 0 : 0), 0);
    const usedT = usedBy('tovuq'), usedJ = usedBy('joja'), used = usedT + usedJ;
    const perDay = wDays ? W.reduce((a, o) => a + (o.items[i.id] || 0), 0) / wDays : 0, left = open + came - used;
    // Chiqim hali kiritilmagan boʻlsa — retsept boʻyicha taxmin: guruhning kunlik yemi × mahsulotning retseptdagi ulushi
    let est = 0;
    if (!perDay) for (const g in rk) if (gAvg[g] && batch[g] && i[rk[g]] > 0) est += gAvg[g] * i[rk[g]] / batch[g];
    const rate = perDay || est;
    // Joʻja yemi hali chiqmagan — faqat joʻja retseptidagi mahsulot nechta qorishmaga yetishi
    const batches = !rate && i.jkg > 0 ? left / i.jkg : null;
    return { ...i, from, open, came, used, usedT, usedJ, left, perDay, est, days: rate ? left / rate : null, batches };
  });
  const from = cs.length ? cs[0].date : s0, have = new Set(outs.map(o => o.date)), miss = [];
  // Sanoqdan keyin (kechagacha) chiqim kiritilmagan kunlar
  for (let d = addDays(from, 1); d < today && miss.length < 400; d = addDays(d, 1)) if (!have.has(d)) miss.push(d);
  const pos = i => Math.max(0, i.left);
  return { items, from, counted: cs.length > 0, miss, wDays, perDay: items.reduce((a, i) => a + i.perDay, 0),
    kg: items.reduce((a, i) => a + pos(i), 0), sum: items.reduce((a, i) => a + pos(i) * i.price, 0) };
}
function stockState(i) {
  if (i.left < 0) return ['bad', 'Manfiy'];
  if (!i.perDay && !i.est) return i.batches != null ? ['', 'joʻja uchun'] : ['', 'hali kiritilmagan'];
  if (i.left <= 0) return ['bad', 'Tugagan'];
  if (i.days < 3) return ['warn', 'Kam qoldi'];
  return ['ok', 'Yetarli'];
}
// Necha kunga yetadi: haqiqiy chiqimdan, yoki retsept boʻyicha taxmin (~), yoki joʻja uchun — nechta qorishma
const daysLeft = i => i.days != null ? (i.est ? '~' : '') + Math.max(0, Math.floor(i.days)) + ' kun'
  : i.batches != null ? Math.max(0, Math.floor(i.batches)) + ' qorishma' : '—';
const perDayStr = i => i.perDay ? fq(i.perDay) : i.est ? '~' + fq(Math.round(i.est * 10) / 10) : '—';

/* ---------- Ombor sanogʻi: haqiqiy yem sarfi ---------- */
// Sanoq — shu kuni kechqurun omborda qolgan miqdor. Ikki sanoq orasidagi sarf:
// oldingi qoldiq + oraliqda kelgan (c1 dan keyin, c2 gacha shu kun ham) − keyingi qoldiq.
// Faqat ikkala sanoqda ham bor mahsulotlar hisoblanadi.
function feedUsed(cfg, recs, c1, c2) {
  const items = Object.keys(c2.items).filter(id => id in c1.items).map(id => {
    const it = cfg.items.find(i => i.id === id) || { name: id, price: 0 };
    const came = recs.reduce((a, r) => a + (r.item === id && r.date > c1.date && r.date <= c2.date ? r.kg : 0), 0);
    const used = c1.items[id] + came - c2.items[id];
    return { id, name: it.name, price: it.price, open: c1.items[id], came, close: c2.items[id], used, sum: used * it.price };
  });
  const missing = cfg.items.filter(i => i.kg > 0 && !items.some(x => x.id === i.id)).map(i => i.name);
  const days = Math.round((parseISO(c2.date) - parseISO(c1.date)) / 864e5);
  return { from: c1.date, to: c2.date, days, items, missing,
    kg: items.reduce((a, i) => a + i.used, 0), sum: items.reduce((a, i) => a + i.sum, 0) };
}
// Oraliqdagi (from dan keyin, to gacha) oʻrtacha tovuqlar soni — tuxum yigʻimi yozuvlaridan
function avgHens(lay, from, to) {
  const R = ((lay && lay.recs) || []).filter(r => r.date > from && r.date <= to).map(r => r.hens.reduce((a, v) => a + (v || 0), 0)).filter(Boolean);
  return R.length ? R.reduce((a, b) => a + b, 0) / R.length : 0;
}

/* ---------- Kontragentlar: yetkazuvchilar va xaridorlar, qarz hisobi ---------- */
const getContacts = () => getJSON('/api/contacts');
// Bitta kontragentning harakatlari va qarzi. Qarz = boshlangʻich (openDate ertalab) + openDate dan boshlab
// (yetkazuvchi: kelgan yem kg × partiya narxi | xaridor: unga sotilgan kirim yozuvlari) − toʻlovlar.
// Yetkazuvchida qarz — bizning qarzimiz, xaridorda — uning bizga qarzi.
function ledger(c, entries, recs, pays, cfg) {
  const rows = [];
  if (c.kind === 'supplier') {
    for (const r of recs || []) if (r.supplier === c.id && r.date >= c.openDate) {
      const it = (cfg.items.find(i => i.id === r.item) || {}).name || r.item;
      rows.push({ date: r.date, ts: r.ts, t: 'in', name: it + ' keldi', qty: r.kg, unit: 'kg', price: inPrice(r, cfg), est: r.price == null, amount: inSum(r, cfg), note: r.note });
    }
  } else {
    for (const e of entries || []) if (e.type === 'in' && e.contact === c.id && e.date >= c.openDate)
      rows.push({ date: e.date, ts: e.ts, t: 'in', name: catName(e.cat), qty: e.qty, unit: (CAT[e.cat] || {}).unit || '', price: e.qty ? e.amount / e.qty : null, amount: e.amount, note: e.note });
  }
  for (const p of pays || []) if (p.contact === c.id)
    rows.push({ date: p.date, ts: p.ts, t: 'pay', id: p.id, name: c.kind === 'supplier' ? 'Toʻlandi' : 'Pul oldik', amount: -p.amount, note: p.note });
  rows.sort((a, b) => a.date.localeCompare(b.date) || (a.ts || 0) - (b.ts || 0));
  let bal = c.open || 0;
  for (const r of rows) { bal += r.amount; r.bal = bal; }
  const got = rows.filter(r => r.t === 'in').reduce((a, r) => a + r.amount, 0), paid = -rows.filter(r => r.t === 'pay').reduce((a, r) => a + r.amount, 0);
  return { rows, debt: bal, got, paid, est: rows.some(r => r.est) };
}

/* ---------- Kassa (naqd pul) ---------- */
const getKassa = () => getJSON('/api/kassa');
const ACC = { naqd: 'Naqd' };
// Kassa harakatlari (openDate dan boshlab) va har bir hisob qoldigʻi.
// Manbalar: toʻlovlar (xaridordan — kirim, yetkazuvchiga — chiqim), «kassadan» belgili kirim-chiqim yozuvlari,
// kunlik avtomatik ish haqi (naqddan), qoʻlda harakatlar (kirim / chiqim / oʻtkazma).
function kassaLedger(K, entries, ct) {
  const od = K.cfg.openDate, rows = [], cn = id => ((ct && ct.contacts.find(c => c.id === id)) || {});
  for (const e of entries || []) {
    if (e.date < od) continue;
    const acc = e.cash || (e.auto === 'ish' ? 'naqd' : null);
    if (!acc) continue;
    rows.push({ date: e.date, ts: e.ts, acc, amount: e.type === 'in' ? e.amount : -e.amount, src: 'entry', name: catName(e.cat) + (e.auto === 'ish' ? ' (kunlik)' : ''), note: e.note });
  }
  for (const p of (ct && ct.pays) || []) {
    if (p.date < od) continue;
    const c = cn(p.contact), sup = c.kind === 'supplier';
    rows.push({ date: p.date, ts: p.ts, acc: p.acc || 'naqd', amount: sup ? -p.amount : p.amount, src: 'pay', name: (c.name || '?') + (sup ? 'ga toʻlandi' : 'dan olindi'), note: p.note });
  }
  for (const o of K.ops || []) {
    if (o.date < od) continue;
    if (o.type === 'move') {
      rows.push({ date: o.date, ts: o.ts, acc: o.acc, amount: -o.amount, src: 'op', id: o.id, name: ACC[o.to] + 'ga oʻtkazildi', note: o.note });
      rows.push({ date: o.date, ts: o.ts, acc: o.to, amount: o.amount, src: 'op', id: o.id, name: ACC[o.acc] + 'dan oʻtkazildi', note: o.note });
    } else rows.push({ date: o.date, ts: o.ts, acc: o.acc, amount: o.type === 'in' ? o.amount : -o.amount, src: 'op', id: o.id, name: o.type === 'in' ? 'Kassaga kirim' : 'Kassadan chiqim', note: o.note });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || (a.ts || 0) - (b.ts || 0));
  const bal = {}; for (const a of K.cfg.accounts) bal[a.id] = a.open || 0;
  for (const r of rows) { bal[r.acc] = (bal[r.acc] || 0) + r.amount; r.bal = bal[r.acc]; }
  return { rows, bal, total: Object.values(bal).reduce((a, b) => a + b, 0) };
}

/* ---------- Roʻyxat oynasi (dialog.lst): sahifada <dialog class="lst" id="lst"> boʻlsa ishlaydi ---------- */
// Qator: b — sarlavha, s — izoh (kulrang), a — oʻng tomondagi qiymat, as — uning ostidagi kichik yozuv
const lrow = (b, s, a, as, href, cls = '') => `<${href ? `a href="${href}"` : 'div'} class="md-r ${cls}"><b>${b}</b>${s ? `<span>${s}</span>` : ''}<div class="a">${a}${as ? `<small>${as}</small>` : ''}</div></${href ? 'a' : 'div'}>`;
const lsec = (t, r = '') => `<div class="md-s"><span>${t}</span><b>${r}</b></div>`;
function lstOpen(sub, tot, tl, body, foot) {
  const d = $('lst');
  if (!d.dataset.ok) {
    d.innerHTML = '<div class="md"><div class="md-h"><div><small id="lstS"></small><div class="tot" id="lstT"></div><div class="tl" id="lstL"></div></div><button class="md-x" id="lstX" aria-label="Yopish">×</button></div><div class="md-b" id="lstB" tabindex="-1"></div><div class="md-f" id="lstF"></div></div>';
    $('lstX').onclick = () => d.close();
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
    d.dataset.ok = 1;
  }
  $('lstS').innerHTML = sub; $('lstT').innerHTML = tot; $('lstL').innerHTML = tl || ''; $('lstB').innerHTML = body;
  $('lstF').innerHTML = foot || ''; $('lstF').hidden = !foot;
  if (!d.open) d.showModal();
  $('lstB').scrollTop = 0; $('lstB').focus();
}
