// Genomgångsfilmerna: vad som finns och vem var och en är till för.
//
// Katalogen står här och inte bland filerna i `data/film/`, av samma skäl
// som modulernas metadata ligger i `moduldata.mjs`: en lista som beskriver
// systemet hör till koden. Själva filmerna är stora binärer och ligger i
// datakatalogen, utanför git.
//
// `modul` gör att en klubb utan kiosk slipper en film om kiosken. En film
// utan modul gäller alla.
export const FILMER = [
  {
    // Ingången för den som inte är insatt: vad klubben bygger och varför.
    // Står allra först och hör inte till någon modul – den gäller alla.
    nyckel: 'projektet',
    titel: 'Vad klubben bygger',
    beskrivning:
      'En kort genomgång av projektet: vilka delar som finns, varför vi gör det, och hur du säger vad du tycker.',
    for: 'Alla medlemmar',
    modul: null,
    ordning: -1,
  },
  {
    // Står först: det är den här en klubb vill se när den funderar på att
    // byta ut sitt kontrollsystem.
    nyckel: 'kontroller',
    titel: 'Kontroller i telefonen',
    beskrivning:
      'Dagens säkerhetskontroller där de faktiskt görs: logga in, välj lift, en punkt i taget – och vad som händer när en säkerhetskontroll saknar svar.',
    for: 'Alla som gör ronder',
    modul: 'checklistor',
    ordning: 0,
  },
  {
    // Ligger direkt efter kontrollfilmen: det är samma arbete, visat i den
    // form klubben redan känner igen. Styrelsen frågar efter den här.
    nyckel: 'kontrollvyn',
    titel: 'Kontrollvyn',
    beskrivning:
      'Lägg appen på hemskärmen, och gå igenom hela kontrollvyn: arbetsställe och enhet, försenade kontroller, ronden med sin säkerhetsspärr, vätskor och besiktningar, påfyllning och avvikelse, dokument, incidenter och genvägar.',
    for: 'Styrelsen och alla som gör ronder',
    modul: 'checklistor',
    ordning: 0.5,
  },
  {
    // Beviset. Den som undrar om kopian verkligen är en kopia ska slippa
    // ta det på någons ord.
    nyckel: 'sidavsida',
    titel: 'Kopian bredvid originalet',
    beskrivning:
      'Samma telefon, samma steg, fotade direkt efter varandra: startskärm, plus Ny, arbetsställe och enhet, enhetsvyn, välj typ av kontroll, och ronden med sina två svarsknappar.',
    for: 'Styrelsen',
    modul: 'checklistor',
    ordning: 0.7,
  },
  {
    nyckel: 'medlem',
    titel: 'För dig som är medlem',
    beskrivning:
      'Dina pass och din kvot, schemat, plånboken, samåkning – och hur du säger vad du tycker, där du står.',
    for: 'Alla medlemmar',
    modul: null,
    ordning: 1,
  },
  {
    nyckel: 'backansvarig',
    titel: 'För dig som är backansvarig',
    beskrivning:
      'Dagens drift: hela läget, bemanning, ronder, ärenden, driftjournal, incidenter och jour.',
    for: 'Backansvarig',
    modul: 'checklistor',
    ordning: 2,
  },
  {
    nyckel: 'fiket',
    titel: 'För dig som står i fiket',
    beskrivning:
      'Gästens beställning i kiosken och personalens lucka: ta betalt, laga, lämna ut, sälj direkt och håll sortimentet aktuellt.',
    for: 'Kioskvärdar',
    modul: 'kiosk',
    ordning: 3,
  },
  {
    nyckel: 'uthyrningen',
    titel: 'För dig som sköter uthyrningen',
    beskrivning:
      'Gästen bokar och anger storlekar i förväg. Luckan lämnar ut med märkning, tar emot, och ser vad som är försenat.',
    for: 'Uthyrningen',
    modul: 'uthyrning',
    ordning: 4,
  },
  {
    nyckel: 'anlaggningsansvarig',
    titel: 'För dig som är anläggningsansvarig',
    beskrivning:
      'Snöläggning och prognos, snöplanering, underhåll med serviceplaner och manualer, register och rapporter.',
    for: 'Anläggningsansvarig',
    modul: 'underhall',
    ordning: 5,
  },
  {
    nyckel: 'arenden',
    titel: 'Ärenden',
    beskrivning: 'Fel, brister och risker på ett ställe — och varför ett ärende hör till antingen en maskin eller en plats.',
    for: 'Alla som arbetar i backen',
    modul: 'arenden',
    ordning: 6,
  },
  {
    nyckel: 'foreningen',
    titel: 'Föreningen',
    beskrivning: 'Matrikel, sektioner, träningsgrupper och uppdrag — och hur tillträden styrs av roll, uppdrag och grupp.',
    for: 'Styrelsen och sektionsansvariga',
    modul: 'forening',
    ordning: 7,
  },
  {
    nyckel: 'pengar',
    titel: 'Utlägg, plånbok och klubbens pengar',
    beskrivning: 'Fota kvittot, kassören godkänner och betalar ut. Plånboken, medlemsavgifterna, bokföringen och budgeten.',
    for: 'Alla medlemmar, kassören och styrelsen',
    modul: 'utlagg',
    ordning: 8,
  },
  {
    nyckel: 'evenemang',
    titel: 'Läger, tävling och samåkning',
    beskrivning: 'Anmälan med avgift och reservkö, deltagarlistan med behov, och vem som kör till Kläppen.',
    for: 'Tränare och medlemmar',
    modul: 'evenemang',
    ordning: 9,
  },
  {
    nyckel: 'snolaggningen',
    titel: 'Snöläggningen',
    beskrivning: 'Från klartecken till rapport: mätvärden och prognos, snöpass, planeringen av positioner och snöronden i telefonen.',
    for: 'Snöläggare och anläggningsansvarig',
    modul: 'snolaggning',
    ordning: 10,
  },
  {
    nyckel: 'traningen',
    titel: 'Träningen',
    beskrivning: 'Grupper, tillfällen och närvaro – tränarens vecka, från terminsplan till underlaget för aktivitetsstöd.',
    for: 'Tränare och sektionsansvariga',
    modul: 'traning',
    ordning: 11,
  },
  {
    nyckel: 'styrelsen',
    titel: 'Styrelsen',
    beskrivning: 'Möten, beslut och årets gång: från kallelse och protokoll till ett beslut som faktiskt följs upp.',
    for: 'Styrelsen',
    modul: 'moten',
    ordning: 12,
  },
  {
    nyckel: 'ideladan',
    titel: 'Idélådan',
    beskrivning: 'Tyck till där du står. Hur en tanke mitt i arbetet blir en idé, och hur idén blir något som byggs.',
    for: 'Alla medlemmar',
    modul: 'ideer',
    ordning: 13,
  },
];

export const film = (nyckel) => FILMER.find((f) => f.nyckel === nyckel) || null;
