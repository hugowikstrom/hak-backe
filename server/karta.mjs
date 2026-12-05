// Kartbrickor: ren räkning mellan koordinater och brickor, plus gränserna
// för vad servern får hämta hem.
//
// Rena funktioner, inget nätverk — gränserna är det som ska gå att läsa
// och testa, för det är de som avgör hur mycket last vi lägger på
// OpenStreetMaps frivilliga brickservrar.

/**
 * Zoomspannet vi hämtar.
 *
 * Undre gränsen hänger ihop med radien nedan och är satt därefter: vid
 * z10 är en skärmbredd dryga åtta mil på våra breddgrader, alltså ryms
 * hela rutan innanför radien. Sätter man den lägre ber kartan om brickor
 * som servern nekar, och då blir det hål i bilden i stället för karta.
 * Över 17 finns inga brickor för det här området.
 */
export const MIN_Z = 10;
export const MAX_Z = 17;
/**
 * Radie runt backen som vi alls hämtar brickor för, i meter.
 *
 * Inte godtyckligt: det finns en enda anledning att visa karta utanför
 * backen, och det är givare som står någon annanstans — grisstallet
 * ligger 16 km bort. 60 km rymmer det med marginal och gör samtidigt
 * Backis obrukbart som allmän kartproxy, vilket är meningen.
 */
export const RADIE_M = 80_000;

/** WGS84 → brickkoordinater (Slippy Map, Web Mercator). */
export function tillBricka(lat, lon, z) {
  const n = 2 ** z;
  const fi = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(fi) + 1 / Math.cos(fi)) / Math.PI) / 2) * n),
  };
}

/** Brickans nordvästra hörn tillbaka till WGS84. */
export function franBricka(x, y, z) {
  const n = 2 ** z;
  const lon = (x / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return { lat, lon };
}

/** Meter per bildpunkt vid en given latitud och zoom. Till skalstocken. */
export const meterPerPunkt = (lat, z) =>
  (156543.03392804097 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/**
 * Får servern hämta den här brickan?
 *
 * Tre villkor, alla tre nödvändiga: giltiga heltal, zoom i spannet, och
 * brickans mittpunkt inom RADIE_M från backen. Det tredje är det som
 * hindrar att adressen används till att hämta hem halva världen genom
 * vår IP-adress.
 */
export function tillaten(z, x, y, mitt, radie_m = RADIE_M) {
  if (![z, x, y].every((v) => Number.isInteger(v))) return { ok: false, skal: 'Brickan måste anges i heltal.' };
  if (z < MIN_Z || z > MAX_Z) return { ok: false, skal: `Zoom ${z} ligger utanför ${MIN_Z}–${MAX_Z}.` };
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return { ok: false, skal: 'Brickan ligger utanför kartan.' };
  if (!mitt || mitt.lat == null || mitt.lon == null) return { ok: false, skal: 'Ingen mittpunkt att mäta mot.' };

  // Brickans mittpunkt, inte dess hörn: vid låg zoom är en bricka
  // hundratals kilometer bred och hörnet säger inget om var den ligger.
  const nv = franBricka(x, y, z);
  const so = franBricka(x + 1, y + 1, z);
  const lat = (nv.lat + so.lat) / 2;
  const lon = (nv.lon + so.lon) / 2;

  // Grov men riktig avståndsräkning: en breddgrad är 111,32 km, en
  // längdgrad samma gånger cosinus för breddgraden.
  const dy = (lat - mitt.lat) * 111_320;
  const dx = (lon - mitt.lon) * 111_320 * Math.cos((mitt.lat * Math.PI) / 180);
  const avstand = Math.hypot(dx, dy);

  // Brickans egen halva diagonal läggs till, annars nekas en bricka som
  // täcker backen bara för att dess mitt råkar ligga strax utanför.
  const halvbredd = Math.hypot((so.lat - nv.lat) * 111_320, (so.lon - nv.lon) * 111_320 * Math.cos((lat * Math.PI) / 180)) / 2;
  if (avstand - halvbredd > radie_m)
    return { ok: false, skal: `Brickan ligger ${Math.round((avstand - halvbredd) / 1000)} km från backen.` };
  return { ok: true, skal: null };
}

/**
 * Brickorna som behövs för att täcka en punktsamling vid en given zoom.
 *
 * Används till förvärmningen: de brickor backen och givarna faktiskt
 * ligger på hämtas en gång och ligger sedan på disk. Resten hämtas aldrig.
 */
export function brickorRunt(punkter, z, marginal = 1) {
  const med = (punkter || []).filter((p) => p && p.lat != null && p.lon != null);
  if (!med.length) return [];
  const koord = med.map((p) => tillBricka(p.lat, p.lon, z));
  const x0 = Math.min(...koord.map((k) => k.x)) - marginal;
  const x1 = Math.max(...koord.map((k) => k.x)) + marginal;
  const y0 = Math.min(...koord.map((k) => k.y)) - marginal;
  const y1 = Math.max(...koord.map((k) => k.y)) + marginal;
  const n = 2 ** z;
  const ut = [];
  for (let x = Math.max(0, x0); x <= Math.min(n - 1, x1); x++)
    for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) ut.push({ z, x, y });
  return ut;
}
