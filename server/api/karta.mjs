// Kartbrickor genom Backis egen server.
//
// Varför inte låta webbläsaren hämta direkt från OpenStreetMap? Två skäl,
// och båda väger:
//
//   1. INTEGRITET. En bricka hämtad direkt ur klientens webbläsare berättar
//      för en tredje part vilken medlem som tittar på vad och varifrån. Det
//      är klubbens anläggning på kartan, och vilka som tittar på den är
//      ingen annans sak. Går brickan via servern ser OSM en enda
//      maskin — vår.
//
//   2. DRIFT. Brickorna runt backen är ett par hundra stycken och ändras i
//      praktiken aldrig. Cachade på disk fungerar kartan även när nätet i
//      backen är trögt, och vi lägger närapå ingen last på OSM:s frivilliga
//      servrar. Hämtningen sker en gång per bricka, sedan aldrig mer.
//
// Gränserna i karta.mjs är inte pynt: utan dem är den här adressen en öppen
// kartproxy, och den sortens tjänst har vi ingen rätt att driva på någon
// annans bekostnad.
import { createReadStream, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROT } from '../db.mjs';
import { plats } from '../vader.mjs';
import { MAX_Z, MIN_Z, tillaten } from '../karta.mjs';
import { fel, rutt, svar } from '../http.mjs';

const KATALOG = join(ROT, 'data', 'kartbrickor');

/**
 * Brickkällan. Byts via miljön för den som vill köra egen brickserver —
 * {z}/{x}/{y} byts ut. Standardvärdet är OSM:s egna servrar, och
 * villkoren där kräver att vi identifierar oss och inte hämtar i mängd.
 */
const KALLA = () => process.env.HAK_KARTA_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const AGENT = () =>
  process.env.HAK_KARTA_AGENT || 'Backis/1.0 (klubbplattform; +https://backis.nattviken.com)';
/**
 * Hur många brickor servern får ha i luften samtidigt mot källan.
 *
 * Fyra är en artighet mot OSM:s frivilliga servrar, inte en gräns för
 * vad klienten får be om. En karta ber om trettio brickor på en gång
 * och ska få alla trettio — de står bara i kö. Att neka den
 * trettioförsta vore att göra vår hänsyn till OSM till ett hål i
 * användarens karta.
 */
const SAMTIDIGT = 4;
/** Hur länge en bricka får stå i kö innan vi ger upp på den. */
const KOTID_MS = 30_000;

let iLuften = 0;
const kon = [];
/** Pågående hämtningar per bricka, så att tio samtidiga klienter ger en hämtning. */
const pagar = new Map();

/** Väntar på en ledig plats mot källan. Släpper igenom i tur och ordning. */
function taPlats() {
  if (iLuften < SAMTIDIGT) { iLuften++; return Promise.resolve(); }
  return new Promise((los, avsla) => {
    const post = { los, avsla };
    post.timer = setTimeout(() => {
      const i = kon.indexOf(post);
      if (i >= 0) kon.splice(i, 1);
      avsla(fel(504, 'Kartbrickan hann inte hämtas.'));
    }, KOTID_MS);
    kon.push(post);
  });
}

/** Lämnar platsen vidare till den som väntat längst. */
function lamnaPlats() {
  const nasta = kon.shift();
  if (!nasta) { iLuften--; return; }
  clearTimeout(nasta.timer);
  nasta.los(); // platsen går vidare, iLuften står kvar
}

const stig = (z, x, y) => join(KATALOG, String(z), String(x), `${y}.png`);

async function hamtaBricka(z, x, y) {
  const nyckel = `${z}/${x}/${y}`;
  if (pagar.has(nyckel)) return pagar.get(nyckel);

  const uppgift = (async () => {
    await taPlats();
    try {
      const url = KALLA().replace('{z}', z).replace('{x}', x).replace('{y}', y);
      const r = await fetch(url, {
        headers: { 'user-agent': AGENT(), accept: 'image/png,image/*' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw fel(502, `Brickkällan svarade ${r.status}.`);
      const bytes = Buffer.from(await r.arrayBuffer());
      // En tom eller orimligt stor bricka är inte en bricka. 1 MB är
      // rundligt: en PNG-bricka ligger på några kilobyte.
      if (!bytes.length || bytes.length > 1_000_000) throw fel(502, 'Brickkällan gav ett orimligt svar.');
      const mal = stig(z, x, y);
      mkdirSync(join(KATALOG, String(z), String(x)), { recursive: true });
      // Skriv och byt namn, så att en avbruten hämtning inte lämnar en
      // halv bricka i cachen som sedan serveras i evighet.
      const tillfallig = `${mal}.${process.pid}.del`;
      writeFileSync(tillfallig, bytes);
      renameSync(tillfallig, mal);
      return mal;
    } finally {
      lamnaPlats();
      pagar.delete(nyckel);
    }
  })();

  pagar.set(nyckel, uppgift);
  return uppgift;
}

export const rutter = [
  /**
   * En kartbricka. Cachad på disk för alltid — brickorna runt en
   * slalombacke ändras inte, och skulle de göra det tar man bort
   * katalogen.
   */
  rutt('GET', '/api/karta/bricka/:z/:x/:y', 'medlem', async ({ res, param }) => {
    const z = Number(param.z);
    const x = Number(param.x);
    const y = Number(param.y.replace(/\.png$/, ''));
    const kontroll = tillaten(z, x, y, plats());
    if (!kontroll.ok) throw fel(400, kontroll.skal);

    const fil = stig(z, x, y);
    if (!existsSync(fil)) await hamtaBricka(z, x, y);
    if (!existsSync(fil)) throw fel(502, 'Brickan gick inte att hämta.');

    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': statSync(fil).size,
      'cache-control': 'private, max-age=2592000, immutable',
    });
    createReadStream(fil).pipe(res);
  }),

  /** Vad kartan får visa, så att klienten kan sätta sina gränser av samma tal. */
  rutt('GET', '/api/karta', 'medlem', ({ res }) =>
    svar(res, 200, {
      mitt: plats(),
      min_z: MIN_Z,
      max_z: MAX_Z,
      brickor: '/api/karta/bricka/{z}/{x}/{y}.png',
      upphov: '© OpenStreetMap',
      upphov_url: 'https://www.openstreetmap.org/copyright',
    })
  ),
];
