// Svepet i telefonen: kortläget som bor där, och blippkön som överlever
// att nätet försvinner.
//
// Svepet görs i liftkön, och där tappar telefonen täckningen. Ett svep som
// dör med nätet är inget svep – kontrollanten står med kortet i handen och
// får en snurra. Därför:
//
//   Kortläget hämtas i förväg och ligger i telefonen. Det innehåller bara
//   spärrade kort och kort med liftkort som gäller den närmaste veckan.
//   Hela medlemsregistret ska inte ligga i en telefon som kan tappas i en
//   lift för att någon ska kunna svepa.
//
//   Domen fälls lokalt med EXAKT samma regler som servern, importerade ur
//   web/delad/liftregler.js. Två kopior av de reglerna hade betytt att
//   telefonen säger grönt och kvittot rött.
//
//   Blippen läggs i en kö och skickas när det går. Varje blipp bär ett eget
//   id, så att en omsändning inte blir en andra person i kontrollen.
import { anrop, NatverksFel } from './api.js';
import { normaliseraKod, provaBlipp } from '../../delad/liftregler.js';

const LAGE = 'hak-kortlage';
const KO = 'hak-blippko';
const lyssnare = new Set();

export const prenumerera = (fn) => {
  lyssnare.add(fn);
  return () => lyssnare.delete(fn);
};
const ropa = () => {
  for (const l of lyssnare) l();
};

const las = (nyckel, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(nyckel) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
};

export const kortlage = () => las(LAGE, null);
export const koen = () => las(KO, []);
export const kvarIKon = () => koen().filter((b) => !b.skickad).length;

const skrivKo = (ko) => {
  localStorage.setItem(KO, JSON.stringify(ko));
  ropa();
};

/** Hämtar hem kortläget. Görs när appen har täckning, inte när den behövs. */
export async function hamtaKortlage() {
  const data = await anrop('GET', '/api/liftkort/kortlage?dagar=7');
  localStorage.setItem(LAGE, JSON.stringify(data));
  ropa();
  return data;
}

/** Lokal tid som text, "YYYY-MM-DD HH:MM" – samma form som servern jämför i. */
export function nuText(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Dömer en kod mot kortläget i telefonen.
 *
 * Saknas kortläget går det inte att döma, och då SÄGS det. Ett "okänt
 * kort" när appen i själva verket inte vet något vore en lögn som
 * kontrollanten agerar på – hen hade vänt bort någon som betalat.
 */
export function domLokalt(kod, { svep_id } = {}) {
  const lage = kortlage();
  const k = normaliseraKod(kod);
  if (!lage) return { resultat: 'okant', ok: false, okand_anledning: 'inget_kortlage', kod: k };
  let pass = lage.kort.find((p) => p.kod === k || p.nfc_id === k) || null;
  // Ett aktivt kort utan liftkort följer med som bara en kod. Det ska dömas
  // "utan liftkort" och inte "okänt": skillnaden avgör om personen ska köpa
  // ett dagkort eller få höra att kortet inte finns.
  if (!pass && (lage.kanda || []).includes(k)) pass = { id: null, kod: k, status: 'aktivt', namn: null, liftkort: [] };
  const tid = nuText();
  const tidigare = svep_id
    ? koen().filter((b) => b.svep_id === svep_id && pass && b.skipass_id === pass.id)
    : [];
  // Hur många gånger varje liftkort redan släppt personen förbi i dag,
  // räknat ur den egna kön. Ett klipp köper en dag: utan det här sa
  // telefonen "utan liftkort" på kundens sista betalda åkdag, så fort
  // dagens första kontroll dragit det sista klippet.
  const dag = tid.slice(0, 10);
  const blippIdag = {};
  for (const b of koen())
    if (b.liftkort_id && b.resultat === 'giltigt' && String(b.tid).slice(0, 10) === dag)
      blippIdag[b.liftkort_id] = (blippIdag[b.liftkort_id] || 0) + 1;
  const dom = provaBlipp({ skipass: pass, liftkort: pass?.liftkort || [], tid, tidigare, blippIdag });
  return { ...dom, kod: k, skipass: pass, tid };
}

/** Lägger blippen i kön och försöker skicka den direkt. */
export function koaBlipp({ kod, svep_id, metod, plats }) {
  const dom = domLokalt(kod, { svep_id });
  const blipp = {
    lokal_id: `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    kod: dom.kod,
    svep_id: svep_id ?? null,
    skipass_id: dom.skipass?.id ?? null,
    liftkort_id: dom.liftkort?.id ?? null,
    metod: metod || 'kod',
    plats: plats || null,
    tid: dom.tid,
    resultat: dom.resultat,
    skickad: false,
  };
  skrivKo([...koen(), blipp]);
  synka().catch(() => {});
  return { ...dom, lokal_id: blipp.lokal_id };
}

let synkarNu = false;

/**
 * Skickar kön. Allt i en sändning, och kvittot avgör vad som får strykas.
 *
 * Servern dömer om varje blipp mot sin egen data. Skiljer sig domen från
 * telefonens sparas båda – och appen visar serverns, för det är den som
 * gäller i efterhand.
 */
export async function synka() {
  if (synkarNu) return { kvar: kvarIKon() };
  const attSkicka = koen().filter((b) => !b.skickad);
  if (!attSkicka.length) return { kvar: 0 };
  synkarNu = true;
  try {
    const { kvitton } = await anrop('POST', '/api/blipp/ko', {
      blippar: attSkicka.map(({ skickad, skipass_id, ...b }) => b),
    });
    const kvitterade = new Map((kvitton || []).map((k) => [k.lokal_id, k]));
    // Kvitterade blippar stryks ur kön. De finns på servern nu, och svepets
    // egen vy är det som visar dem – kön är bara det som inte kommit fram.
    skrivKo(koen().filter((b) => !kvitterade.has(b.lokal_id)));
  } catch (e) {
    if (!(e instanceof NatverksFel)) {
      // Ett riktigt fel, inte dålig täckning: markera så att det syns i
      // appen i stället för att kön tyst växer för evigt.
      skrivKo(koen().map((b) => (b.skickad ? b : { ...b, fel: e.message })));
    }
    throw e;
  } finally {
    synkarNu = false;
  }
  return { kvar: kvarIKon() };
}

/** Skickar kön när nätet kommer tillbaka, och med jämna mellanrum. */
export function startaLiftsynk() {
  const kor = () => synka().catch(() => {});
  kor();
  window.addEventListener('online', kor);
  const timer = setInterval(() => navigator.onLine && kvarIKon() && kor(), 20000);
  return () => {
    window.removeEventListener('online', kor);
    clearInterval(timer);
  };
}
