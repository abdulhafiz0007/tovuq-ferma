/* Otxona sahifalari uchun umumiy: toifalar va maʼlumot olish */
const OT_CAT = {
  ish: 'Ish haqi va avans',
  yem: 'Yem (arpa, beda)',
  dori: 'Doktor va dori',
  yoqilgi: 'Solarka, benzin',
  yol: 'Yoʻl kira, transport',
  taqa: 'Taqalash',
  anjom: 'Anjom va jihoz',
  qurilish: 'Qurilish, taʼmir',
  ovqat: 'Ovqat, bozorlik',
  boshqa: 'Boshqa'
};
const otCat = k => OT_CAT[k] || k;
const monthTitleOt = m => { const s = MO[+m.slice(5) - 1]; return s[0].toUpperCase() + s.slice(1) + ' ' + m.slice(0, 4); };
async function getOtList() {
  const r = await fetch('/api/ot', { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Server javob bermadi');
  return r.json();
}
