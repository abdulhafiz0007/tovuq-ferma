/* 1-sex joʻja partiyasi: toifalar va maʼlumot olish (fermaning kirim-chiqimidan alohida hisob) */
// [nom, miqdor birligi] — birligi boʻlsa, formada miqdor maydoni chiqadi
const JOJA_CAT = {
  joja: ['Joʻja xaridi', 'bosh'],
  vaksina: ['Vaksina va dori', ''],
  yoqilgi: ['Isitish (saralka, propan)', ''],
  yem: ['Yem', 'kg'],
  ish: ['Ish haqi', ''],
  elektr: ['Elektr', ''],
  boshqa: ['Boshqa', '']
};
const jojaCat = k => (JOJA_CAT[k] || [k])[0];
const jojaUnit = k => (JOJA_CAT[k] || [])[1] || '';
// Kunlik oʻlim: [{date, dead}], yangi sana birinchi
async function getJDead() {
  if (typeof SWR !== 'undefined' && SWR) return getJSON('/api/joja/dead');
  const r = await fetch('/api/joja/dead', { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Server javob bermadi');
  return r.json();
}
// Joʻja soni, jami oʻlgan, tirik qolgan
function jojaFlock(L, D) {
  const n = L.reduce((a, e) => a + (e.cat === 'joja' && e.qty || 0), 0), dead = D.reduce((a, d) => a + d.dead, 0);
  return { n, dead, alive: n - dead };
}
async function getJoja() {
  if (typeof SWR !== 'undefined' && SWR) return getJSON('/api/joja');
  const r = await fetch('/api/joja', { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Server javob bermadi');
  return r.json();
}
// Yoqilgʻi (isitish): solarka — litr (yozuv nomidan: «Solarka 200 litr»; yozilmagan boʻlsa ~ summa ÷ 14 500),
// propan — faqat summa (foydalanuvchi: balon soni shart emas, 2026-12-15).
const SOLARKA_PRICE = 14500;
function jojaFuel(L) {
  const F = L.filter(e => e.cat === 'yoqilgi').map(e => {
    const n = e.name || '';
    if (/s[aoe][lr][ao][lr]ka|dizel/i.test(n)) {
      const m = n.match(/(\d[\d\s]*)\s*l(itr)?\b/i);
      return { e, k: 'sol', n: m ? +m[1].replace(/\s/g, '') : e.qty || null };
    }
    if (/propan|balon|gaz/i.test(n)) return { e, k: 'pro', n: 0 };
    return { e, k: 'boshqa', n: null };
  });
  for (const f of F) if (f.k === 'sol' && !f.n) { f.est = true; f.n = f.e.amount / SOLARKA_PRICE; }
  const sum = k => { const G = F.filter(f => f.k === k); return { n: G.reduce((a, f) => a + f.n, 0), amount: G.reduce((a, f) => a + f.e.amount, 0), est: G.filter(f => f.est).length, cnt: G.length }; };
  const dates = F.map(f => f.e.date).sort(), days = dates.length ? Math.round((parseISO(dates[dates.length - 1]) - parseISO(dates[0])) / 864e5) + 1 : 0;
  return { F, sol: sum('sol'), pro: sum('pro'), days, from: dates[0] };
}
