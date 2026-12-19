// Jouren: vem man ringer när något går sönder, just nu.
//
// Frågan ställs klockan två på natten när en lift stannat eller en slang
// brustit, av någon som inte vet vems vecka det är. Svaret måste vara ett
// namn och ett nummer, eller ett ärligt besked om att ingen är schemalagd –
// aldrig ett nummer som appen hoppas på.
//
// Tre regler gäller här:
//
//   RESERVEN ÄR INTE JOUR. Klubbens stående nummer får visas när schemat
//   har en lucka, men det ska stå att det är en lucka. Den som ringer ska
//   veta om hen väcker någon som väntat sig samtalet eller inte.
//
//   ETT NAMN UTAN NUMMER ÄR INGET SVAR. Står någon i schemat utan telefon
//   sägs det rakt ut, och nästa i ordningen blir den man ringer.
//
//   TIDEN JÄMFÖRS SOM TEXT. Allt i appen är lokal tid skriven som
//   "YYYY-MM-DD HH:MM". Texten sorterar som tiden gör, och ingen
//   tidszonsmatematik kan då flytta ett nattpass till fel dygn.

export const SLAG = ['ordinarie', 'reserv'];

/** Klipper en tidpunkt till "YYYY-MM-DD HH:MM" – formen allt jämförs i. */
export const minut = (v) => {
  if (!v) return null;
  const s = String(v).replace('T', ' ').trim();
  return s.length >= 16 ? s.slice(0, 16) : s.length === 10 ? `${s} 00:00` : s;
};

const tillDatum = (v) => {
  const s = minut(v);
  return s ? new Date(`${s.replace(' ', 'T')}:00`) : null;
};

export const nuText = (nu = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${nu.getFullYear()}-${p(nu.getMonth() + 1)}-${p(nu.getDate())} ${p(nu.getHours())}:${p(nu.getMinutes())}`;
};

const timmarMellan = (a, b) => {
  const x = tillDatum(a);
  const y = tillDatum(b);
  if (!x || !y) return null;
  return Math.round(((y - x) / 36e5) * 10) / 10;
};

/** Numret som går att trycka på. Mellanslag och bindestreck bort, inte mer. */
export const telefonlank = (nummer) => {
  const s = String(nummer || '').replace(/[\s\-()./]/g, '');
  return /^\+?\d{6,15}$/.test(s) ? s : null;
};

/** Namnet och numret ett jourpass faktiskt bär. */
export function kontakt(p) {
  const namn = p.namn || p.medlem_namn || null;
  const nummer = p.telefon || p.medlem_telefon || null;
  return { namn, nummer, lank: telefonlank(nummer) };
}

const klocka = (t) => String(minut(t) || '').slice(11, 16);
const VECKODAG = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];

/**
 * "kl. 06:00", "i morgon 06:00", "på torsdag 18:00", "2027-01-04 18:00".
 *
 * `nu` måste läsas som text och inte som Date: String(new Date()) ger
 * "Mon Dec 14 2026 …", och då blev dagens datum "Mon Dec 1".
 */
const dagdel = (t, nu) => {
  const idag = nuText(nu).slice(0, 10);
  const datum = minut(t).slice(0, 10);
  if (datum === idag) return `kl. ${klocka(t)}`;
  const dagar = Math.round((tillDatum(`${datum} 12:00`) - tillDatum(`${idag} 12:00`)) / 864e5);
  if (dagar === 1) return `i morgon ${klocka(t)}`;
  if (dagar > 1 && dagar < 7) return `på ${VECKODAG[tillDatum(`${datum} 12:00`).getDay()]} ${klocka(t)}`;
  return `${datum} ${klocka(t)}`;
};

/**
 * Vem som har jour, och vem man ska ringa.
 *
 * @param {object} indata
 * @param {Array}  indata.pass    jourpass med medlemmens namn och telefon påsatta
 * @param {Date}   indata.nu
 * @param {object|null} indata.reserv klubbens stående nummer {namn, telefon}
 */
export function jourlage({ pass = [], nu = new Date(), reserv = null } = {}) {
  const nuS = nuText(nu);

  const pagaende = pass
    .filter((p) => minut(p.fran) <= nuS && nuS < minut(p.till))
    .map((p) => {
      const k = kontakt(p);
      return {
        id: p.id ?? null,
        namn: k.namn,
        nummer: k.nummer,
        lank: k.lank,
        slag: p.slag === 'reserv' ? 'reserv' : 'ordinarie',
        fran: minut(p.fran),
        till: minut(p.till),
        slutar_om_timmar: timmarMellan(nuS, p.till),
        anteckning: p.anteckning || null,
        // Ett namn utan nummer är inget svar, men det ska synas att
        // personen står i schemat – annars ser det ut som en lucka.
        ringbar: !!k.lank,
        kalla: 'schema',
      };
    })
    // Ordinarie före reserv, och den som slutar sist sist.
    .sort((a, b) => (a.slag === b.slag ? a.till.localeCompare(b.till) : a.slag === 'ordinarie' ? -1 : 1));

  const nasta = pass
    .filter((p) => minut(p.fran) > nuS)
    .sort((a, b) => minut(a.fran).localeCompare(minut(b.fran)))[0] || null;

  const reservnummer = reserv?.telefon
    ? {
        namn: reserv.namn || 'Klubbens nummer',
        nummer: reserv.telefon,
        lank: telefonlank(reserv.telefon),
        slag: 'reserv',
        ringbar: !!telefonlank(reserv.telefon),
        kalla: 'reservnummer',
      }
    : null;

  // Den man faktiskt ska ringa: första ringbara i schemat, annars klubbens
  // stående nummer. Ett namn utan nummer blir aldrig svaret.
  const ring = pagaende.find((p) => p.ringbar) || (reservnummer?.ringbar ? reservnummer : null);
  const lucka = pagaende.length === 0;
  const utan_nummer = pagaende.filter((p) => !p.ringbar);

  let text;
  if (ring && ring.kalla === 'schema') {
    const sl = ring.slag === 'reserv' ? ' (reserv)' : '';
    text = `${ring.namn}${sl} har jour till ${dagdel(ring.till, nu)}.`;
  } else if (lucka && reservnummer?.ringbar) {
    text = nasta
      ? `Ingen har jour just nu – nästa börjar ${dagdel(nasta.fran, nu)}. Reservnumret går till ${reservnummer.namn}.`
      : `Ingen jour är schemalagd. Reservnumret går till ${reservnummer.namn}.`;
  } else if (lucka) {
    text = nasta
      ? `Ingen har jour just nu, och inget reservnummer är inlagt. Nästa jour börjar ${dagdel(nasta.fran, nu)}.`
      : 'Ingen jour är schemalagd, och inget reservnummer är inlagt.';
  } else if (reservnummer?.ringbar) {
    text = `${utan_nummer.map((p) => p.namn).join(' och ')} står i schemat men saknar telefonnummer. Reservnumret går till ${reservnummer.namn}.`;
  } else {
    text = `${utan_nummer.map((p) => p.namn).join(' och ')} står i schemat men saknar telefonnummer, och inget reservnummer är inlagt.`;
  }

  return {
    nu: nuS,
    jour: pagaende,
    ring,
    reservnummer,
    lucka,
    // Står någon i schemat utan nummer är det ett fel i schemat, inte i appen.
    utan_nummer,
    nasta: nasta
      ? {
          fran: minut(nasta.fran),
          namn: kontakt(nasta).namn,
          om_timmar: timmarMellan(nuS, nasta.fran),
        }
      : null,
    text,
  };
}

/**
 * Luckorna i schemat inom ett spann: tiderna ingen har jour.
 *
 * Den som lägger schemat ska se hålen innan natten gör det. Bara ordinarie
 * räknas – en reserv täcker inte en lucka, den backar upp någon som finns.
 */
/**
 * Täckningsregeln: när jouren *ska* vara bemannad.
 *
 * Under produktionsperioden går snöläggningen om nätterna, och då måste
 * någon gå att nå dygnet runt. Däremellan står backen stilla på natten och
 * jouren är en dagtidsfråga.
 *
 * Regeln finns för att "hål i schemat" ska betyda något. Utan den är varje
 * natt i mars ett hål, adminsidan visar hundratals rader som inte är fel,
 * och ett schema som alltid larmar är ett schema ingen läser.
 *
 *   { produktion_fran: '2026-11-15', produktion_till: '2027-01-31',
 *     dagtid: '08:00-20:00' }
 */
export const STANDARDREGEL = { produktion_fran: null, produktion_till: null, dagtid: '08:00-20:00' };

/**
 * Produktionsperioden att utgå från när klubben inte satt någon:
 * 15 november–31 januari, för den vinter vi står i.
 *
 * Som två datum i koden hade den åldrats tyst – ett år senare pekar
 * `2026-11-15` på en vinter som varit, och schemat hade lagts ut i det
 * förflutna. Som månad och dag räknas den om varje säsong. Den är en
 * utgångspunkt, inte ett påstående om klubbens säsong: den ändras under
 * Täckning.
 */
export function standardperiod(nu = new Date()) {
  const ar = nu.getFullYear();
  // Januari–april hör till vintern som började året innan. Maj och framåt
  // räknas till den vinter som kommer.
  const start = nu.getMonth() + 1 <= 4 ? ar - 1 : ar;
  return {
    produktion_fran: `${start}-11-15`,
    produktion_till: `${start + 1}-01-31`,
    dagtid: STANDARDREGEL.dagtid,
  };
}

const DAGTID = /^([0-2]\d:[0-5]\d)-([0-2]\d:[0-5]\d)$/;

/** Dagen efter ett datum, räknat i lokal tid och tillbaka som text. */
const nastaDag = (datum) => {
  const d = new Date(`${datum}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Perioderna som ska ha jour mellan `fran` och `till`.
 *
 * Returnerar [] när ingen regel är satt – då finns ingen täckningsregel att
 * mäta mot, och den som frågar får avgöra själv vad det betyder.
 */
export function tackning(regel, fran, till) {
  const start = minut(fran);
  const slut = minut(till);
  if (!regel || !start || !slut || start >= slut) return [];

  const m = DAGTID.exec(String(regel.dagtid || STANDARDREGEL.dagtid));
  if (!m) return [];
  const [, dagStart, dagSlut] = m;
  const prodFran = regel.produktion_fran ? `${regel.produktion_fran} 00:00` : null;
  // Produktionsperiodens sista dygn räknas med i sin helhet.
  const prodTill = regel.produktion_till ? `${nastaDag(regel.produktion_till)} 00:00` : null;

  // Dygn för dygn, och sedan slås angränsande perioder ihop: under
  // produktionsperioden blir dygnen en enda obruten sträcka, vilket är vad
  // "dygnet runt" faktiskt betyder.
  const ut = [];
  let dag = start.slice(0, 10);
  const sistaDag = slut.slice(0, 10);
  while (dag <= sistaDag) {
    const iProduktion =
      (!prodFran || `${dag} 00:00` >= prodFran) && (!prodTill || `${dag} 00:00` < prodTill);
    const p = iProduktion
      ? { fran: `${dag} 00:00`, till: `${nastaDag(dag)} 00:00` }
      : { fran: `${dag} ${dagStart}`, till: `${dag} ${dagSlut}` };
    const klippt = { fran: p.fran < start ? start : p.fran, till: p.till > slut ? slut : p.till };
    if (klippt.fran < klippt.till) {
      const forra = ut.at(-1);
      if (forra && forra.till === klippt.fran) forra.till = klippt.till;
      else ut.push(klippt);
    }
    dag = nastaDag(dag);
  }
  return ut;
}

export function luckor(pass, fran, till, regel = null) {
  const start = minut(fran);
  const slut = minut(till);
  if (!start || !slut || start >= slut) return [];
  const perioder = pass
    .filter((p) => p.slag !== 'reserv')
    .map((p) => ({ fran: minut(p.fran), till: minut(p.till) }))
    .filter((p) => p.till > start && p.fran < slut)
    .sort((a, b) => a.fran.localeCompare(b.fran));

  const ut = [];
  let kant = start;
  for (const p of perioder) {
    if (p.fran > kant) ut.push({ fran: kant, till: p.fran });
    if (p.till > kant) kant = p.till;
  }
  if (kant < slut) ut.push({ fran: kant, till: slut });

  // Med en täckningsregel är bara den obemannade tid som *skulle* varit
  // bemannad ett hål. En natt i mars, när ingen snö läggs, är inte det.
  const krav = regel ? tackning(regel, start, slut) : null;
  const halen = krav
    ? krav
        .flatMap((k) =>
          ut.map((l) => ({ fran: l.fran > k.fran ? l.fran : k.fran, till: l.till < k.till ? l.till : k.till }))
        )
        .filter((l) => l.fran < l.till)
        .sort((a, b) => a.fran.localeCompare(b.fran))
    : ut;
  // Den sista luckan löper ofta ända till horisonten. Den är inte ett hål
  // mitt i schemat utan slutet på det, och ska inte läsas som "997 timmar
  // utan jour" – den betyder att inget är inlagt efter den tiden.
  return halen.map((l) => ({
    ...l,
    timmar: timmarMellan(l.fran, l.till),
    slutet: l.till === slut,
  }));
}

/** Överlappande ordinarie pass. Två jourer samtidigt är en oklarhet, inte en trygghet. */
export function krockar(pass) {
  const ordinarie = pass
    .filter((p) => p.slag !== 'reserv')
    .map((p) => ({ ...p, fran: minut(p.fran), till: minut(p.till) }))
    .sort((a, b) => a.fran.localeCompare(b.fran));
  const ut = [];
  for (let i = 1; i < ordinarie.length; i++) {
    const fore = ordinarie[i - 1];
    const denna = ordinarie[i];
    if (denna.fran < fore.till)
      ut.push({ a: fore.id ?? null, b: denna.id ?? null, fran: denna.fran, till: fore.till < denna.till ? fore.till : denna.till });
  }
  return ut;
}

// \b räknar å, ä och ö som ordgränser – samma fälla som i ai.mjs.
const ord = (kropp) => new RegExp(`(?<![\\p{L}\\d])(?:${kropp})(?![\\p{L}\\d])`, 'iu');

const BEGARAN = ord(
  'ring(?:a|er)? (?:upp )?(?:till )?jour(?:en|havande|nummer|numret)?|' +
  'jour(?:en|nummer|numret)? tack|' +
  'vem (?:har|är på) jour(?:en)?|' +
  'vem är jour(?:havande)?|' +
  'koppla (?:mig (?:till|åt) )?jour(?:en)?|' +
  'larma jour(?:en)?|' +
  'journummer(?:et)?|' +
  'jourhavande'
);

// "Jag ringde jouren" är en rapport om något som hänt, inte en begäran.
const BERATTAT = ord('ringde|ringt|har ringt|kontaktade|pratade med|hörde av mig till');

/**
 * Är det här en begäran om att få jouren uppringd?
 *
 * `enbart` betyder att talet inte innehåller något annat – då är det inte
 * en rond, och ingen rond ska skapas av det.
 */
export function jourfraga(tal) {
  const t = String(tal || '').trim();
  if (!t) return { begard: false, enbart: false };
  const begard = BEGARAN.test(t) && !BERATTAT.test(t);
  if (!begard) return { begard: false, enbart: false };
  const kvar = t
    .replace(new RegExp(BEGARAN.source, 'giu'), ' ')
    .replace(/[.,!?]/g, ' ')
    .trim();
  return {
    begard: true,
    // Inga siffror kvar och nästan inga ord: då sades bara "ring jour".
    enbart: !/\d/.test(kvar) && kvar.split(/\s+/).filter(Boolean).length <= 3,
  };
}
