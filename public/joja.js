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
async function getJoja() {
  const r = await fetch('/api/joja', { cache: 'no-store' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Server javob bermadi');
  return r.json();
}
