// Databasens värden på svenska – ett enda ställe för alla tre klienterna.
//
// Granskningen av gränssnitten hittade ett mönster som gick igen på ett
// tjugotal ställen: översättningen skrevs där någon *skriver* ett värde,
// aldrig där någon bara *läser* det. Backansvarig fick "Tilldelad" i sin
// rullgardin medan medlemmen fick `tilldelad` i brickan intill; gästen i
// liftkön fick "Klar att hämta i luckan" medan fikvärden som skulle laga
// maten fick `tillagas`; liftkortsvyn sa "Förlorat" medan kortets ägare
// fick `forlorat`. Och där samma ordlista fanns i två klienter hade de
// hunnit glida isär: `begransar` var "Begränsar" på webben och "Begränsar
// driften" i mobilen.
//
// Två former, och bara två:
//   • `{ nyckel: 'Namn' }`              – när ordet inte bär någon färg.
//   • `{ nyckel: { namn, farg } }`      – när brickan ska färgas också.
// Färgerna är husets: ok, varning, fara, info, lila, klubb, natt. En färg
// som inte finns i stilmallen ritas neutral, och då ser ett spärrat kort
// likadant ut som ett aktivt.

/** Namnet ur en ordlista av endera formen, med nyckeln som sista utväg. */
export const namnet = (karta, nyckel) => {
  const v = karta?.[nyckel];
  if (v == null) return nyckel == null ? '' : String(nyckel);
  return typeof v === 'string' ? v : v.namn ?? String(nyckel);
};

/** Brickfärgen ur en ordlista. Tom sträng = husets neutrala bricka. */
export const fargen = (karta, nyckel) => {
  const v = karta?.[nyckel];
  return v && typeof v === 'object' ? v.farg || '' : '';
};

/** `[{varde, text}]` ur en ordlista, för Val och select. */
export const valen = (karta) =>
  Object.keys(karta).map((varde) => ({ varde, text: namnet(karta, varde) }));

// ── Ärenden och underhåll ───────────────────────────────────────────────

export const PRIORITET = {
  1: { namn: 'Akut', farg: 'fara' },
  2: { namn: 'Hög', farg: 'varning' },
  3: { namn: 'Normal', farg: '' },
  4: { namn: 'Låg', farg: '' },
};
export const ARENDESTATUS = {
  ny: { namn: 'Ny', farg: 'info' },
  bekraftad: { namn: 'Bekräftad', farg: 'lila' },
  pagar: { namn: 'Pågår', farg: 'varning' },
  vantar: { namn: 'Väntar', farg: '' },
  atgardad: { namn: 'Åtgärdad', farg: 'ok' },
  stangd: { namn: 'Stängd', farg: '' },
};
export const ARENDETYP = { fel: 'Fel', brist: 'Brist', forbattring: 'Förbättring', risk: 'Risk' };
export const ALLVARLIGHET = {
  sakerhetsrisk: 'Säkerhetsrisk',
  driftstopp: 'Driftstopp',
  begransar: 'Begränsar driften',
  kosmetisk: 'Kosmetisk',
};
export const UTRUSTNINGSTYP = {
  lans: 'Lans', flakt: 'Fläkt', pumpstation: 'Pumpstation', kompressor: 'Kompressor',
  lift: 'Lift', band: 'Band', pistmaskin: 'Pistmaskin', ovrigt: 'Övrigt',
};
export const UTRUSTNINGSTYP_FLERTAL = {
  lans: 'lansar', flakt: 'fläktar', pumpstation: 'pumpstationer', kompressor: 'kompressorer',
  lift: 'liftar', band: 'band', pistmaskin: 'pistmaskiner', ovrigt: 'enheter',
};
export const flertal = (typ) =>
  UTRUSTNINGSTYP_FLERTAL[typ] || `${namnet(UTRUSTNINGSTYP, typ).toLowerCase()}ar`;
export const UTRUSTNINGSSTATUS = { drift: 'I drift', service: 'På service', ur_drift: 'Ur drift' };
export const INTERVALL = {
  vid_start: 'Vid start', per_pass: 'Per pass', dagligen: 'Dagligen',
  veckovis: 'Veckovis', sasong: 'Säsong',
};

// ── Bemanning ───────────────────────────────────────────────────────────

// `uteblev` är med flit inte "Frånvarande": skillnaden mellan att avboka i
// tid och att inte dyka upp är hela poängen med att föra statistiken.
export const BOKNINGSSTATUS = {
  bokad: { namn: 'Bokad', farg: 'info' },
  tilldelad: { namn: 'Tilldelad', farg: 'lila' },
  narvarande: { namn: 'Närvarande', farg: 'ok' },
  uteblev: { namn: 'Uteblev', farg: 'fara' },
  avbokad: { namn: 'Avbokad', farg: '' },
};
export const PASSLAG = { dag: 'Dag', kvall: 'Kväll', natt: 'Natt' };
export const INSATSSLAG = {
  pass: 'Pass', snolaggning: 'Snöläggning', arbetsdag: 'Arbetsdag', ovrigt: 'Övrigt',
};

// ── Snöläggning ─────────────────────────────────────────────────────────

export const KLARTECKEN = {
  utmarkt: 'Utmärkt', mycket_bra: 'Mycket bra', bra: 'Bra', ok: 'OK',
  marginellt: 'Marginellt', nej: 'Nej', okant: 'Okänt',
};
export const SNOKVALITET = { torr: 'Torr', normal: 'Normal', blot: 'Blöt' };
/** Spegling av NIVAER i server/snoplan.mjs. Kortnamnet står i brickan. */
export const TILLGANGLIGHET = {
  garna: { namn: 'Vill gärna arbeta', kort: 'Gärna', farg: 'ok' },
  kanske: { namn: 'Kan arbeta vid behov', kort: 'Vid behov', farg: 'info' },
  vid_brist: { namn: 'Reserv vid personalbrist', kort: 'Reserv', farg: 'varning' },
  nej: { namn: 'Inte tillgänglig', kort: 'Nej', farg: '' },
};
export const kortnamnet = (karta, nyckel) => karta?.[nyckel]?.kort ?? namnet(karta, nyckel);
export const FONSTERSTATUS = {
  forslag: { namn: 'Förslag', farg: 'info' },
  planerat: { namn: 'Planerat', farg: 'ok' },
  avfardat: { namn: 'Avfärdat', farg: '' },
  genomfort: { namn: 'Genomfört', farg: 'ok' },
};
export const FORFRAGAN = {
  skickad: { namn: 'Frågad', farg: 'varning' },
  accepterad: { namn: 'Ja', farg: 'ok' },
  avbojd: { namn: 'Avböjt', farg: 'fara' },
};
/** Mätfältens enheter, speglade ur MATFALT i server/api/drift.mjs. */
export const MATFALT = {
  lufttemp: { namn: 'Lufttemperatur', enhet: '°C' },
  luftfukt: { namn: 'Luftfuktighet', enhet: '%' },
  wetbulb: { namn: 'Wetbulb', enhet: '°C' },
  vattentryck: { namn: 'Vattentryck', enhet: 'bar' },
  lufttryck: { namn: 'Lufttryck', enhet: 'bar' },
  vattenflode: { namn: 'Vattenflöde', enhet: 'l/s' },
  snodjup: { namn: 'Snödjup', enhet: 'cm' },
};
/** "lufttemp", -5 → "Lufttemperatur -5 °C". Siffran utan enhet går inte att granska. */
export const matvarde = (falt, varde) => {
  const m = MATFALT[falt];
  return m ? `${m.namn} ${varde} ${m.enhet}` : `${falt} ${varde}`;
};

// ── Kiosk, kassa och uthyrning ──────────────────────────────────────────

// Personalens ordlista: korta ord i en tabell man skummar.
export const ORDERSTATUS = {
  ny: { namn: 'Ny', farg: 'varning' },
  betald: { namn: 'Betald', farg: 'info' },
  tillagas: { namn: 'Tillagas', farg: 'varning' },
  klar: { namn: 'Klar', farg: 'ok' },
  hamtad: { namn: 'Hämtad', farg: '' },
  avbruten: { namn: 'Avbruten', farg: '' },
};
// Gästens ordlista: hela meningar, för den som står i kön och undrar vad
// som händer med maten. Samma nycklar, annan publik.
export const ORDERSTATUS_GAST = {
  ny: { namn: 'Mottagen – vi väntar på betalning', farg: 'varning' },
  betald: { namn: 'Betald – vi börjar laga', farg: 'ok' },
  tillagas: { namn: 'Tillagas just nu', farg: 'varning' },
  klar: { namn: 'Klar att hämta i luckan', farg: 'ok' },
  hamtad: { namn: 'Hämtad. Smaklig måltid!', farg: '' },
  avbruten: { namn: 'Avbruten', farg: '' },
};
export const HYRSTATUS = {
  bokad: { namn: 'Bokad', farg: 'varning' },
  ute: { namn: 'Ute', farg: 'info' },
  aterlamnad: { namn: 'Återlämnad', farg: 'ok' },
  forsenad: { namn: 'Försenad', farg: 'fara' },
  avbruten: { namn: 'Avbruten', farg: '' },
};
export const BETALSATT = {
  swish: 'Swish', kort: 'Kort', kontant: 'Kontant', planbok: 'Plånbok',
  faktura: 'Faktura', ej_betald: 'Ej betald',
};
// Kassan tar inte faktura: det är en fordran, inte en betalning i luckan.
// Spegling av BETALSATT i server/api/fik.mjs – en knapp servern säger nej
// till är värre än ingen knapp.
export const BETALSATT_KASSA = ['swish', 'kort', 'kontant', 'planbok', 'ej_betald'];
// Luckan tar bara det man kan kvittera stående vid disken. Plånboken kräver
// att man vet vilken medlem som betalar, och det hör till kassan.
export const BETALSATT_LUCKAN = ['swish', 'kort', 'kontant'];
// Medlemsavgiften kan faktureras – den är en fordran med ett förfallodatum.
export const BETALSATT_AVGIFT = ['swish', 'kort', 'kontant', 'faktura'];

// ── Liftkort ────────────────────────────────────────────────────────────

// Kortets ägare läser samma ord som den som spärrade det. "Förlorat" är
// ett besked; `forlorat` är en kolumn.
export const KORTSTATUS = {
  aktivt: { namn: 'Aktivt', farg: 'ok' },
  sparrat: { namn: 'Spärrat', farg: 'fara' },
  forlorat: { namn: 'Anmält förlorat', farg: 'fara' },
};
export const LIFTKORTSTATUS = {
  giltigt: { namn: 'Giltigt', farg: 'ok' },
  sparrat: { namn: 'Spärrat', farg: 'fara' },
  aterkopt: { namn: 'Återköpt', farg: '' },
};

// ── Utlägg ──────────────────────────────────────────────────────────────

// Kassören ser vad som väntar på *hens* åtgärd; medlemmen ser vad som
// hänt med hens kvitto. Därför två ordlistor över samma nycklar, inte en
// otydlig kompromiss – men båda på ett ställe, så de inte glider isär.
export const UTLAGGSSTATUS = {
  ny: { namn: 'Väntar på granskning', farg: 'varning' },
  godkand: { namn: 'Godkänt, väntar på utbetalning', farg: 'info' },
  utbetald: { namn: 'Utbetalt', farg: 'ok' },
  avslagen: { namn: 'Avslaget', farg: 'fara' },
};
export const UTLAGGSSTATUS_MIN = {
  ny: { namn: 'Inskickat, väntar på granskning', farg: 'varning' },
  godkand: { namn: 'Godkänt', farg: 'info' },
  utbetald: { namn: 'Utbetalt', farg: 'ok' },
  avslagen: { namn: 'Avslaget', farg: 'fara' },
};

// ── Människorna ─────────────────────────────────────────────────────────

export const ROLLNAMN = {
  medlem: 'Medlem',
  volontar: 'Volontär',
  tranare: 'Tränare',
  backansvarig: 'Backansvarig',
  anlaggningsansvarig: 'Anläggningsansvarig',
  admin: 'Administratör',
};
/** Spegling av UPPDRAG i server/behorighet.mjs. */
export const UPPDRAGSNAMN = {
  ordforande: 'Ordförande',
  vice_ordforande: 'Vice ordförande',
  kassor: 'Kassör',
  sekreterare: 'Sekreterare',
  ledamot: 'Styrelseledamot',
  suppleant: 'Suppleant',
  valberedning: 'Valberedning',
  revisor: 'Revisor',
  sektionsansvarig: 'Sektionsansvarig',
  tranare: 'Tränare',
  volontar: 'Volontär',
  backansvarig: 'Backansvarig',
  anlaggningsansvarig: 'Anläggningsansvarig',
  jouransvarig: 'Jouransvarig',
  utvecklare: 'Utvecklare',
};
export const MEDLEMSKATEGORI = {
  aktiv: 'Aktiv', stod: 'Stödmedlem', familj: 'Familj', heders: 'Hedersmedlem',
  ledare: 'Ledare', provapa: 'Prova på', funktion: 'Funktionskonto', system: 'Systemkonto',
};

/**
 * Kioskens varugrupper, som gästen och luckan ska se dem.
 *
 * Kiosken hade sin egen lista och luckan ingen: där stod nycklarna råa –
 * "mat", "godis" – på knapparna, medan gästen såg "Mat" och "Gott".
 */
export const ARTIKELKATEGORI = {
  mat: 'Mat', dryck: 'Dryck', fika: 'Fika', godis: 'Gott', liftkort: 'Liftkort', ovrigt: 'Övrigt',
};

/**
 * Vad ett dokument är. Webben hade listan för sig själv, och kontrollvyn
 * i mobilen skrev därför nyckeln rakt av: "ovrigt", "sakerhetsdatablad".
 */
export const DOKUMENTSLAG = {
  manual: 'Bruksanvisning',
  servicemanual: 'Servicemanual',
  reservdelslista: 'Reservdelslista',
  sprangskiss: 'Sprängskiss',
  elschema: 'Elschema',
  ritning: 'Ritning',
  datablad: 'Datablad',
  sakerhetsdatablad: 'Säkerhetsdatablad',
  protokoll: 'Protokoll',
  intyg: 'Intyg',
  garanti: 'Garanti',
  ovrigt: 'Övrigt',
};
