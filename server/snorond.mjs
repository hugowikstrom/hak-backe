// Snöläggningsronden: det som sägs i backen, läst som siffror.
//
// Ronden är den återkommande rapporten från den som går vallen: temperatur,
// fukt, tryck, flöde, vad som ändrats på vilken kanon och vad som avviker.
// Den sägs med handskarna på, ofta i mörker, och ska gå att lämna på tio
// sekunder när ingenting hänt.
//
// Tre regler gäller före allt annat i den här filen:
//
//   TOLKA ALDRIG TILL. Ett värde som inte sägs blir null. Ett värde som
//   sägs men inte går att placera hamnar i `ohanterat` och ställs som en
//   fråga till människan – aldrig i ett fält på en gissning.
//
//   SIFFROR SOM INTE SAGTS ÄR INTE MÄTTA. "Inga avvikelser" betyder att
//   *driftvärdena* står kvar – tryck, flöde, snökvalitet. Vädret står inte
//   kvar bara för att ingen rört det, så temperatur och fukt kopieras
//   aldrig framåt. Det som kopieras märks som kopierat, med raden det kom
//   ifrån, så att journalen aldrig påstår att någon mätt om.
//
//   DEN SOM TALAR VINNER. Säger rapportören ett värde används det, även
//   när ronden i övrigt är en "inga avvikelser".
import { siffror } from './ai.mjs';
import { klartecken, wetbulb } from './snoteknik.mjs';
import { stampel } from './tid.mjs';

/** Rimlighetsgränser. Utanför dem kastas värdet – det justeras aldrig. */
export const GRANSER = {
  lufttemp: { min: -40, max: 25, enhet: '°C', namn: 'Lufttemperatur' },
  luftfukt: { min: 0, max: 100, enhet: '%', namn: 'Luftfuktighet' },
  vattentryck: { min: 0, max: 60, enhet: 'bar', namn: 'Vattentryck' },
  lufttryck: { min: 0, max: 40, enhet: 'bar', namn: 'Lufttryck' },
  vattenflode: { min: 0, max: 200, enhet: 'l/s', namn: 'Vattenflöde' },
  snodjup: { min: 0, max: 500, enhet: 'cm', namn: 'Snödjup' },
  barometer: { min: 900, max: 1080, enhet: 'hPa', namn: 'Barometer' },
  vind_styrka: { min: 0, max: 60, enhet: 'm/s', namn: 'Vind' },
};

/** Värden som står kvar när ingenting ändrats. Vädret gör aldrig det. */
export const DRIFTFALT = ['vattentryck', 'lufttryck', 'vattenflode', 'snokvalitet', 'vind_riktning'];

/** Värden som bara gäller i stunden de mättes. */
export const VADERFALT = ['lufttemp', 'luftfukt', 'wetbulb', 'barometer', 'vind_styrka'];

/**
 * Värden som mäts på marken och aldrig kopieras.
 *
 * Snödjupet är varken ett driftvärde eller väder. Trycken står kvar för att
 * maskinen står ställd likadant, och vädret står aldrig kvar alls – men
 * djupet ändras hela tiden, och det är just det man lägger snö för att
 * ändra. Ett kopierat snödjup hade sett ut som en mätning någon gått ut och
 * gjort, och det är precis vad ronden inte får innehålla. Fältet finns
 * alltså i `MATFALT` men står utanför `fyllFranForra`.
 */
export const MARKFALT = ['snodjup'];

// \b räknar å, ä och ö som ordgränser. Lookaround på bokstav eller siffra
// gör det rätt – samma problem som i ai.mjs.
const ord = (kropp) => new RegExp(`(?<![\\p{L}\\d])(?:${kropp})(?![\\p{L}\\d])`, 'iu');

/**
 * Gör talet räkningsbart: ordtal till siffror, komma till punkt, minus till
 * tecken. Ingenting tas bort – längden och ordningen får gärna ändras, men
 * inga siffror får uppstå eller försvinna.
 */
export function normalisera(tal) {
  let t = siffror(String(tal || '').toLowerCase());
  t = t.replace(/[–—−]/g, '-');
  // "En grad" är temperaturen, inte artikeln.
  //
  // `siffror()` lämnar "en" i fred med flit: det är oftare en artikel än
  // ett tal, och "en kanon" får inte bli "1 kanon". Framför ett gradord är
  // det ändå alltid talet – ingen säger "en grad" och menar något annat än
  // en grad. Utan raden föll hela temperaturen bort vid plus och minus en
  // grad, alltså precis vid den gräns snöläggningen styrs av, och
  // lufttemperaturen stod tom utan att något sa ifrån. ("en grad av" är
  // undantaget och lämnas: där är "grad" inte ett mått.)
  t = t.replace(/(?<![\p{L}\d])en\s+(?=(?:minus|köld|kall)?grad(?!\s*av(?![\p{L}])))/giu, '1 ');
  // "En komma två meter" är också talet. Utan raden föll ettan bort, och
  // "en komma två meter snö" lästes som två meter – en siffra som aldrig
  // sagts, vilket är det enda tolkningen aldrig får göra.
  t = t.replace(/(?<![\p{L}\d])en(?=\s+komma\s*\d)/giu, '1');
  // "sju komma två" → "7.2". Måste gå före minustecknet.
  t = t.replace(/(\d)\s*komma\s*(\d)/gu, '$1.$2');
  t = t.replace(/(\d),(\d)/gu, '$1.$2');
  // "minus 7" och "7 minusgrader" är samma sak. Singularformerna står med:
  // "en minusgrad" sägs lika ofta som "två minusgrader".
  t = t.replace(/minus\s*(\d)/gu, '-$1');
  t = t.replace(/(\d+(?:\.\d+)?)\s*(?:minusgrad|köldgrad|kallgrad)(?:er)?/gu, '-$1 grader');
  t = t.replace(/(\d+(?:\.\d+)?)\s*grad(?:er)?\s*(?:kallt|kyla|minus)/gu, '-$1 grader');
  return t.replace(/\s+/g, ' ').trim();
}

const N = '(?<n>-?\\d+(?:\\.\\d+)?)';
/**
 * Luckan mellan ett nyckelord och talet det syftar på.
 *
 * Den får inte innehålla en siffra – då hade "fukten" kunnat läsa trycket
 * i nästa sats. Den får inte heller passera ett kommatecken, en punkt eller
 * ett "och": satsgränsen är där rapportören byter ämne, och "fukt, sex bar
 * på vattnet" är två uppgifter, inte en fuktighet på sex.
 */
const SATSBYTE = '(?!\\s*(?:och|samt|men|sen|sedan|plus)(?![\\p{L}]))';
const L = `(?:${SATSBYTE}[^\\d,;.]){0,18}?`;
const re = (kropp) => new RegExp(kropp, 'gdiu');

/**
 * Ordningen är betydelsefull: det som pekar ut ett fält entydigt får läsa
 * först, och en siffra som redan är tagen kan inte tas igen. Därför kan
 * "6 bar vatten och 7 bar luft" inte bli samma värde två gånger.
 */
// Orden så som de böjs i tal. "Vattnet" och "vatten" är samma uppgift,
// men "vattenflödet" är en annan – därför lookaheaden.
const VATTEN = 'vatten(?:tryck(?:et)?|ets tryck)|trycket på vattnet|vattnet|vatten(?!flöde|mängd)';
const LUFT = 'luft(?:tryck(?:et)?|ens tryck)|trycket på luften|tryckluft(?:en)?|luften|luft(?!fukt|temp|tryck)';
const FUKT = 'luftfuktighet(?:en)?|fuktighet(?:en)?|fukt(?:en|s|igt)?|rh';
const TEMP = 'lufttemperatur(?:en)?|temperatur(?:en)?|temp(?:en)?';
const FLODE = '(?:vatten)?flöde(?:t|n|na)?|vattenmängd(?:en)?';
const VIND = 'vind(?:en|styrka(?:n)?|hastighet(?:en)?)?';
// "Djupet" ensamt räknas med: i en snöläggningsrond finns bara ett djup.
const DJUP = 'snödjup(?:et)?|snötäck(?:et|e)(?:ts tjocklek)?|djup(?:et|t)?';

/**
 * Varje fält läses i tre försök: talet före nyckelordet, nyckelordet före
 * talet, och sist enheten ensam. "85 procent fukt" och "fukten är 85
 * procent" är samma uppgift, och ute i backen sägs båda.
 */
const REGLER = [
  { falt: 'barometer', monster: [
    re(`${N}\\s*(?:hpa|hektopascal|mbar|millibar)`),
    re(`(?:barometer(?:n)?|lufttrycket vid havet)${L}${N}`)] },

  { falt: 'vattentryck', monster: [
    re(`${N}\\s*(?:bar)?${L}(?:${VATTEN})`),
    re(`(?:${VATTEN})${L}${N}`),
    re(`${N}\\s*bar\\s*(?:på\\s*|i\\s*)?vatten`)] },

  { falt: 'lufttryck', monster: [
    re(`${N}\\s*(?:bar)?${L}(?:${LUFT})`),
    re(`(?:${LUFT})${L}${N}`),
    re(`${N}\\s*bar\\s*(?:på\\s*|i\\s*)?(?:luft|tryckluft)`)] },

  { falt: 'luftfukt', monster: [
    re(`${N}\\s*(?:%|procent(?:s|ig)?)?${L}(?:${FUKT})`),
    re(`(?:${FUKT})${L}${N}`),
    re(`${N}\\s*(?:%|procent)`)] },

  { falt: 'lufttemp', monster: [
    re(`${N}\\s*(?:°\\s*c|°|grader|grad)?${L}(?:${TEMP})`),
    re(`(?:${TEMP})${L}${N}`),
    re(`${N}\\s*(?:°\\s*c|°|grader|grad)(?![\\p{L}])`)] },

  { falt: 'vattenflode', monster: [
    re(`${N}\\s*(?:l\\s*\\/\\s*s|liter\\s*(?:per sekund|i sekunden|\\/\\s*sekund|per sek))`),
    re(`${N}${L}(?:${FLODE})`),
    re(`(?:${FLODE})${L}${N}`)] },

  { falt: 'snodjup', monster: [
    re(`${N}\\s*(?:cm|centimeter)`),
    re(`(?:${DJUP})${L}${N}`),
    re(`${N}${L}(?:${DJUP})`)] },

  { falt: 'vind_styrka', monster: [
    re(`${N}\\s*(?:m\\s*\\/\\s*s|meter per sekund|sekundmeter)`),
    re(`(?:${VIND})${L}${N}`)] },
];

/** Flöde avläst i kubik i timmen. Räknas om, och omräkningen redovisas. */
const KUBIK = re(`${N}\\s*(?:m3|m³|kubik(?:meter)?)\\s*(?:per timme|i timmen|\\/\\s*h|per h)`);

/**
 * Snödjup sagt i meter. Räknas om till centimeter, och omräkningen
 * redovisas. Ordet snö eller djup måste stå efter enheten – annars hade
 * "åtta m/s" blivit åttahundra centimeter snö.
 */
const DJUPMETER = re(`${N}\\s*(?:m|meter)\\s*(?:(?:med\\s*)?snö|djupt?|snödjup)`);

const VINDRIKTNING = [
  [ord('nordost|nordöst|nordostlig|nordöstlig'), 'NO'],
  [ord('sydost|sydöst|sydostlig|sydöstlig'), 'SO'],
  [ord('sydväst|sydvästlig'), 'SV'],
  [ord('nordväst|nordvästlig'), 'NV'],
  [ord('nordlig|nordan|norr|nord'), 'N'],
  [ord('sydlig|söder|syd|sunnan'), 'S'],
  [ord('östlig|öster|öst|ost'), 'O'],
  [ord('västlig|väster|väst'), 'V'],
];

const SNOKVALITET = [
  [ord('blöt(?:snö)?|blött|våt(?:snö)?|vått|tung snö'), 'blot'],
  [ord('torr(?:snö)?|torrt|fin snö|pudder'), 'torr'],
  [ord('normal(?:snö)?|normalt|lagom'), 'normal'],
];

const avrunda = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Läser ut mätvärden ur det som sagts.
 *
 * @returns {{varden: object, ohanterat: Array, omrakningar: Array, antaganden: Array}}
 *   `varden` är bara det som gick att placera entydigt. `ohanterat` är
 *   siffror som hördes men inte kunde placeras, eller som låg utanför
 *   rimlighetsgränsen – de ställs som frågor, inte som värden.
 *   `antaganden` är de få fall där ett värde placerats utan att enheten
 *   sagts. De redovisas i klienten innan ronden bekräftas.
 */
export function lasVarden(tal) {
  const t = normalisera(tal);
  const varden = {};
  const ohanterat = [];
  const omrakningar = [];
  const antaganden = [];
  const tagna = [];
  const krockar = (a, b) => tagna.some(([x, y]) => a < y && x < b);

  const plocka = (falt, m, { omrakna = null } = {}) => {
    const [start, slut] = m.indices.groups.n;
    if (krockar(start, slut)) return false;
    let v = Number(m.groups.n);
    if (!Number.isFinite(v)) return false;
    if (omrakna) {
      const fore = v;
      v = avrunda(omrakna(v), 1);
      omrakningar.push({ falt, fran: fore, till: v, text: m[0].trim() });
    }
    const g = GRANSER[falt];
    if (g && (v < g.min || v > g.max)) {
      ohanterat.push({
        falt, varde: v, text: m[0].trim(),
        skal: `${v} ${g.enhet} ligger utanför det rimliga för ${g.namn.toLowerCase()} (${g.min}–${g.max})`,
      });
      tagna.push([start, slut]);
      return false;
    }
    varden[falt] = avrunda(v, 1);
    tagna.push([start, slut]);
    return true;
  };

  for (const m of t.matchAll(KUBIK)) {
    if (varden.vattenflode == null) plocka('vattenflode', m, { omrakna: (v) => v / 3.6 });
  }
  for (const m of t.matchAll(DJUPMETER)) {
    if (varden.snodjup == null) plocka('snodjup', m, { omrakna: (v) => v * 100 });
  }

  for (const regel of REGLER) {
    for (const monster of regel.monster) {
      if (varden[regel.falt] != null) break;
      for (const m of t.matchAll(monster)) if (plocka(regel.falt, m)) break;
    }
  }

  // "Minus åtta" utan enhet. I en snöläggningsrond finns bara ett minusvärde
  // att säga utan att säga vad det är, och det är temperaturen. Antagandet
  // görs – men det redovisas, och rapportören ser det innan hen bekräftar.
  if (varden.lufttemp == null) {
    for (const m of t.matchAll(re(`(?<n>-\\d+(?:\\.\\d+)?)`))) {
      const [start, slut] = m.indices.groups.n;
      if (krockar(start, slut)) continue;
      const v = Number(m.groups.n);
      if (v < GRANSER.lufttemp.min || v > 0) continue;
      varden.lufttemp = avrunda(v, 1);
      tagna.push([start, slut]);
      antaganden.push({
        falt: 'lufttemp', varde: varden.lufttemp,
        text: `Läste ”${m[0]}” som lufttemperatur – du sa ingen enhet.`,
      });
      break;
    }
  }

  for (const [monster, varde] of VINDRIKTNING) {
    if (monster.test(t)) { varden.vind_riktning = varde; break; }
  }
  for (const [monster, varde] of SNOKVALITET) {
    if (monster.test(t)) { varden.snokvalitet = varde; break; }
  }

  // Siffror som ingen regel ville ha. En "sju bar" utan att det sägs om det
  // är vatten eller luft är inte ett värde – det är en fråga.
  for (const m of t.matchAll(re(`${N}\\s*(?<enhet>bar|grader|%|procent|l\\s*\\/\\s*s|cm|centimeter)?`))) {
    const [start, slut] = m.indices.groups.n;
    if (krockar(start, slut)) continue;
    const enhet = m.groups.enhet?.trim();
    if (!enhet) continue;
    ohanterat.push({
      falt: null, varde: Number(m.groups.n), text: m[0].trim(),
      skal: enhet === 'bar'
        ? 'Du sa ett tryck i bar men inte om det var vattnet eller luften.'
        // En rond mäter djupet på ett ställe. Sägs flera får de andra bli
        // frågor i stället för att tyst falla bort: "sextio vid starten,
        // tjugo nere vid utloppet" är två uppgifter och en rad.
        : enhet === 'cm' || enhet === 'centimeter'
          ? `Hörde ”${m[0].trim()}” till. En rond bär ett snödjup – `
            + 'hör måttet till en annan plats får det bli en egen rond.'
          : `Hörde ”${m[0].trim()}” men kunde inte placera det.`,
    });
    tagna.push([start, slut]);
  }

  return { varden, ohanterat, omrakningar, antaganden };
}

/** Säger talet att ingenting har ändrats? */
export const ingetNytt = (tal) =>
  ord(
    'inga avvikelser|ingen avvikelse|inget att anmärka|inget att rapportera|inget nytt|' +
    'allt som vanligt|allt är som vanligt|som vanligt|samma som (?:förra|sist|innan)|' +
    'som (?:förra|sist)|oförändrat|oförändrade|inget särskilt|inget speciellt|allt lugnt|' +
    'allt rullar|allt under kontroll|inga ändringar|ingen ändring'
  ).test(normalisera(tal));

/** Säger talet uttryckligen att något avviker? */
export const harAvvikelse = (tal) =>
  ord('avvikelse|avviker|problem|fel på|trasig|trasigt|läcker|läckage|stopp|' +
      'isat|isad|frusen|frusit|larm|larmar|ur drift|står still|krånglar'
  ).test(normalisera(tal));

/**
 * Fyller luckorna ur föregående rond när rapportören sagt att ingenting
 * ändrats. Bara driftvärden kopieras, och bara de som inte sagts.
 *
 * @returns {{varden: object, kopierade: string[], fran: object|null}}
 */
export function fyllFranForra(sagda, forra) {
  const varden = { ...sagda };
  const kopierade = [];
  if (!forra) return { varden, kopierade, fran: null };
  for (const falt of DRIFTFALT) {
    if (varden[falt] != null) continue;
    if (forra[falt] == null) continue;
    varden[falt] = forra[falt];
    kopierade.push(falt);
  }
  return {
    varden,
    kopierade,
    fran: kopierade.length ? { matning_id: forra.id ?? null, tid: forra.tid ?? null } : null,
  };
}

const tillDatum = (tid) => (tid ? new Date(String(tid).replace(' ', 'T')) : null);

/**
 * Nästa gång prognosen vänder över gränsen för produktion.
 *
 * Den som står i backen klockan två på natten behöver ett av två besked:
 * "det här håller i sig fyra timmar till" eller "det slår om 03:00". Fönstren
 * i vader.mjs säger var perioderna ligger; det här säger vilken kant som
 * kommer härnäst och hur långt dit det är.
 *
 * @param {Array} punkter timserie ur slaIhop(), stigande i tid
 * @returns {object} läge nu, nästa omslag och hur länge nästa period räcker
 */
export function nastaOmslag(punkter, { gran = -2.5, nu = new Date() } = {}) {
  const serie = (punkter || []).filter((p) => p.wetbulb != null);
  const tom = {
    lage: 'okant', slag: null, tid: null, om_timmar: null, wetbulb: null,
    varar_timmar: null, inom_horisonten: false, horisont_till: null,
    text: 'Prognosen räcker inte till för att säga när det slår om.',
  };
  if (!serie.length) return tom;

  const nuTid = nu.getTime();
  // Timmen vi står i: den sista som börjat. Har prognosen inte hunnit dit
  // är det första punkten som gäller.
  let i = 0;
  for (let k = 0; k < serie.length; k++) {
    const d = tillDatum(serie[k].tid);
    if (d && d.getTime() <= nuTid) i = k;
    else break;
  }
  const horisont_till = serie.at(-1).tid;
  const kor = serie[i].wetbulb < gran;
  const slag = kor ? 'stopp' : 'start';
  const vandpunkt = (fran, vill) => {
    for (let k = fran; k < serie.length; k++) {
      if ((serie[k].wetbulb < gran) === vill) return k;
    }
    return -1;
  };

  const j = vandpunkt(i + 1, !kor);
  if (j < 0) {
    return {
      ...tom,
      lage: kor ? 'kor' : 'stillastaende',
      slag: null,
      wetbulb: serie[i].wetbulb,
      inom_horisonten: false,
      horisont_till,
      text: kor
        ? `Det håller hela prognosen ut, till ${klockslag(horisont_till)}.`
        : `Prognosen ger inget produktionsläge fram till ${klockslag(horisont_till)}.`,
    };
  }

  const nasta = serie[j];
  const timmar = Math.max(0, Math.round(((tillDatum(nasta.tid)?.getTime() ?? nuTid) - nuTid) / 36e5 * 10) / 10);
  // Hur länge den period som börjar vid omslaget räcker.
  const slutet = vandpunkt(j + 1, kor);
  const varar = slutet < 0
    ? null
    : Math.round(((tillDatum(serie[slutet].tid)?.getTime() ?? 0) - (tillDatum(nasta.tid)?.getTime() ?? 0)) / 36e5);

  return {
    lage: kor ? 'kor' : 'stillastaende',
    slag,
    tid: nasta.tid,
    om_timmar: timmar,
    wetbulb: nasta.wetbulb,
    varar_timmar: varar,
    inom_horisonten: true,
    horisont_till,
    text: kor
      ? `Stoppläge ${klockslag(nasta.tid)}, om ${timkort(timmar)} – wetbulb ${tal(nasta.wetbulb)} °C.`
      : `Startläge ${klockslag(nasta.tid)}, om ${timkort(timmar)} – wetbulb ${tal(nasta.wetbulb)} °C`
        + (varar ? `, håller ${varar} h.` : ', och håller prognosen ut.'),
  };
}

const klockslag = (tid) => String(tid || '').slice(11, 16) || String(tid || '');
// Svenska skriver 3,5 timmar och −2,3 grader. Texterna läses i mörker med
// vantar på, och ska se ut som allt annat i appen.
export const tal = (v) => (v == null ? '–' : Number(v).toLocaleString('sv-SE', { maximumFractionDigits: 1 }));
const timkort = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${tal(h)} h`);

const RADIE_JORD = 6371008.8;

/** Avstånd i meter mellan två punkter. */
export function avstand(a, b) {
  if (!a || !b || a.lat == null || a.lon == null || b.lat == null || b.lon == null) return null;
  const r = (g) => (g * Math.PI) / 180;
  const dlat = r(b.lat - a.lat);
  const dlon = r(b.lon - a.lon);
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dlon / 2) ** 2;
  return Math.round(2 * RADIE_JORD * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Var prognosen ska hämtas: där telefonen är, annars backen.
 *
 * Telefonen vinner bara när den är i närheten. En prognos för soffan i
 * Sundsvall är inte en prognos för backen, och den får inte få se ut som
 * en. Koordinaten rundas till tre decimaler – drygt hundra meter. Det är
 * finare än prognosrutan ändå är, och grövre än att lämna ifrån sig exakt
 * var en medlem står.
 *
 * @param {object|null} telefon {lat, lon, hojd}
 * @param {object} backen föreningens punkt
 */
export function valjPosition(telefon, backen, { maxMeter = 15000 } = {}) {
  const runda = (v, d = 3) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
  // Number(null) är 0, och (0, 0) ligger i Guineabukten. En position som
  // saknas måste läsas som saknad, inte som nollön – annars svarar appen
  // att telefonen är 712 mil från backen.
  const las = (v) => (v == null || v === '' ? NaN : Number(v));
  const lat = las(telefon?.lat);
  const lon = las(telefon?.lon);
  const bas = { lat: backen.lat, lon: backen.lon, hojd: backen.hojd, namn: backen.namn || 'Backen' };
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return { ...bas, kalla: 'backen', avstand_m: null, text: `Prognosen gäller ${bas.namn}.` };

  const d = avstand({ lat, lon }, backen);
  if (d != null && d > maxMeter)
    return {
      ...bas, kalla: 'backen', avstand_m: d,
      text: `Telefonen är ${Math.round(d / 1000)} km från backen – prognosen gäller ${bas.namn}, inte där du står.`,
    };

  const hojd = Number.isFinite(las(telefon?.hojd)) ? Math.round(las(telefon.hojd)) : backen.hojd;
  return {
    lat: runda(lat), lon: runda(lon), hojd,
    namn: 'Där du står',
    kalla: 'telefon',
    avstand_m: d,
    text: d != null && d < 400
      ? 'Prognosen gäller där du står, mitt i backen.'
      : `Prognosen gäller där du står, ${d} m från backens mittpunkt.`,
  };
}

/**
 * Ett utkast till rond ur ett transkript. Inget här sparas – det är ett
 * förslag att läsa igenom, och varje fält bär varifrån det kommer.
 */
export function utkast({ tal, forra = null, nu = new Date() } = {}) {
  const { varden: sagda, ohanterat, omrakningar, antaganden } = lasVarden(tal);
  const oforandrat = ingetNytt(tal);
  const { varden, kopierade, fran } = oforandrat
    ? fyllFranForra(sagda, forra)
    : { varden: sagda, kopierade: [], fran: null };

  const vk = varden.wetbulb ?? wetbulb(varden.lufttemp, varden.luftfukt, varden.barometer ?? undefined);
  const sagt = Object.keys(sagda);

  return {
    tid: stampel(nu),
    varden,
    sagda: sagt,
    kopierade,
    kopierade_fran: fran,
    oforandrat,
    avvikelse: harAvvikelse(tal),
    ohanterat,
    omrakningar,
    antaganden,
    wetbulb: vk,
    klartecken: klartecken(vk),
    // Det ronden saknar för att säga något om snöläggningen alls.
    saknas: varden.lufttemp == null || varden.luftfukt == null
      ? ['lufttemp', 'luftfukt'].filter((f) => varden[f] == null)
      : [],
  };
}

/** En rad som beskriver ronden, för journalen och för listan. */
export function sammanfatta(u) {
  const d = [];
  if (u.varden.lufttemp != null) d.push(`${tal(u.varden.lufttemp)} °C`);
  if (u.varden.luftfukt != null) d.push(`${tal(u.varden.luftfukt)} %`);
  if (u.wetbulb != null) d.push(`wetbulb ${tal(u.wetbulb)} °C`);
  if (u.varden.vattentryck != null) d.push(`vatten ${tal(u.varden.vattentryck)} bar`);
  if (u.varden.lufttryck != null) d.push(`luft ${tal(u.varden.lufttryck)} bar`);
  if (u.varden.vattenflode != null) d.push(`${tal(u.varden.vattenflode)} l/s`);
  if (u.varden.snodjup != null) d.push(`${tal(u.varden.snodjup)} cm snö`);
  const huvud = d.length ? d.join(', ') : 'inga mätvärden';
  if (u.avvikelse) return `Rond med avvikelse – ${huvud}`;
  if (u.oforandrat && u.kopierade.length) return `Rond utan avvikelser – ${huvud} (oförändrat)`;
  if (u.oforandrat) return `Rond utan avvikelser – ${huvud}`;
  return `Rond – ${huvud}`;
}

/**
 * Snöläggningsfönstren: perioderna framåt då våtkulan ligger under gränsen.
 *
 * `nastaOmslag` svarar på "när slår det om härnäst". Den som planerar natten
 * behöver det andra svaret: *vilka* fönster finns, hur långa är de, och hur
 * kallt blir det i dem. Ett fönster på fyrtio minuter är inte värt att dra
 * igång för; ett på sex timmar är natten.
 *
 * Fönstret som pågår just nu kommer först, och märks `pagar`. Starttiden är
 * då den timme fönstret faktiskt började, inte nu – annars ser en natt som
 * varit igång i fem timmar ut som om den nyss börjat.
 */
export function produktionsfonster(punkter, { gran = -2.5, nu = new Date(), antal = 4 } = {}) {
  const serie = (punkter || []).filter((p) => p.wetbulb != null);
  if (!serie.length) return [];
  const nuTid = nu.getTime();

  const ut = [];
  let start = -1;
  const stang = (slutIndex) => {
    if (start < 0) return;
    const period = serie.slice(start, slutIndex);
    const slut = serie[slutIndex]?.tid ?? null;
    const kallast = period.reduce((a, p) => (p.wetbulb < a.wetbulb ? p : a), period[0]);
    ut.push({
      fran: period[0].tid,
      // Utan en punkt efter perioden vet vi inte när den tar slut, bara att
      // den räckte prognosen ut. Att gissa en sluttid vore att hitta på.
      till: slut,
      oppet_slut: slut == null,
      timmar: slut == null ? null : period.length,
      kallast: Math.round(kallast.wetbulb * 10) / 10,
      pagar: (tillDatum(period[0].tid)?.getTime() ?? 0) <= nuTid
        && (slut == null || (tillDatum(slut)?.getTime() ?? 0) > nuTid),
    });
    start = -1;
  };

  for (let k = 0; k < serie.length; k++) {
    const under = serie[k].wetbulb < gran;
    if (under && start < 0) start = k;
    if (!under && start >= 0) stang(k);
  }
  if (start >= 0) stang(serie.length);

  // Fönster som redan är över hjälper ingen som står i backen.
  return ut
    .filter((f) => f.pagar || (tillDatum(f.fran)?.getTime() ?? 0) > nuTid)
    .slice(0, antal);
}

// ---------------------------------------------------------------------------
// Prognosen i ord
// ---------------------------------------------------------------------------

/**
 * Vindens sektor, och vad den brukar betyda i Vårdkasbacken.
 *
 * Nordlig vind kommer över kallt land och vatten och ger den torra, kalla
 * luft som snöläggning vill ha. Sydlig vind kommer med mildare luft och
 * ofta mer fukt. Det är en tumregel, inte en naturlag – därför står det
 * "ofta" i texten och aldrig som ett löfte.
 */
const SEKTORER = [
  [337.5, 360, 'nordlig', 'kall'], [0, 22.5, 'nordlig', 'kall'],
  [22.5, 67.5, 'nordostlig', 'kall'],
  [67.5, 112.5, 'ostlig', null],
  [112.5, 157.5, 'sydostlig', 'mild'],
  [157.5, 202.5, 'sydlig', 'mild'],
  [202.5, 247.5, 'sydvästlig', 'mild'],
  [247.5, 292.5, 'västlig', null],
  [292.5, 337.5, 'nordvästlig', 'kall'],
];

export function vindsektor(grader) {
  if (grader == null || !Number.isFinite(Number(grader))) return null;
  const g = ((Number(grader) % 360) + 360) % 360;
  const träff = SEKTORER.find(([a, b]) => g >= a && g < b) || SEKTORER[0];
  return { namn: träff[2], karaktar: träff[3], grader: Math.round(g) };
}

/** Kortaste vinkeln mellan två kompassriktningar. */
const vinkel = (a, b) => {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};

const kl = (tid) => String(tid || '').slice(11, 16);

/**
 * Prognosen i tre eller fyra meningar, ur ett snöläggningsperspektiv.
 *
 * Den som går ronden har inte tid att läsa en tabell. Hen behöver veta om
 * det håller, åt vilket håll det går, och om något är på väg som gör att
 * man ska passa upp – en front, nederbörd, eller en vind som vrider.
 *
 * Varje mening finns bara när siffrorna bär den. Ingen rad skrivs för att
 * fylla ut; en prognos som alltid säger fyra saker lär man sig att inte
 * läsa.
 */
export function prognosord(punkter, { gran = -2.5, nu = new Date(), timmar = 12 } = {}) {
  const serie = (punkter || []).filter((p) => p.wetbulb != null);
  if (serie.length < 2) return [];

  const nuTid = nu.getTime();
  let i = 0;
  for (let k = 0; k < serie.length; k++) {
    const d = tillDatum(serie[k].tid);
    if (d && d.getTime() <= nuTid) i = k;
    else break;
  }
  const fram = serie.slice(i, i + timmar + 1);
  if (fram.length < 2) return [];

  const ut = [];
  const kor = fram[0].wetbulb < gran;

  // 1. Håller det? Hur länge?
  const vandning = fram.findIndex((p) => (p.wetbulb < gran) !== kor);
  const hall = vandning < 0 ? fram.length - 1 : vandning;
  if (vandning < 0)
    ut.push(kor
      ? `Stabilt produktionsläge ${hall} timmar framåt.`
      : `För varmt minst ${hall} timmar framåt.`);
  else
    ut.push(kor
      ? `Håller ${hall} ${hall === 1 ? 'timme' : 'timmar'} till, sedan för varmt.`
      : `För varmt ${hall} ${hall === 1 ? 'timme' : 'timmar'} till, sedan går det att köra.`);

  // 2. Åt vilket håll går det, och hur långt?
  const ytterlighet = fram.reduce((a, p) => (p.wetbulb < a.wetbulb ? p : a), fram[0]);
  const hogst = fram.reduce((a, p) => (p.wetbulb > a.wetbulb ? p : a), fram[0]);
  const ner = ytterlighet.wetbulb - fram[0].wetbulb;
  const upp = hogst.wetbulb - fram[0].wetbulb;
  if (ner <= -1 && Math.abs(ner) >= upp)
    ut.push(`Kallnar till ${tal(ytterlighet.wetbulb)} vid ${kl(ytterlighet.tid)}.`);
  else if (upp >= 1)
    ut.push(`Mildrar till ${tal(hogst.wetbulb)} vid ${kl(hogst.tid)}.`);

  // 3. En front: snabb uppgång på kort tid. Det är den man ska passa upp.
  for (let k = 0; k < fram.length - 1; k++) {
    const slut = Math.min(k + 3, fram.length - 1);
    const lyft = fram[slut].wetbulb - fram[k].wetbulb;
    if (lyft >= 2.5) {
      ut.push(`Front mot ${kl(fram[slut].tid)}: ${tal(lyft)} grader varmare på ${slut - k} timmar.`);
      break;
    }
  }

  // 4. Vrider vinden? Nordlig vind är oftast kall, sydlig mild.
  const fran = vindsektor(fram[0].vindriktning);
  if (fran) {
    const vrid = fram.find((p) => {
      const s = vindsektor(p.vindriktning);
      return s && vinkel(p.vindriktning, fram[0].vindriktning) >= 70 && s.namn !== fran.namn;
    });
    const till = vrid ? vindsektor(vrid.vindriktning) : null;
    if (till)
      ut.push(
        `Vinden vrider till ${till.namn} vid ${kl(vrid.tid)}` +
        (till.karaktar === 'mild' ? ' – oftast mildare luft, passa upp.'
          : till.karaktar === 'kall' ? ' – oftast kallare luft.'
            : '.')
      );
    else if (fram[0].vind != null && fram[0].vind >= 6)
      ut.push(`${fran.namn.replace(/^./, (c) => c.toUpperCase())} vind ${tal(fram[0].vind)} m/s.`);
  }

  // 5. Nederbörd. Snö på väg är inte snö man lagt, men det ändrar natten.
  const neder = fram.filter((p) => (p.nederbord ?? 0) > 0);
  const summa = neder.reduce((a, p) => a + (p.nederbord || 0), 0);
  if (summa >= 0.2)
    ut.push(`Nederbörd ${tal(summa)} mm ${kl(neder[0].tid)}–${kl(neder.at(-1).tid)}.`);

  // 6. Håller källorna inte med varandra är prognosen inte värd fyra
  //    decimaler. Det ska stå, inte döljas bakom ett medelvärde.
  const spridning = Math.max(...fram.map((p) => p.spridning ?? 0));
  if (spridning >= 1.5)
    ut.push(`YR och SMHI skiljer upp till ${tal(spridning)} grader – osäkert.`);

  return ut;
}
