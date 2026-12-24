// Tid i text, delat av klienterna.
//
// Kiosken saknade datumhjälp helt och visade gästen `giltig_till` som den
// stod i databasen: "2026-12-23 16:00". Den som just köpt ett dagkort i
// liftkön vill veta om det gäller i dag, inte läsa en tidsstämpel.

/** "2026-12-23 16:00" → "23 dec. 16:00". */
export const klockan = (t) =>
  t
    ? new Date(String(t).replace(' ', 'T')).toLocaleString('sv-SE', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      })
    : '';

/**
 * Som klockan(), men utan tid när värdet bara är ett datum. En tankning
 * registrerad på "2026-10-29" skedde inte 01:00 – den saknar klockslag,
 * och att hitta på ett är värre än att utelämna det.
 */
export const nar = (t) => {
  if (!t) return '';
  const s = String(t);
  if (s.length <= 10)
    return new Date(`${s}T12:00`).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
  return klockan(s);
};

/** "i dag 16:00" när det är i dag, annars nar(). Gästens kvitto. */
export const narNara = (t) => {
  if (!t) return '';
  const s = String(t);
  const dag = s.slice(0, 10);
  const idag = new Date().toLocaleDateString('sv-SE');
  if (dag !== idag || s.length <= 10) return nar(t);
  return `i dag ${s.slice(11, 16)}`;
};
