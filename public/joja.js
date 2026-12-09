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
