// Liftkortens regler: vad som är giltigt, och vad ett blipp betyder.
//
// Ren logik utan databas, för att det är den här filen som avgör om någon
// får åka. Den ska gå att läsa i sin helhet och att prova utan att starta
// en server.
//
// Tiderna är lokal tid som text, "YYYY-MM-DD HH:MM", och jämförs som text.
// Samma konvention som resten av systemet, se docs/ARKITEKTUR.md.
import { idag, plusDagar } from './tid.mjs';

/** Backens dag slutar inte vid midnatt. Ett dagkort gäller till stängning. */
export const DAGENS_SLUT = '23:59';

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
 * Giltigheten ett köp ger, ur artikeln.
 *
 * Saknar artikeln giltighet blir det ett dagkort. Det är det minst
 * generösa rimliga valet: en felkonfigurerad artikel ska inte råka dela ut
 * en säsong.
 */
export function giltighetFor(artikel, fran = idag()) {
  const slag = artikel?.giltighet_slag || 'dag';
  const dag = String(fran).slice(0, 10);
  if (slag === 'sasong')
    // Säsongen är klubbens, inte ett årsdatum: ett kort köpt i december
    // ska gälla hela vårvintern och inte ta slut på nyårsafton.
    return { slag, giltig_fran: `${dag} 00:00`, giltig_till: `${sasongsslut(dag)} ${DAGENS_SLUT}`, klipp_kvar: null };
  if (slag === 'period') {
    const dagar = Math.max(1, Number(artikel?.giltighet_dagar) || 1);
    return {
      slag,
      giltig_fran: `${dag} 00:00`,
      // Ett tredagarskort som köps på måndagen gäller till och med onsdag.
      // Därför dagar - 1: den första dagen är redan en av dem.
      giltig_till: `${plusDagar(dag, dagar - 1)} ${DAGENS_SLUT}`,
      klipp_kvar: null,
    };
  }
  if (slag === 'klipp') {
    const klipp = Math.max(1, Number(artikel?.klipp) || 1);
    // Klippen är inte en dag utan ett saldo. Giltigheten sätts vida för att
    // klippen, inte kalendern, ska vara det som tar slut.
    return { slag, giltig_fran: `${dag} 00:00`, giltig_till: `${plusDagar(dag, 365)} ${DAGENS_SLUT}`, klipp_kvar: klipp };
  }
  return { slag: 'dag', giltig_fran: `${dag} 00:00`, giltig_till: `${dag} ${DAGENS_SLUT}`, klipp_kvar: null };
}

/**
 * Sista dagen i den säsong ett datum ligger i: 31 maj.
 *
 * Maj och framåt hör till säsongen som kommer, januari–april till den som
 * började året innan. Samma vinterlogik som jourens standardperiod.
 */
export function sasongsslut(dag) {
  const ar = Number(String(dag).slice(0, 4));
  const manad = Number(String(dag).slice(5, 7));
  return `${manad >= 6 ? ar + 1 : ar}-05-31`;
}

/** Gäller liftkortet vid den här tidpunkten? */
export const garAtt = (k, tid) =>
  k.status === 'giltigt' &&
  k.giltig_fran <= tid &&
  tid <= k.giltig_till &&
  (k.slag !== 'klipp' || (k.klipp_kvar ?? 0) > 0);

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
 */
export function provaBlipp({ skipass, liftkort = [], tid, tidigare = [] }) {
  if (!skipass)
    return { resultat: 'okant', ok: false, text: 'Okänt kort. Finns inte i systemet – skicka till kassan.' };
  if (skipass.status !== 'aktivt')
    return {
      resultat: 'sparrat',
      ok: false,
      text: skipass.status === 'forlorat' ? 'Kortet är anmält förlorat.' : 'Kortet är spärrat.',
    };

  const giltiga = liftkort.filter((k) => garAtt(k, tid));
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
  return {
    resultat: 'giltigt',
    ok: true,
    liftkort: valt,
    redan,
    text: redan ? `${valt.namn} – redan blippad i det här svepet.` : valt.namn,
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
  !!liftkort && liftkort.slag === 'klipp' && blippDenDagen === 0 && String(tid).slice(0, 10) >= liftkort.giltig_fran.slice(0, 10);

export const RESULTATNAMN = {
  giltigt: 'Giltigt',
  utan_liftkort: 'Utan liftkort',
  utgangen: 'Utgånget',
  sparrat: 'Spärrat',
  okant: 'Okänt kort',
};
