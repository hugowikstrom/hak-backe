// Liftkortens domare: vad en kod betyder, och vad ett blipp ger.
//
// Ligger i delad kod för att BÅDE servern och mobilappen måste kunna döma.
// Telefonen i liftkön tappar täckningen, och ett svep som dör med nätet är
// inget svep. Appen dömer då lokalt mot ett cachat kortläge, och servern
// dömer om samma blipp när det går fram.
//
// Två kopior av de här reglerna vore värre än nästan vilken arkitektur som
// helst: de avgör vem som får åka, och den dag kopiorna glider isär säger
// telefonen grönt och kvittot rött. Därför en fil, importerad från båda
// hållen – servern genom server/liftkort.mjs.
//
// Ingen datumaritmetik här. Tiderna är lokal tid som text,
// "YYYY-MM-DD HH:MM", och jämförs som text. Det är precis vad en
// webbläsare utan tidszonsgarantier också klarar.

/**
 * Koden som står tryckt på kortet, normaliserad.
 *
 * Kortnumret läses av tre vägar som alla stavar det olika: kameran tar med
 * bindestrecken, NFC ger gement hex, och den som skriver av det för hand
 * sätter mellanslag i grupper om fyra. Jämförs de rått blir samma kort tre
 * kort, och den tredje blippen säger "okänt" med kortet i handen.
 */
export const normaliseraKod = (v) =>
  String(v ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 40);

/**
 * Chippets UID, normaliserat åt det håll resten av världen skriver det.
 *
 * ISO 15693-kort – Skidatas, Axess och de flesta hotell- och passerkort –
 * har alltid ett åtta byte långt UID som börjar på E0. Android lämnar det
 * bakvänt, lägsta byten först, så samma kort som en liftlucka kallar
 * E004010821CDD10D blir 0DD1CD21080104E0 i telefonen.
 *
 * Lagras telefonens ordning fungerar allt så länge telefonen är enda
 * läsaren. Den dagen kassan får en USB-läsare, eller någon söker på numret
 * ur en Skidata-export, hittas kortet inte – och kopplas en gång till. Då
 * har ett fysiskt kort två skipass, och det är exakt den sortens
 * dubbelregistrering hela Backis finns för att slippa.
 *
 * Vänds bara det som säkert är bakvänt: rätt längd, E0 sist och inte
 * först. Ett kort som börjar OCH slutar på E0 lämnas som det står, för då
 * går hållet inte att avgöra.
 */
export const normaliseraNfc = (v) => {
  const k = normaliseraKod(v);
  if (!/^[0-9A-F]{16}$/.test(k) || !k.endsWith('E0') || k.startsWith('E0')) return k;
  return (k.match(/../g) || []).reverse().join('');
};

/**
 * Gäller liftkortet vid den här tidpunkten?
 *
 * `klippIdag` är hur många gånger just det här liftkortet redan släppt
 * personen förbi i dag. Ett klipp köper en DAG, inte en kontroll. Utan
 * det blev dagens första kontroll grön, drog kortets sista klipp, och
 * nästa kontroll samma dag sa "utan liftkort" - kunden hade betalat för
 * åkdagen och blev vänd i kön på sin egen sista betalda dag.
 */
export const garAtt = (k, tid, klippIdag = 0) =>
  k.status === 'giltigt' &&
  k.giltig_fran <= tid &&
  tid <= k.giltig_till &&
  (k.slag !== 'klipp' || (k.klipp_kvar ?? 0) > 0 || klippIdag > 0);

/**
 * Vad ett blipp ger.
 *
 * Svaret är ett av fem ord, och de är med flit skilda åt: den som står i
 * liftkön ska få veta *varför* det blev rött. "Okänt kort" betyder gå till
 * kassan, "utan liftkort" betyder köp ett, och "spärrat" betyder hämta
 * någon ansvarig. Ett gemensamt "nej" hade gjort kontrollen till ett gräl.
 *
 * `tidigare` är kortets blippar i samma svep. Den som blippar två gånger
 * ska få veta det i stället för att räknas två gånger i kontrollen.
 *
 * `blippIdag` är `{ liftkort_id: antal godkända blippar i dag }`. Den
 * räknas per LIFTKORT och inte per skipass, för ett klippkort kan flyttas
 * till ett nytt kort mitt på dagen - och då får dagen inte kosta två klipp.
 */
export function provaBlipp({ skipass, liftkort = [], tid, tidigare = [], blippIdag = {} }) {
  if (!skipass)
    return { resultat: 'okant', ok: false, text: 'Okänt kort. Finns inte i systemet – skicka till kassan.' };
  if (skipass.status !== 'aktivt')
    return {
      resultat: 'sparrat',
      ok: false,
      text: skipass.status === 'forlorat' ? 'Kortet är anmält förlorat.' : 'Kortet är spärrat.',
    };

  const giltiga = liftkort.filter((k) => garAtt(k, tid, blippIdag[k.id] || 0));
  if (!giltiga.length) {
    // Skillnaden mellan "har aldrig haft" och "hade i går" är värd att säga.
    const utgangna = liftkort.filter((k) => k.status === 'giltigt' && k.giltig_till < tid);
    const senast = utgangna.sort((a, b) => (a.giltig_till < b.giltig_till ? 1 : -1))[0];
    return senast
      ? { resultat: 'utgangen', ok: false, text: `Liftkortet gick ut ${senast.giltig_till.slice(0, 10)}.` }
      : { resultat: 'utan_liftkort', ok: false, text: 'Inget liftkort på kortet.' };
  }

  // Det kort som tar slut först används först, så att ett dagkort inte
  // ligger oanvänt bredvid ett säsongskort.
  const valt = giltiga.sort((a, b) => (a.giltig_till > b.giltig_till ? 1 : -1))[0];
  const redan = tidigare.length > 0;
  // Gästköpta kort bär en betalning som ingen sett. Kortet gäller – de
  // allra flesta har betalat – men kontrollanten ska veta att hen kan be
  // om kvittot. Grönt med en reservation, inte rött.
  const obekraftad = valt.betalning === 'uppgiven';
  return {
    resultat: 'giltigt',
    ok: true,
    liftkort: valt,
    redan,
    obekraftad,
    text: redan
      ? `${valt.namn} – redan blippad i det här svepet.`
      : obekraftad
        ? `${valt.namn} – betalningen är inte kvitterad. Be om kvittot.`
        : valt.namn,
  };
}

/**
 * Ska klippet dras?
 *
 * Ett svep är en kontroll och inte en spärr: går kontrollanten förbi samma
 * person tre gånger har hen åkt en dag, inte tre. Klippet dras därför en
 * gång per dygn och kort, på dagens första blipp.
 */
export const skaKlippa = (liftkort, tid, blippDenDagen = 0) =>
  !!liftkort &&
  liftkort.slag === 'klipp' &&
  blippDenDagen === 0 &&
  String(tid).slice(0, 10) >= liftkort.giltig_fran.slice(0, 10);

export const RESULTATNAMN = {
  giltigt: 'Giltigt',
  utan_liftkort: 'Utan liftkort',
  utgangen: 'Utgånget',
  sparrat: 'Spärrat',
  okant: 'Okänt kort',
};
