// Daftardagi "omborga kelgan yem" yozuvlarini bazaga yuklaydi.
// Ishlatish: ADMIN_USER=admin ADMIN_PASS=... node scripts/import-stock.js https://tovuq-ferma.vercel.app
// Qayta ishga tushirilsa, bazada bor yozuvlar (sana + mahsulot + kg bir xil) ikkinchi marta qoʻshilmaydi.
// Ustunlar: sana, kg, mahsulot, izoh (ixtiyoriy). Klitka yem emas — kiritilmagan.
const ROWS = `
2026-11-02 6220 bugdoy
2026-11-04 7000 soya
2026-11-04 7000 semichka
2026-11-05 1000 soya
2026-11-06 12100 bugdoy
2026-11-07 1000 soya
2026-11-07 1000 semichka
2026-11-07 1000 tuz
2026-11-08 1000 soya
2026-11-08 1000 semichka
2026-11-10 1000 yog
2026-11-10 7020 bugdoy
2026-11-11 1000 soya
2026-11-11 1500 semichka
2026-11-12 12970 bugdoy
2026-11-13 12730 bugdoy
2026-11-15 16140 izviz
2026-11-17 12710 bugdoy
2026-11-20 12200 bugdoy
2026-11-20 11880 bugdoy
2026-11-20 11510 bugdoy
2026-11-20 1000 semichka
2026-11-20 1000 semichka
2026-11-23 1000 semichka
2026-11-23 11530 bugdoy
2026-11-24 300 yog 60 × 5 l, magazindan
2026-11-24 1000 semichka
`.trim().split('\n').map(l => { const [date, kg, item, ...n] = l.trim().split(/\s+/); return { date, kg: +kg, item, note: n.join(' ') }; });

(async () => {
  const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.ADMIN_USER || 'admin', password: process.env.ADMIN_PASS || 'admin123' })
  });
  if (!login.ok) throw new Error('Login: ' + (await login.text()));
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const have = (await (await fetch(base + '/api/stock')).json()).recs;
  const key = r => r.date + '|' + r.item + '|' + r.kg;
  const left = {};
  for (const r of have) left[key(r)] = (left[key(r)] || 0) + 1;
  for (const row of ROWS) {
    if (left[key(row)] > 0) { left[key(row)]--; console.log(row.date, row.item, row.kg, 'bor, oʻtkazildi'); continue; }
    const r = await fetch(base + '/api/stock/in', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(row)
    });
    console.log(row.date, row.item, row.kg, r.status, r.ok ? 'ok' : await r.text());
    if (!r.ok) process.exit(1);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
