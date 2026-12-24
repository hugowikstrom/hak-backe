// Två provinloggningar: en för anläggningsansvarig, en för backansvarig.
//
// Finns för att någon ska kunna öppna systemet och se hur det ser ut utan
// att först få ett konto upplagt. Det är inte en bakdörr: koden står
// skriven på inloggningssidan, och den som loggar in syns i
// behandlingshistoriken som den provanvändare hen är.
//
// Rättigheterna är avsiktligt riktiga. En provinloggning som inte kan göra
// en rond eller öppna ett ärende visar ingenting – men den ser bara det
// databasen innehåller, och i en skarp förening bör den stängas av när
// säsongen börjar: sätt HAK_PROVINLOGG=0.
import { alla, en, kor, spara, uppdatera } from './db.mjs';
import { hasha } from './auth.mjs';

/** Koden till rollinloggningarna. Går att byta utan att röra koden. */
export const PROVKOD = process.env.HAK_PROVKOD || '07012345678';

/** Koden till projektinloggningen – den som delas ut i ett mejl. */
export const PROJEKTKOD = process.env.HAK_PROJEKTKOD || 'hak';

/**
 * Kontrollvyns inloggning. Den loggar in med telefonnummer och en
 * fyrsiffrig pinkod, för det är så systemet klubben kommer ifrån gör –
 * och vanan sitter i fingrarna. Under huven är det samma
 * användarnamn-och-lösenord som allt annat i Backis; numret *är*
 * användarnamnet.
 */
export const KONTROLLNUMMER = process.env.HAK_KONTROLLNUMMER || '0701234567';
export const KONTROLLPIN = process.env.HAK_KONTROLLPIN || '1234';

/**
 * Står standardkoderna kvar, oförändrade?
 *
 * De står i klartext i den här filen, och filen ligger i ett publikt
 * repo. Det är med flit så länge det är en demo – men i en förening med
 * riktiga medlemmar i matrikeln är samma rader en dörr på vid gavel, och
 * den som läser repot har nyckeln.
 */
const standardkoder = () =>
  !process.env.HAK_PROVKOD && !process.env.HAK_PROJEKTKOD && !process.env.HAK_KONTROLLPIN;

/**
 * Provinloggningen är PÅ som standard – men aldrig med standardkoderna i
 * en skarp drift.
 *
 * Den spärren finns för att det här hände på riktigt: provinloggningen
 * stod kvar när klubben gick i drift, och vem som helst som läste repot
 * kunde logga in som anläggningsansvarig och läsa hela matrikeln – namn,
 * e-post och telefon på 59 verkliga personer.
 *
 * Att komma ihåg att stänga av något är ingen säkerhetsmodell. Därför
 * stänger NODE_ENV=production dörren av sig själv, och den som vill ha
 * kvar demon i drift får sätta egna koder.
 */
export const provinloggPa = () => {
  if (process.env.HAK_PROVINLOGG === '0') return false;
  if (process.env.HAK_PROVINLOGG === '1') return true;   // uttalat ja, egna koder eller ej
  if (process.env.NODE_ENV === 'production' && standardkoder()) return false;
  return true;
};

/** Varför provinloggningen är avstängd, när den är det. Tyst annars. */
export const provinloggSkal = () =>
  process.env.HAK_PROVINLOGG === '0'
    ? null
    : !provinloggPa()
      ? 'Provinloggningen är AVSTÄNGD: drift med standardkoder. Sätt HAK_PROVKOD, '
        + 'HAK_PROJEKTKOD och HAK_KONTROLLPIN till egna värden, eller HAK_PROVINLOGG=1 '
        + 'om koderna i koden verkligen får gälla.'
      : null;

export const PROVKONTON = [
  {
    // Heter som systemet, för det är vad folk gissar på. Landar på
    // projektsidan och har bara medlemsrättigheter: den som ska läsa om
    // projektet och lämna en idé behöver inte kunna kvittera en lift.
    anvandarnamn: 'backis',
    namn: 'Backis (prov)',
    roll: 'medlem',
    kod: PROJEKTKOD,
    text: 'Projektet',
    beskrivning: 'Vad klubben bygger, och lämna en idé',
    startsida: '/projekt',
  },
  {
    anvandarnamn: 'anlaggning',
    namn: 'Anläggningsansvarig (prov)',
    roll: 'anlaggningsansvarig',
    text: 'Anläggningsansvarig',
    beskrivning: 'Hela backen: underhåll, snöläggning, ronder och ärenden',
  },
  {
    anvandarnamn: 'backansvarig',
    namn: 'Backansvarig (prov)',
    roll: 'backansvarig',
    text: 'Backansvarig',
    beskrivning: 'Dagens drift: ronder, ärenden och bemanning',
  },
  {
    // Går raka vägen in i snöläggningsronden. Den som ska prova att säga
    // ronden ska inte behöva leta sig dit genom en meny först – och den
    // som går vallen hela natten vill inte heller göra det.
    anvandarnamn: 'autorond',
    namn: 'Autorond (prov)',
    roll: 'backansvarig',
    text: 'Autorond',
    beskrivning: 'Rakt in i snöläggningsronden: säg den, läs igenom, bekräfta',
    startsida: '/snolaggning',
    // Bara snöläggning. Inga kvitton, inga checklistmallar, ingen
    // rapportvy – ett konto som gör en sak gör den utan att man letar.
    fokus: 'snolaggning',
  },
  {
    // Kontrollvyns konto. Visas inte i provrutan – vyn har ingen, och
    // den som öppnar checkproof.nattviken.com skriver numret han redan
    // kan utantill.
    anvandarnamn: KONTROLLNUMMER,
    namn: 'Backansvarig (prov)',
    roll: 'backansvarig',
    kod: KONTROLLPIN,
    dold: true,
  },
];

/**
 * Lägger upp eller uppdaterar provkontona. Körs vid uppstart, och är
 * idempotent: samma anrop två gånger ger samma två konton.
 *
 * Kompetenserna gör att ronderna för fiket och uthyrningen också syns –
 * annars ser den som provar bara halva checklistbiblioteket och tror att
 * resten saknas.
 */
/** Märket som skiljer ett provkonto från en riktig medlem med samma namn. */
const PROVMARKE = 'Provinloggning. Skapas av systemet';

/**
 * Stänger provkontona av.
 *
 * Att sluta SKAPA dem räcker inte – de som redan finns ligger kvar i
 * databasen med sina kända lösenord, och loggar in precis som förut. Det
 * var exakt så hålet överlevde sin första lagning.
 *
 * `aktiv = 0` och inte DELETE: kontona kan bära jourpass, bokningar och
 * ärenden som inte ska försvinna med dem. loggaIn() vägrar ett konto som
 * inte är aktivt, vilket är allt som behövs.
 *
 * Bara konton som bär systemets eget märke rörs. En verklig medlem som
 * råkar heta likadant ska inte stängas av för att hon delar namn med en
 * demo.
 */
export function stangProvkonton() {
  const ut = [];
  for (const k of PROVKONTON) {
    const m = en('SELECT * FROM medlem WHERE anvandarnamn=?', k.anvandarnamn);
    if (!m || !m.aktiv) continue;
    if (!String(m.anteckning || '').startsWith(PROVMARKE)) continue;
    uppdatera('medlem', m.id, { aktiv: 0 });
    // Sessionerna också: ett avstängt konto med en levande kaka är lika
    // öppet som ett påslaget.
    kor('DELETE FROM session WHERE medlem_id=?', m.id);
    ut.push(k.anvandarnamn);
  }
  return ut;
}

export function sakerstallProvkonton() {
  if (!provinloggPa()) {
    const stangda = stangProvkonton();
    if (stangda.length) console.warn(`[provinloggning] Stängde av provkonton: ${stangda.join(', ')}`);
    return [];
  }
  const ut = [];
  for (const k of PROVKONTON) {
    const fanns = en('SELECT * FROM medlem WHERE anvandarnamn=?', k.anvandarnamn);
    const falt = {
      namn: k.namn,
      roll: k.roll,
      losenordshash: hasha(k.kod || PROVKOD),
      aktiv: 1,
      // Provkontona behöver ett nummer för att gå att lägga på jour:
      // ett jourpass utan nummer vägras, med rätta, och utan det här
      // gick jourschemat inte att prova alls. Kontrollnumret duger –
      // det står redan öppet i provrutan.
      telefon: KONTROLLNUMMER,
      kompetens: JSON.stringify(['snolaggning', 'fik', 'uthyrning', 'backansvarig']),
      // Provkontot ska inte räknas in i någons bemanningskvot.
      kvot_timmar: 0,
      // Och inte debiteras medlemsavgift. Ett provkonto är ingen medlem,
      // men det är en aktiv rad i medlemstabellen – utan den här raden
      // skickade avgiftsdebiteringen en faktura till "Backis (prov)".
      kategori: 'system',
      startsida: k.startsida ?? null,
      fokus: k.fokus ?? null,
      anteckning: 'Provinloggning. Skapas av systemet och går att stänga av med HAK_PROVINLOGG=0.',
    };
    if (fanns) {
      uppdatera('medlem', fanns.id, falt);
      ut.push({ ...k, id: fanns.id });
    } else {
      ut.push({ ...k, id: spara('medlem', { anvandarnamn: k.anvandarnamn, ...falt }) });
    }
  }
  return ut;
}

/** Det inloggningssidan behöver veta. Aldrig något om andra konton. */
export const provinloggningar = () =>
  provinloggPa()
    ? {
        // Koden står per konto: projektinloggningen delas ut i ett mejl
        // och ska vara lätt att skriva, rollinloggningarna är numret.
        // Kontrollvyn förifyller numret, som systemet klubben kommer
        // ifrån gör. Pinkoden skriver man själv – den ska sitta i
        // fingrarna, inte i rutan.
        kontrollnummer: KONTROLLNUMMER,
        konton: PROVKONTON.filter(
          (k) => !k.dold && en('SELECT id FROM medlem WHERE anvandarnamn=? AND aktiv=1', k.anvandarnamn)
        ).map(({ anvandarnamn, text, beskrivning, kod }) => ({
          anvandarnamn,
          text,
          beskrivning,
          kod: kod || PROVKOD,
        })),
      }
    : null;
