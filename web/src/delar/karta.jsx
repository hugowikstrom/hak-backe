// Kartan: en skiftkarta (slippy map) som går att dra och zooma.
//
// Skriven själv, utan kartbibliotek. Det är ett medvetet val och inte
// envishet: det kartan ska göra är att visa var ett tiotal givare står i
// förhållande till backen. Det är ett rutnät av bilder, en förskjutning och
// en markör per punkt — hundra rader. Ett bibliotek hade kostat ett
// beroende att hålla aktuellt i tio år, och dessutom dragit sina egna
// brickor direkt från en tredje part, vilket är precis det vi undviker
// genom att proxa brickorna genom Backis (se server/api/karta.mjs).
//
// Brickorna kommer alltid från vår egen server. Ingen medlems IP-adress
// lämnar klubben för att hen tittar på en karta över sin egen backe.
import { useEffect, useRef, useState } from 'react';

const BRICKA = 256;

/** WGS84 → brickkoordinater med decimaler. Samma räkning som karta.mjs. */
function tillBricka(lat, lon, z) {
  const n = 2 ** z;
  const fi = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(fi) + 1 / Math.cos(fi)) / Math.PI) / 2) * n,
  };
}

/**
 * Zoomen som får alla punkter att rymmas i rutan.
 *
 * Finns för att en fast zoom antingen klipper bort en givare som står
 * en bit bort eller visar hela länet när alla står i backen. Här räknas
 * den ut: bredaste och högsta avståndet mellan punkterna mot rutans
 * mått, med marginal för nålarnas etiketter.
 */
function passaIn(punkter, bredd, hojd, minZ, maxZ, marginal = 70) {
  // Taket: närmare än så säger kartan inget mer, bara mindre sammanhang.
  const tak = Math.min(maxZ, 15);
  const med = (punkter || []).filter((p) => p && p.lat != null && p.lon != null);
  if (med.length < 2) return null;
  const nyttigB = Math.max(64, bredd - marginal * 2);
  const nyttigH = Math.max(64, hojd - marginal * 2);
  for (let z = tak; z >= minZ; z--) {
    const k = med.map((p) => tillBricka(p.lat, p.lon, z));
    const b = (Math.max(...k.map((q) => q.x)) - Math.min(...k.map((q) => q.x))) * BRICKA;
    const h = (Math.max(...k.map((q) => q.y)) - Math.min(...k.map((q) => q.y))) * BRICKA;
    if (b <= nyttigB && h <= nyttigH) return z;
  }
  return minZ;
}

/** Meter per bildpunkt – till skalstocken. */
const meterPerPunkt = (lat, z) =>
  (156543.03392804097 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/** En skalstock i jämna tal: 50 m, 100 m, 200 m, 500 m, 1 km … */
function skalstock(lat, z, maxbredd = 110) {
  const mpp = meterPerPunkt(lat, z);
  const stegen = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000];
  let valt = stegen[0];
  for (const s of stegen) if (s / mpp <= maxbredd) valt = s;
  return {
    meter: valt,
    bredd: Math.round(valt / mpp),
    text: valt >= 1000 ? `${valt / 1000} km` : `${valt} m`,
  };
}

/**
 * Kartan.
 *
 * `punkter`: [{ lat, lon, namn, slag, text, vald }]. `slag` styr färgen:
 * 'backen' för anläggningen, 'givare' för en givare som räknas som backen,
 * 'referens' för en som inte gör det, 'tyst' för en som slutat höra av sig.
 */
export function Karta({
  punkter = [], mitt = null, zoom = null, hojd = 340,
  brickor = '/api/karta/bricka/{z}/{x}/{y}.png',
  minZoom = 8, maxZoom = 17, upphov = '© OpenStreetMap',
  upphovUrl = 'https://www.openstreetmap.org/copyright',
  vidKlick = null,
}) {
  const ruta = useRef(null);
  // `uppmatt` skiljer en gissad bredd från en mätt. Zoomen får inte
  // räknas på gissningen: på en telefon är rutan 350 punkter bred, inte
  // 640, och då hamnar givarna utanför bild direkt.
  const [matt, sattMatt] = useState({ b: 640, h: hojd, uppmatt: false });
  const [z, sattZ] = useState(zoom ?? 14);
  const [centrum, sattCentrum] = useState(null);
  const [passad, sattPassad] = useState(false);
  const drag = useRef(null);

  const med = punkter.filter((p) => p && p.lat != null && p.lon != null);

  // Mittpunkten läggs mitt i punktsamlingen, inte på anläggningen: står
  // en givare en mil bort ska båda synas, och då duger inte backen som
  // mitt. Zoomen anpassas efter samma samling, en gång.
  useEffect(() => {
    if (passad || !matt.uppmatt) return;
    if (!med.length) {
      if (mitt) { sattCentrum(mitt); sattPassad(true); }
      return;
    }
    const alla = mitt ? [mitt, ...med] : med;
    sattCentrum({
      lat: (Math.min(...alla.map((p) => p.lat)) + Math.max(...alla.map((p) => p.lat))) / 2,
      lon: (Math.min(...alla.map((p) => p.lon)) + Math.max(...alla.map((p) => p.lon))) / 2,
    });
    sattZ(zoom ?? passaIn(alla, matt.b, matt.h, minZoom, maxZoom) ?? 14);
    sattPassad(true);
  }, [mitt, med.length, passad, matt.uppmatt, matt.b, matt.h, zoom, minZoom, maxZoom]);

  // Bredden mäts, inte antas: kortet är olika brett på telefon och skärm.
  useEffect(() => {
    const el = ruta.current;
    if (!el) return;
    const mat = () => sattMatt({ b: el.clientWidth || 640, h: hojd, uppmatt: !!el.clientWidth });
    mat();
    const o = new ResizeObserver(mat);
    o.observe(el);
    return () => o.disconnect();
  }, [hojd]);

  // Referensen måste sitta även här: det är den som mäter rutan, och
  // utan mätning sätts aldrig någon mittpunkt. Utan ref på den tomma
  // vyn låser kartan sig i "ingen position" för alltid.
  if (!centrum) {
    return (
      <div className="karta tom" ref={ruta} style={{ height: hojd }}>
        <div className="kartatom">{med.length || mitt ? 'Ritar kartan …' : 'Ingen position att visa ännu.'}</div>
      </div>
    );
  }

  const { b, h } = matt;
  const c = tillBricka(centrum.lat, centrum.lon, z);
  // Brickrutnätet som täcker rutan, med en brickas marginal så att ett
  // drag inte visar vit kant innan nästa bricka hunnit fram.
  const halvB = b / 2 / BRICKA;
  const halvH = h / 2 / BRICKA;
  const x0 = Math.floor(c.x - halvB) - 1;
  const x1 = Math.ceil(c.x + halvB) + 1;
  const y0 = Math.floor(c.y - halvH) - 1;
  const y1 = Math.ceil(c.y + halvH) + 1;
  const n = 2 ** z;

  /** Brickkoordinat → bildpunkt i rutan. */
  const tillRuta = (bx, by) => [(bx - c.x) * BRICKA + b / 2, (by - c.y) * BRICKA + h / 2];

  const rutor = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      if (y < 0 || y >= n) continue;
      const vx = ((x % n) + n) % n; // longituden går runt, latituden gör inte
      const [px, py] = tillRuta(x, y);
      rutor.push(
        <img
          key={`${z}/${x}/${y}`}
          src={brickor.replace('{z}', z).replace('{x}', vx).replace('{y}', y)}
          alt=""
          draggable={false}
          loading="lazy"
          // En bricka utanför det tillåtna området nekas av servern.
          // Då ska den inte synas alls – en trasig bildikon mitt i
          // kartan ser ut som ett fel, och det är det inte.
          onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }}
          style={{ left: Math.round(px), top: Math.round(py) }}
        />
      );
    }
  }

  const skala = skalstock(centrum.lat, z);

  // ---- drag ----
  const start = (e) => {
    const t = e.touches ? e.touches[0] : e;
    drag.current = { x: t.clientX, y: t.clientY, lat: centrum.lat, lon: centrum.lon, rorde: false };
  };
  const ror = (e) => {
    if (!drag.current) return;
    const t = e.touches ? e.touches[0] : e;
    const dx = t.clientX - drag.current.x;
    const dy = t.clientY - drag.current.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.current.rorde = true;
    const fran = tillBricka(drag.current.lat, drag.current.lon, z);
    const nyX = fran.x - dx / BRICKA;
    const nyY = Math.max(0.001, Math.min(n - 0.001, fran.y - dy / BRICKA));
    const lon = (nyX / n) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * nyY) / n))) * 180) / Math.PI;
    sattCentrum({ lat, lon });
  };
  const slut = () => { drag.current = null; };

  const zooma = (steg) => sattZ((v) => Math.max(minZoom, Math.min(maxZoom, v + steg)));

  return (
    <div className="karta" ref={ruta} style={{ height: h }}>
      <div
        className="kartduk"
        onMouseDown={start}
        onMouseMove={ror}
        onMouseUp={slut}
        onMouseLeave={slut}
        onTouchStart={start}
        onTouchMove={ror}
        onTouchEnd={slut}
      >
        {rutor}

        {(() => {
          // Etiketterna ritas med krockskydd. Står tre givare trehundra
          // meter isär medan en fjärde är en mil bort måste kartan zooma
          // ut så långt att de tre hamnar på varandra — och då blir tre
          // namn ett oläsligt plockepinn. Den första behåller sin
          // etikett, de som krockar med en redan ritad tappar sin och
          // behåller nålen. Namnet finns kvar i inforutan och i listan.
          const ritade = [];
          return med.map((p, i) => {
            const q = tillBricka(p.lat, p.lon, z);
            const [px, py] = tillRuta(q.x, q.y);
            // Ligger markören utanför rutan ritas den inte alls – annars
            // hamnar den på kanten och ser ut att peka på något.
            if (px < -40 || px > b + 40 || py < -60 || py > h + 20) return null;
            const krockar = ritade.some((r) => Math.abs(r.x - px) < 70 && Math.abs(r.y - py) < 16);
            if (!krockar) ritade.push({ x: px, y: py });
            return (
              <button
                key={p.extern_id || p.namn || i}
                type="button"
                className={`kartnal ${p.slag || 'givare'}${p.vald ? ' vald' : ''}`}
                style={{ left: Math.round(px), top: Math.round(py) }}
                title={p.text ? `${p.namn} – ${p.text}` : p.namn}
                data-over={p.slag === 'backen' ? '1' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!drag.current?.rorde && vidKlick) vidKlick(p);
                }}
              >
                {(!krockar || p.vald) && <span className="nalnamn">{p.namn}</span>}
              </button>
            );
          });
        })()}
      </div>

      <div className="kartknappar">
        <button type="button" onClick={() => zooma(1)} disabled={z >= maxZoom} aria-label="Zooma in">+</button>
        <button type="button" onClick={() => zooma(-1)} disabled={z <= minZoom} aria-label="Zooma ut">−</button>
        <button
          type="button"
          onClick={() => sattPassad(false)}
          aria-label="Visa alla punkter"
          title="Visa alla punkter"
        >
          ⌖
        </button>
      </div>

      <div className="kartskala" style={{ width: skala.bredd }}>{skala.text}</div>

      <div className="kartupphov">
        <a href={upphovUrl} target="_blank" rel="noreferrer">{upphov}</a>
      </div>
    </div>
  );
}
