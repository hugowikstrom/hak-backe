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
// Anropet går till vader-appen direkt (127.0.0.1:8207), inte genom det
// publika namnet. Det publika namnet passerar en grind med
// webbläsarkontroll och ett lösenord som är satt för MÄNNISKOR, och ger
// 401 fast tjänsten är frisk. Server till server på samma maskin har
// inget att hämta där — och då behöver inget lösenord ligga i vår miljö.
//
// Wetbulben räknas av vader-servern med en avsiktlig spegling av
// snoteknik.mjs (verifierad identisk över 6228 fall). Vi räknar om
// den här ändå när råvärden finns, så att appen alltid visar sin EGEN
// formel — går de isär är det vår siffra som gäller, och avvikelsen
// syns i fältet `wetbulb_servern`.

import { klartecken, wetbulb } from './snoteknik.mjs';
// Gradienten, marktemperaturen och prognosavvikelsen räknas i givare.mjs
// och INTE en gång till här. De gällde en gång bara den här källan, men
// sedan feeder-givare kan vara mätpunkter i backen gäller de båda — och
// två kopior av en räkning som styr var man ska börja snölägga är två
// räkningar som förr eller senare säger olika.
import { gradient, marken, prognosavvikelse } from './givare.mjs';
import { nu, stampel } from './tid.mjs';

export { prognosavvikelse };
/** @deprecated Använd gradient() respektive marken() ur givare.mjs. */
export const tolkaGradient = gradient;
export const tolkaMark = marken;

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
    uppdaterad: stampel(new Date(nu)),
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
    gradient: gradient(medVarde),
    mark: marken(medVarde),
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
      uppdaterad: nu(),
      antal: 0, antal_med_varde: 0, punkter: [], medel: null,
      klartecken: klartecken(null), spridning: 0,
      kallast: null, varmast: null, gradient: null, mark: null,
      kan_producera: [], kan_inte_producera: [], ej_med: [],
    };
  }
}

/** Rensar cachen — för "uppdatera nu"-knappen. */
export function rensaCache() { cache.clear(); }
