// Egna väderstationer i backen: uppmätta värden från vader-servern
// (vader.nattviken.com). Modellerad på feeder.mjs och vader.mjs — ren,
// testbar tolkning skild från hämtningen, cache med kort TTL och
// fallback på senast hämtade värde när nätet strular.
//
// Skillnaden mot vader.mjs är vad som matas in. vader.mjs räknar på
// PROGNOS för en punkt (YR + SMHI). Den här modulen hämtar MÄTVÄRDEN
// från givare på flera höjder i backen. Prognosen gäller en ruta på
// kilometrar; backen är hundra höjdmeter på några hundra meter mark,
// och vintertid lägger sig kalluften ofta i botten. Den skillnaden
// syns bara om man mäter, och den avgör var man ska börja snölägga.
//
// Wetbulben räknas av vader-servern med en avsiktlig spegling av
// snoteknik.mjs (verifierad identisk över 6228 fall). Vi räknar om
// den här ändå när råvärden finns, så att appen alltid visar sin EGEN
// formel — går de isär är det vår siffra som gäller, och avvikelsen
// syns i fältet `wetbulb_servern`.

import { klartecken, wetbulb } from './snoteknik.mjs';

const BAS = () => (process.env.HAK_VADER_URL || 'https://vader.nattviken.com').replace(/\/$/, '');
const ANV = () => process.env.HAK_VADER_ANV || '';
const LOSEN = () => process.env.HAK_VADER_LOSEN || '';
const TTL_SEKUNDER = Number(process.env.HAK_VADER_STATION_TTL || 60);

/** Unix-sekunder → svensk lokaltid, samma form som resten av appen. */
const SVENSK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
export function svenskTid(sek) {
  if (sek == null || sek === 0) return null;
  const d = new Date(sek * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(
    SVENSK.formatToParts(d).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

const avrunda = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

// ---- ren tolkning (inget nätverk – testbar) ----

/**
 * En mätpunkt från vader-serverns /api/sno → vyobjekt.
 *
 * Wetbulben räknas om lokalt när temp och fukt finns. Servern skickar
 * också sin egen; båda redovisas så att en avvikelse går att se i stället
 * för att tysta vinna.
 */
export function tolkaPunkt(p, nu = Date.now()) {
  if (!p || typeof p !== 'object') return null;
  const temp = p.temp ?? null;
  const fukt = p.hum ?? null;
  const tryck = p.tryck ?? null;
  // Egen uträkning när råvärden finns, annars serverns.
  const egen = temp != null && fukt != null ? wetbulb(temp, fukt, tryck ?? undefined) : null;
  const vk = egen ?? (p.wetbulb ?? null);
  const alder = p.ts != null ? Math.max(0, Math.round(nu / 1000 - p.ts)) : null;

  return {
    device_id: p.device_id ?? null,
    namn: p.namn || p.device_id || null,
    hojd: p.hojd ?? null,
    roll: p.roll ?? null,
    tid: svenskTid(p.ts),
    alder_sekunder: alder,
    temp: avrunda(temp),
    fukt: avrunda(fukt, 0),
    tryck: avrunda(tryck, 0),
    marktemp: avrunda(p.marktemp),
    wetbulb: vk,
    // Serverns siffra, och skillnaden om de inte är lika. Noll fel =
    // null, så vyn kan visa fältet bara när något faktiskt skiljer.
    wetbulb_servern: p.wetbulb ?? null,
    wetbulb_avvikelse:
      egen != null && p.wetbulb != null && egen !== p.wetbulb
        ? avrunda(egen - p.wetbulb)
        : null,
    klartecken: klartecken(vk),
    batteri_v: avrunda(p.battery_v, 2),
    rssi: p.rssi ?? null,
    // Satelliter rapporterar via en central; då står centralens id här.
    via: p.via ?? null,
    simulerad: !!p.sim,
    lat: p.lat ?? null,
    lon: p.lon ?? null,
  };
}

/**
 * Höjdgradient för våttemperaturen genom backen, räknad med minsta
 * kvadrat. Säger var man ska börja snölägga: normalt högt (kallare
 * uppåt), men vid inversion lågt.
 *
 * Returnerar null när underlaget inte räcker — två punkter på skilda
 * höjder krävs, annars finns ingen lutning att tala om.
 */
export function tolkaGradient(punkter) {
  const giltiga = (punkter || []).filter((p) => p && p.hojd != null && p.wetbulb != null);
  if (giltiga.length < 2) return null;
  if (new Set(giltiga.map((p) => Math.round(p.hojd * 10) / 10)).size < 2) return null;

  const n = giltiga.length;
  const sx = giltiga.reduce((a, p) => a + p.hojd, 0);
  const sy = giltiga.reduce((a, p) => a + p.wetbulb, 0);
  const sxx = giltiga.reduce((a, p) => a + p.hojd ** 2, 0);
  const sxy = giltiga.reduce((a, p) => a + p.hojd * p.wetbulb, 0);
  const namnare = n * sxx - sx * sx;
  if (Math.abs(namnare) < 1e-9) return null;
  const k = (n * sxy - sx * sy) / namnare;

  const hogst = giltiga.reduce((a, p) => (p.hojd > a.hojd ? p : a));
  const lagst = giltiga.reduce((a, p) => (p.hojd < a.hojd ? p : a));
  const hojdspann = avrunda(hogst.hojd - lagst.hojd);
  const inversion = k > 0;
  const per100 = Math.abs(k) * 100;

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
    hogst: { namn: hogst.namn, hojd: hogst.hojd, wetbulb: hogst.wetbulb },
    lagst: { namn: lagst.namn, hojd: lagst.hojd, wetbulb: lagst.wetbulb },
    inversion,
    text,
  };
}

/** Marktemperaturen: avgör om snön ligger kvar eller smälter underifrån. */
export function tolkaMark(punkter) {
  const mark = (punkter || []).map((p) => p?.marktemp).filter((v) => v != null);
  if (!mark.length) return null;
  const varmast = Math.max(...mark);
  return {
    antal: mark.length,
    varmast: avrunda(varmast),
    kallast: avrunda(Math.min(...mark)),
    fruset: varmast <= 0,
    text: varmast <= 0
      ? 'Marken är frusen i alla mätpunkter — snön ligger kvar.'
      : `Marken är upp till ${varmast.toFixed(1)} °C. Sulan kan smälta underifrån `
        + 'tills marken hunnit frysa.',
  };
}

/**
 * Hela svaret från vader-servern → vyobjekt för snöläggningssidan.
 *
 * Samlingsklartecknet räknas på MEDELvärdet, inte på den kallaste
 * punkten: annars ser hela backen klar ut så fort en enda givare på
 * toppen kryper under gränsen. Per-punkt-klartecknen finns kvar för
 * den som ska bestämma vilken lans som ska öppnas.
 */
export function tolkaSno(svar, nu = Date.now()) {
  const punkter = (svar?.punkter || []).map((p) => tolkaPunkt(p, nu)).filter(Boolean);
  const medVarde = punkter.filter((p) => p.wetbulb != null && !p.simulerad);
  const vk = medVarde.map((p) => p.wetbulb);
  const medel = vk.length ? avrunda(vk.reduce((a, b) => a + b, 0) / vk.length) : null;

  return {
    uppdaterad: new Date(nu).toISOString(),
    antal: punkter.length,
    antal_med_varde: medVarde.length,
    punkter,
    medel,
    klartecken: klartecken(medel),
    spridning: vk.length > 1 ? avrunda(Math.max(...vk) - Math.min(...vk)) : 0,
    kallast: vk.length
      ? medVarde.reduce((a, p) => (p.wetbulb < a.wetbulb ? p : a))
      : null,
    varmast: vk.length
      ? medVarde.reduce((a, p) => (p.wetbulb > a.wetbulb ? p : a))
      : null,
    gradient: tolkaGradient(medVarde),
    mark: tolkaMark(medVarde),
    kan_producera: medVarde.filter((p) => p.wetbulb < -2.5).map((p) => p.namn),
    kan_inte_producera: medVarde.filter((p) => p.wetbulb >= -2.5).map((p) => p.namn),
    // Noder som sorterades bort, med skäl — annars kan sidan visa
    // "0 mätpunkter" utan att någon förstår varför.
    ej_med: (svar?.ej_med || []).map((e) => ({
      namn: e.namn || e.device_id,
      skal: e.skal ?? null,
      alder_sekunder: e.alder_s ?? null,
    })),
  };
}

/**
 * Jämför uppmätt våttemperatur med vad prognosen sa för samma stund.
 * Positivt = prognosen var VARMARE än verkligheten, dvs backen är
 * kallare än YR/SMHI trodde och man kunde ha snölagt tidigare.
 *
 * Nyttan är att felet går att lära sig: är avvikelsen stadigt positiv
 * kan man lita på att backen är kallare än prognosen året runt.
 */
export function prognosavvikelse(uppmatt, prognos) {
  const m = uppmatt?.medel ?? null;
  const p = prognos?.nu?.wetbulb ?? null;
  if (m == null || p == null) return null;
  return {
    uppmatt: m,
    prognos: p,
    avvikelse: avrunda(p - m),
    text: Math.abs(p - m) < 0.3
      ? 'Prognosen stämmer med mätningen.'
      : p > m
        ? `Backen är ${avrunda(p - m)} °C kallare än prognosen sa.`
        : `Backen är ${avrunda(m - p)} °C varmare än prognosen sa.`,
  };
}

// ---- hämtning och cache ----
const cache = new Map();

/**
 * Hämtar en slutpunkt på vader-servern. Den mänskliga ytan där ligger
 * bakom basic_auth (bara GET/HEAD), så uppgifterna måste med. De läses
 * ur miljön och lämnar aldrig servern.
 */
async function hamtaJson(stig, { kravs = true } = {}) {
  const sparad = cache.get(stig);
  if (sparad && Date.now() - sparad.hamtad < TTL_SEKUNDER * 1000) return sparad.data;
  const huvuden = { accept: 'application/json' };
  if (ANV()) {
    huvuden.authorization = `Basic ${Buffer.from(`${ANV()}:${LOSEN()}`).toString('base64')}`;
  }
  try {
    const svar = await fetch(`${BAS()}${stig}`, { headers: huvuden, signal: AbortSignal.timeout(15000) });
    if (!svar.ok) throw new Error(`vader-servern svarade ${svar.status} på ${stig}`);
    const data = await svar.json();
    cache.set(stig, { hamtad: Date.now(), data });
    return data;
  } catch (e) {
    // Senast kända värde är bättre än ingenting för en driftsida, men
    // det ska synas att det är gammalt — se `fel` i stationer().
    if (sparad) return sparad.data;
    if (kravs) throw e;
    return null;
  }
}

/** Uppmätt snöläggningsläge från backens egna givare. */
export async function stationer() {
  try {
    const svar = await hamtaJson('/api/sno');
    return { kalla: BAS(), fel: null, ...tolkaSno(svar) };
  } catch (e) {
    return {
      kalla: BAS(), fel: String(e.message || e),
      uppdaterad: new Date().toISOString(),
      antal: 0, antal_med_varde: 0, punkter: [], medel: null,
      klartecken: klartecken(null), spridning: 0,
      kallast: null, varmast: null, gradient: null, mark: null,
      kan_producera: [], kan_inte_producera: [], ej_med: [],
    };
  }
}

/** Rensar cachen — för "uppdatera nu"-knappen. */
export function rensaCache() { cache.clear(); }
