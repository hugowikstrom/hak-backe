// Givare: registret som kopplar en extern IoT-enhet till en punkt i backen,
// och det uppmätta läget som faller ut av det.
//
// Läsning är öppen för medlem — läget i backen är inget att hemlighålla
// för den som ska snölägga. ÄNDRING kräver anläggningsansvarig, och det
// är med flit: att sätta rollen `backen` på en givare är att bestämma
// vilket mätvärde snöläggningens klartecken ska vila på. Det beslutet
// hör till den som ansvarar för anläggningen, inte till den som råkar
// vara inloggad.
import { alla, en, kor, nyttId, uppdatera } from '../db.mjs';
import { plats } from '../vader.mjs';
import { nu } from '../tid.mjs';
import { enheter as feederEnheter } from '../feeder.mjs';
import {
  franVaderpunkt, gallande, gradient, KALLOR, marken, oregistrerade, prognosavvikelse,
  ROLLER, tolkaGivare,
} from '../givare.mjs';
import { stationer } from '../vaderstation.mjs';
import { ettAv, fel, heltal, kravTxt, num, rutt, svar, txt } from '../http.mjs';

const GIVARE_SQL = `
  SELECT g.*, p.namn AS snoplats, p.nummer AS snoplatsnummer
  FROM givare g
  LEFT JOIN snoplats p ON p.id = g.snoplats_id`;

/** Registrerade givare ur databasen, i läsordning: backen först, sedan namn. */
export const registrerade = () =>
  alla(`${GIVARE_SQL} ORDER BY (g.roll='backen') DESC, g.hojd DESC NULLS LAST, g.namn`);

function lasKropp(kropp, { nytt = false } = {}) {
  const data = {};
  if (nytt) {
    data.kalla = ettAv(kropp.kalla, KALLOR, 'Källa') ?? 'feeder';
    data.extern_id = kravTxt(kropp.extern_id, 'Enhetens id', 120);
    data.namn = kravTxt(kropp.namn, 'Namn', 120);
    // En ny givare är ALLTID referens, vad anroparen än skickar. Rollen
    // `backen` sätts i ett eget, synligt steg – se PATCH nedan. Det är
    // skillnaden mellan att upptäcka en låda och att utse den till
    // backens temperaturkälla.
    data.roll = 'referens';
  } else {
    if (kropp.namn !== undefined) data.namn = kravTxt(kropp.namn, 'Namn', 120);
    if (kropp.roll !== undefined) data.roll = ettAv(kropp.roll, ROLLER, 'Roll');
  }
  if (kropp.hojd !== undefined) data.hojd = num(kropp.hojd);
  if (kropp.snoplats_id !== undefined) data.snoplats_id = heltal(kropp.snoplats_id);
  if (kropp.lat !== undefined) data.lat = num(kropp.lat);
  if (kropp.lon !== undefined) data.lon = num(kropp.lon);
  if (kropp.anteckning !== undefined) data.anteckning = txt(kropp.anteckning);
  if (kropp.aktiv !== undefined) data.aktiv = kropp.aktiv ? 1 : 0;

  // En position är två tal eller inget. En ensam latitud pekar ut
  // ekvatorn, och det är värre än att inte veta.
  const harLat = data.lat != null;
  const harLon = data.lon != null;
  if (harLat !== harLon) throw fel(400, 'Ange både latitud och longitud, eller ingen av dem.');
  if (harLat && (data.lat < -90 || data.lat > 90)) throw fel(400, 'Latituden ligger utanför ±90°.');
  if (harLon && (data.lon < -180 || data.lon > 180)) throw fel(400, 'Longituden ligger utanför ±180°.');
  if (data.hojd != null && (data.hojd < -500 || data.hojd > 3000))
    throw fel(400, 'Höjden ser inte ut att vara meter över havet.');
  return data;
}

/**
 * Hela det uppmätta läget: registrerade givare med live-värden, backens
 * gällande våttemperatur, höjdgradienten och de enheter som finns hos
 * källan utan att vara registrerade.
 *
 * Källan får inte kunna fälla svaret. Ligger feeder nere ska registret
 * ändå gå att läsa och ändra — annars kan ingen rätta en felregistrerad
 * givare just när det är som mest angeläget.
 */
export async function uppmatt() {
  const reg = registrerade();
  const backen = plats();

  let kalldata = null;
  let kallfel = null;
  try {
    kalldata = await feederEnheter();
  } catch (e) {
    kallfel = begripligt(e, 'Givarna hos Feeder');
  }

  const perId = new Map((kalldata?.enheter || []).map((e) => [e.device_id, e]));
  const punkter = reg.map((g) =>
    tolkaGivare({ givare: g, enhet: g.kalla === 'feeder' ? perId.get(g.extern_id) || null : null, plats: backen })
  );

  // Backens egen stationsnätverk på vader-servern. Egen källa, samma
  // vägning — se franVaderpunkt() för varför dess punkter får rollen
  // `backen` utan registrering.
  let station = null;
  try {
    station = await stationer();
  } catch (e) {
    station = { fel: begripligt(e, 'Väderstationerna'), punkter: [], ej_med: [] };
  }
  const stationspunkter = (station?.punkter || [])
    .map((p) => franVaderpunkt(p, { plats: backen }))
    .filter(Boolean);

  // ETT läge ur båda källorna. Två separata klartecken på samma sida är
  // samma fel som två klockor som går olika: ingen vet vilken som gäller.
  const alla = [...punkter, ...stationspunkter];
  const lage = gallande(alla);

  return {
    plats: backen,
    uppdaterad: nu(),
    givare: punkter,
    stationer: stationspunkter,
    lage,
    gradient: gradient(lage.punkter),
    mark: marken(lage.punkter),
    oregistrerade: oregistrerade(kalldata?.enheter, reg, 'feeder'),
    kallor: [
      { kalla: 'feeder', namn: 'Feeder', url: kalldata?.kalla ?? null, fel: kallfel, antal: punkter.length },
      { kalla: 'vader', namn: 'Väderstationer', url: station?.kalla ?? null, fel: station?.fel ?? null,
        antal: stationspunkter.length, ej_med: station?.ej_med || [] },
    ],
  };
}

/**
 * Källans fel, sagt så att den som läser sidan kan göra något med det.
 *
 * Förut gick felets råa text ända ut: "Feeder-token saknas
 * (HAK_FEEDER_TOKEN) · vader-servern svarade 401 på /api/sno". Det är
 * rätt upplysning till den som sköter servern och fel till alla andra –
 * namnet på en miljövariabel hör inte hemma på en sida en medlem läser.
 * Originalet hamnar i loggen, där det hör hemma.
 */
function begripligt(e, namn) {
  const ra = String(e?.message || e);
  console.warn(`[givare] ${namn}: ${ra}`);
  if (/saknas/i.test(ra)) return `${namn} är inte anslutna till klubben.`;
  if (/\b(401|403)\b/.test(ra)) return `${namn} släpper inte in Backis just nu. Den som sköter servern behöver förnya nyckeln.`;
  return `${namn} svarar inte just nu.`;
}

export const rutter = [
  rutt('GET', '/api/givare', 'medlem', async ({ res }) => svar(res, 200, await uppmatt())),

  rutt('POST', '/api/givare', 'anlaggningsansvarig', ({ res, kropp }) => {
    const data = lasKropp(kropp, { nytt: true });
    const fanns = en('SELECT id FROM givare WHERE kalla=? AND extern_id=?', data.kalla, data.extern_id);
    if (fanns) throw fel(409, 'Enheten är redan registrerad som givare.');
    const id = nyttId(
      `INSERT INTO givare (kalla, extern_id, namn, roll, hojd, snoplats_id, lat, lon, anteckning)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      data.kalla, data.extern_id, data.namn, data.roll,
      data.hojd ?? null, data.snoplats_id ?? null, data.lat ?? null, data.lon ?? null,
      data.anteckning ?? null
    );
    svar(res, 201, en(`${GIVARE_SQL} WHERE g.id=?`, id));
  }),

  rutt('PATCH', '/api/givare/:id', 'anlaggningsansvarig', ({ res, param, kropp }) => {
    const id = heltal(param.id);
    const g = en('SELECT * FROM givare WHERE id=?', id);
    if (!g) throw fel(404, 'Givaren finns inte.');
    const data = lasKropp(kropp);
    if (!Object.keys(data).length) throw fel(400, 'Inget att ändra.');
    // Att utse en givare till backens temperaturkälla kräver att man vet
    // var den står. Utan höjd går ingen gradient att räkna, och utan
    // position går avståndet till backen inte att visa — då kan ingen se
    // om givaren faktiskt är i backen eller två mil bort.
    if (data.roll === 'backen') {
      const hojd = data.hojd ?? g.hojd;
      if (hojd == null)
        throw fel(400, 'Ange givarens höjd över havet innan den får räknas som backen — gradienten vilar på den.');
    }
    uppdatera('givare', id, data);
    svar(res, 200, en(`${GIVARE_SQL} WHERE g.id=?`, id));
  }),

  rutt('DELETE', '/api/givare/:id', 'anlaggningsansvarig', ({ res, param }) => {
    const id = heltal(param.id);
    if (!en('SELECT id FROM givare WHERE id=?', id)) throw fel(404, 'Givaren finns inte.');
    kor('DELETE FROM givare WHERE id=?', id);
    svar(res, 200, { borttagen: id });
  }),
];

export { prognosavvikelse };
