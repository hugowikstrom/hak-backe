// Givarlogik: vad en extern IoT-enhet får betyda för snöläggningen.
//
// Rena funktioner, ingen databas och inget nätverk — hela poängen är att
// reglerna nedan ska gå att läsa och testa utan att en server svarar.
//
// Tre regler bär modulen, och alla tre finns för att en felaktig
// temperatur är farligare än ingen temperatur:
//
//   1. ROLL. Bara en givare som en människa registrerat som `backen`
//      räknas in i backens gällande våttemperatur. En nyupptäckt enhet
//      är `referens` och visas, men påverkar ingenting. Utan den regeln
//      hade givaren i grisstallet — 16 km bort, 2,3 °C fel i det kalla
//      bandet — kunnat bli backens temperatur bara genom att finnas.
//
//   2. ÅLDER. Ett mätvärde har en färskhetsfrist. Tio dagar gammal
//      temperatur är inte "gällande" hur sann den än var då. Gränsen är
//      explicit och följer med i svaret, så att vyn kan säga varför ett
//      värde inte används i stället för att tiga.
//
//   3. REDOVISAD BORTSORTERING. Allt som sorteras bort kommer tillbaka
//      i `forkastade` med skäl. En sida som visar "0 mätpunkter" utan
//      att säga varför får ingen att lita på systemet.
//
// AI och automatik får föreslå; de certifierar aldrig. Samma princip som
// i underhall.mjs: beslutet att en givare representerar backen är en
// människas.

import { klartecken, wetbulb } from './snoteknik.mjs';

/** Färskt nog att styra snöläggning. En halvtimme: en front hinner inte vända. */
export const FARSK_SEKUNDER = 1800;
/** Äldre än detta visas som historik, aldrig som nuläge. */
export const GAMMAL_SEKUNDER = 7200;
/** Rollerna. `backen` är den enda som räknas in i klartecknet. */
export const ROLLER = ['backen', 'referens'];
/** Källorna vi kan läsa givare ur. */
export const KALLOR = ['feeder', 'vader'];

const avrunda = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

/**
 * Avstånd mellan två punkter i meter (haversine).
 *
 * Används till att visa hur långt från backen en givare står. Den
 * siffran är hela skälet till att roll finns: en givare två mil bort
 * mäter ett annat väder, och det ska synas utan att någon behöver
 * jämföra koordinater i huvudet.
 */
export function avstand(a, b) {
  if (!a || !b || a.lat == null || a.lon == null || b.lat == null || b.lon == null) return null;
  const R = 6371008.8; // IUGG:s medelradie
  const rad = Math.PI / 180;
  const dfi = (b.lat - a.lat) * rad;
  const dlam = (b.lon - a.lon) * rad;
  const fi1 = a.lat * rad;
  const fi2 = b.lat * rad;
  const h = Math.sin(dfi / 2) ** 2 + Math.cos(fi1) * Math.cos(fi2) * Math.sin(dlam / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Färskhetsklass för ett mätvärde.
 *
 * `fardig` betyder inte "bra" — det betyder bara att åldern inte
 * diskvalificerar värdet. Allt annat avgörs av roll och innehåll.
 */
export function farskhet(alder_sekunder) {
  if (alder_sekunder == null) return { niva: 'okand', farsk: false, text: 'Ingen tidsstämpel.' };
  if (alder_sekunder <= FARSK_SEKUNDER)
    return { niva: 'farsk', farsk: true, text: 'Färskt mätvärde.' };
  if (alder_sekunder <= GAMMAL_SEKUNDER)
    return {
      niva: 'blekt', farsk: false,
      text: `Mätvärdet är ${Math.round(alder_sekunder / 60)} minuter gammalt — för gammalt att styra på.`,
    };
  const dagar = alder_sekunder / 86400;
  return {
    niva: 'gammal', farsk: false,
    text: dagar >= 1
      ? `Givaren har tystnat: senaste värdet är ${avrunda(dagar)} dygn gammalt.`
      : `Givaren har tystnat: senaste värdet är ${Math.round(alder_sekunder / 3600)} timmar gammalt.`,
  };
}

/**
 * Registrerad givare + enhetsvy från källan → en mätpunkt.
 *
 * Våttemperaturen räknas alltid med appens egen formel ur råvärden
 * (snoteknik.mjs). Kommer källan med en egen siffra redovisas den
 * separat; går de isär är det vår som gäller, för det är den som
 * klartecknet vilar på och den som finns att läsa i koden.
 *
 * Positionen: enhetens mätta GNSS-position vinner över den skrivna,
 * för den skrivna är någons minne av var lådan sattes upp.
 */
export function tolkaGivare({ givare, enhet = null, plats = null } = {}) {
  if (!givare) return null;
  const temp = enhet?.temperatur?.varde ?? null;
  const fukt = enhet?.temperatur?.fukt ?? null;
  const egen = temp != null && fukt != null ? wetbulb(temp, fukt) : null;
  const kallans = enhet?.temperatur?.wetbulb ?? null;
  const vk = egen ?? kallans;

  const alder = enhet?.temperatur?.alder_sekunder ?? enhet?.sen_sekunder ?? null;
  const f = farskhet(alder);

  const pos =
    enhet?.position?.lat != null && enhet?.position?.lon != null
      ? { lat: enhet.position.lat, lon: enhet.position.lon, kalla: enhet.position.kalla || 'gnss',
          noggrannhet: enhet.position.noggrannhet ?? null, matt: true, tid: enhet.position.tid ?? null }
      : givare.lat != null && givare.lon != null
        ? { lat: givare.lat, lon: givare.lon, kalla: 'inskriven', noggrannhet: null, matt: false, tid: null }
        : null;

  return {
    id: givare.id ?? null,
    kalla: givare.kalla,
    extern_id: givare.extern_id,
    namn: givare.namn || enhet?.etikett || givare.extern_id,
    roll: givare.roll || 'referens',
    aktiv: givare.aktiv == null ? true : !!givare.aktiv,
    hojd: givare.hojd ?? null,
    snoplats_id: givare.snoplats_id ?? null,
    snoplats: givare.snoplats ?? null,
    anteckning: givare.anteckning ?? null,
    online: enhet?.online ?? false,
    last_seen: enhet?.last_seen ?? null,
    drift: enhet?.drift ?? null,
    batteri: enhet?.batteri ?? null,
    temp: avrunda(temp),
    fukt: avrunda(fukt, 0),
    wetbulb: vk,
    wetbulb_kallan: kallans,
    // Bara när båda finns OCH skiljer sig – annars har vyn inget att visa.
    wetbulb_avvikelse: egen != null && kallans != null && egen !== kallans ? avrunda(egen - kallans) : null,
    klartecken: klartecken(vk),
    alder_sekunder: alder,
    farskhet: f,
    position: pos,
    avstand_m: pos && plats ? avstand(pos, plats) : null,
  };
}

/**
 * Backens gällande våttemperatur ur de registrerade givarna.
 *
 * Medelvärdet, inte den kallaste punkten. Annars ser hela backen klar
 * ut så fort en enda givare på toppen kryper under gränsen, och det är
 * precis det felet som får folk att öppna vattnet för tidigt. Varje
 * punkts eget klartecken finns kvar för den som ska välja lans.
 *
 * Returnerar alltid ett svar, aldrig null: en sida som ska visa läget i
 * backen behöver ett klartecken även när det är `okant`, och den
 * behöver skälet.
 */
export function gallande(punkter) {
  const alla = (punkter || []).filter(Boolean);
  const forkastade = [];
  const med = [];

  for (const p of alla) {
    if (!p.aktiv) { forkastade.push({ namn: p.namn, skal: 'avställd givare' }); continue; }
    if (p.roll !== 'backen') {
      forkastade.push({ namn: p.namn, skal: 'referensgivare – räknas inte som backen' });
      continue;
    }
    if (p.wetbulb == null) {
      forkastade.push({ namn: p.namn, skal: 'rapporterar ingen temperatur' });
      continue;
    }
    if (!p.farskhet.farsk) { forkastade.push({ namn: p.namn, skal: p.farskhet.text }); continue; }
    med.push(p);
  }

  const vk = med.map((p) => p.wetbulb);
  const medel = vk.length ? avrunda(vk.reduce((a, b) => a + b, 0) / vk.length) : null;

  return {
    wetbulb: medel,
    klartecken: klartecken(medel),
    temp: med.length ? avrunda(med.reduce((a, p) => a + p.temp, 0) / med.length) : null,
    fukt: med.length ? avrunda(med.reduce((a, p) => a + p.fukt, 0) / med.length, 0) : null,
    antal: med.length,
    antal_givare: alla.length,
    punkter: med,
    spridning: vk.length > 1 ? avrunda(Math.max(...vk) - Math.min(...vk)) : 0,
    kallast: med.length ? med.reduce((a, p) => (p.wetbulb < a.wetbulb ? p : a)) : null,
    varmast: med.length ? med.reduce((a, p) => (p.wetbulb > a.wetbulb ? p : a)) : null,
    forkastade,
    // Den här texten är till för att ingen ska behöva gissa varför det
    // står ett streck där en temperatur borde stå.
    text: med.length
      ? med.length === 1
        ? `En givare i backen: ${medel} °C våttemperatur.`
        : `${med.length} givare i backen, medel ${medel} °C våttemperatur.`
      : alla.length === 0
        ? 'Ingen givare är registrerad i backen ännu.'
        : forkastade.length === alla.length
          ? `Ingen av de ${alla.length} givarna ger ett användbart värde just nu.`
          : 'Inget användbart mätvärde just nu.',
  };
}

/**
 * Höjdgradient för våttemperaturen genom backen, minsta kvadrat.
 *
 * Säger var man ska börja snölägga. Normalt är det kallare uppåt och
 * toppen når produktionsgräns först — men vintertid lägger sig kalluften
 * ofta i botten, och då är det omvänt. Den skillnaden syns bara om man
 * mäter på flera höjder, och den är hela skälet att vilja mer än en givare.
 *
 * null när underlaget inte räcker: två givare på SKILDA höjder krävs,
 * annars finns ingen lutning att tala om.
 */
export function gradient(punkter) {
  const g = (punkter || []).filter((p) => p && p.hojd != null && p.wetbulb != null);
  if (g.length < 2) return null;
  if (new Set(g.map((p) => Math.round(p.hojd * 10) / 10)).size < 2) return null;

  const n = g.length;
  const sx = g.reduce((a, p) => a + p.hojd, 0);
  const sy = g.reduce((a, p) => a + p.wetbulb, 0);
  const sxx = g.reduce((a, p) => a + p.hojd ** 2, 0);
  const sxy = g.reduce((a, p) => a + p.hojd * p.wetbulb, 0);
  const namnare = n * sxx - sx * sx;
  if (Math.abs(namnare) < 1e-9) return null;
  const k = (n * sxy - sx * sy) / namnare;

  const hogst = g.reduce((a, p) => (p.hojd > a.hojd ? p : a));
  const lagst = g.reduce((a, p) => (p.hojd < a.hojd ? p : a));
  const hojdspann = avrunda(hogst.hojd - lagst.hojd);
  const per100 = Math.abs(k) * 100;
  const inversion = k > 0;

  let text;
  if (hojdspann < 10) text = 'Höjdskillnaden är för liten för att säga något om gradienten.';
  else if (per100 < 0.15) text = 'Våttemperaturen är i praktiken lika genom hela backen.';
  else if (inversion)
    text = `Inversion: ${per100.toFixed(1)} °C kallare i botten per 100 höjdmeter. `
         + 'Kalluften ligger kvar nere — börja snölägg lågt.';
  else
    text = `${per100.toFixed(1)} °C kallare per 100 höjdmeter uppåt. `
         + 'Toppen når produktionsgräns först — börja snölägg högt.';

  return {
    per_100m: avrunda(k * 100, 2),
    punkter: n,
    hojdspann,
    inversion,
    hogst: { namn: hogst.namn, hojd: hogst.hojd, wetbulb: hogst.wetbulb },
    lagst: { namn: lagst.namn, hojd: lagst.hojd, wetbulb: lagst.wetbulb },
    text,
  };
}

/**
 * Uppmätt mot prognos för samma stund.
 *
 * Positivt = prognosen var VARMARE än verkligheten, alltså är backen
 * kallare än YR och SMHI trodde och man kunde ha snölagt tidigare.
 * Nyttan ligger i att felet går att lära sig: är avvikelsen stadigt
 * positiv vet klubben att prognosen bommar åt det hållet just här.
 */
export function prognosavvikelse(uppmatt, prognos) {
  // `wetbulb` från gallande(), `medel` från vaderstationens egen
  // sammanställning. Samma sak, två namn av historiska skäl.
  const m = uppmatt?.wetbulb ?? uppmatt?.medel ?? null;
  const p = prognos?.nu?.wetbulb ?? null;
  if (m == null || p == null) return null;
  const d = avrunda(p - m);
  return {
    uppmatt: m,
    prognos: p,
    avvikelse: d,
    text: Math.abs(d) < 0.3
      ? 'Prognosen stämmer med mätningen.'
      : d > 0
        ? `Backen är ${avrunda(d)} °C kallare än prognosen sa.`
        : `Backen är ${avrunda(-d)} °C varmare än prognosen sa.`,
  };
}

/**
 * Enheter hos källan som ingen registrerat ännu.
 *
 * De visas som förslag, aldrig som givare. Att en enhet dyker upp i
 * feeder betyder att någon satt upp en låda någonstans — inte att den
 * mäter backen.
 */
export function oregistrerade(enheter, registrerade, kalla = 'feeder') {
  const kanda = new Set((registrerade || []).filter((g) => g.kalla === kalla).map((g) => g.extern_id));
  return (enheter || [])
    .filter((e) => e?.device_id && !kanda.has(e.device_id))
    .map((e) => ({
      kalla,
      extern_id: e.device_id,
      namn: e.etikett || e.device_id,
      online: !!e.online,
      last_seen: e.last_seen ?? null,
      har_temperatur: e.temperatur?.varde != null,
      position: e.position ?? null,
    }));
}

/**
 * En mätpunkt från vader-servern (`/api/sno`) i samma form som en
 * registrerad feeder-givare, så att båda källorna kan vägas i ett och
 * samma `gallande()` i stället för att ge backen två sanningar.
 *
 * Rollen sätts till `backen` här, och det är den ENDA plats där rollen
 * sätts utan att en människa registrerat något. Skälet är att vader-
 * servern är byggd för den här backen: dess noder sitter i backen per
 * konstruktion, och den gör sin egen bortsortering med skäl i `ej_med`.
 * Feeder är det motsatta — en allmän IoT-plattform där en låda kan stå
 * var som helst, och där måste en människa peka ut vad som är backen.
 *
 * Åldersregeln gäller ändå, med Backis egna gränser. Ett värde som
 * källan gärna lämnar ut får inte bli nuläge bara för att det finns.
 */
export function franVaderpunkt(p, { plats = null } = {}) {
  if (!p) return null;
  const f = farskhet(p.alder_sekunder ?? null);
  const pos = p.lat != null && p.lon != null
    ? { lat: p.lat, lon: p.lon, kalla: 'station', noggrannhet: null, matt: true, tid: p.tid ?? null }
    : null;
  return {
    id: null,
    kalla: 'vader',
    extern_id: p.device_id ?? null,
    namn: p.namn || p.device_id || 'Station',
    roll: p.simulerad ? 'referens' : 'backen',
    aktiv: true,
    hojd: p.hojd ?? null,
    snoplats_id: null,
    snoplats: null,
    anteckning: p.simulerad ? 'Simulerade värden.' : null,
    online: f.farsk,
    last_seen: p.tid ?? null,
    drift: null,
    batteri: p.batteri_v != null ? { mv: Math.round(p.batteri_v * 1000), procent: null, tillstand: null, text: null } : null,
    temp: p.temp ?? null,
    fukt: p.fukt ?? null,
    wetbulb: p.wetbulb ?? null,
    wetbulb_kallan: p.wetbulb_servern ?? null,
    wetbulb_avvikelse: p.wetbulb_avvikelse ?? null,
    klartecken: klartecken(p.wetbulb ?? null),
    marktemp: p.marktemp ?? null,
    alder_sekunder: p.alder_sekunder ?? null,
    farskhet: f,
    position: pos,
    avstand_m: pos && plats ? avstand(pos, plats) : null,
  };
}

/**
 * Marktemperaturen över alla punkter som rapporterar den.
 *
 * Egen fråga, inte en detalj i klartecknet: wetbulben säger om snön kan
 * BILDAS, marken om den ligger kvar. Är marken varm smälter sulan
 * underifrån hur bra luften än är, och då är arbetet bortkastat.
 */
export function marken(punkter) {
  const v = (punkter || []).map((p) => p?.marktemp).filter((x) => x != null);
  if (!v.length) return null;
  const varmast = Math.max(...v);
  return {
    antal: v.length,
    varmast: avrunda(varmast),
    kallast: avrunda(Math.min(...v)),
    fruset: varmast <= 0,
    text: varmast <= 0
      ? 'Marken är frusen i alla mätpunkter — snön ligger kvar.'
      : `Marken är upp till ${avrunda(varmast)} °C. Sulan kan smälta underifrån tills marken hunnit frysa.`,
  };
}
