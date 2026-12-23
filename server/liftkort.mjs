// Liftkortens regler: vad ett köp ger för giltighet.
//
// Själva DOMEN – vad en kod betyder och vad ett blipp ger – bor i
// web/delad/liftregler.js och återexporteras här. Den måste finnas på båda
// sidor: telefonen i liftkön tappar täckningen, och ett svep som dör med
// nätet är inget svep. Appen dömer då lokalt mot ett cachat kortläge, och
// servern dömer om samma blipp när det går fram.
//
// Två kopior av de reglerna vore värre än nästan vilken arkitektur som
// helst: de avgör vem som får åka, och den dag kopiorna glider isär säger
// telefonen grönt och kvittot rött.
//
// Kvar här ligger det som bara servern gör: räkna ut giltigheten vid ett
// köp. Det kräver datumaritmetik och artikelns uppgifter, och sker aldrig
// i en telefon.
//
// Tiderna är lokal tid som text, "YYYY-MM-DD HH:MM", och jämförs som text.
// Samma konvention som resten av systemet, se docs/ARKITEKTUR.md.
import { idag, plusDagar } from './tid.mjs';

export {
  garAtt, normaliseraKod, normaliseraNfc, provaBlipp, RESULTATNAMN, skaKlippa,
} from '../web/delad/liftregler.js';

/** Backens dag slutar inte vid midnatt. Ett dagkort gäller till stängning. */
export const DAGENS_SLUT = '23:59';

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

