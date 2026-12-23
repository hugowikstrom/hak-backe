// Kortnumret ur en bild: streckkod först, tryckta siffror sedan.
//
// Varför alls, när det finns ett textfält:
//
//   Ett Skidata-nummer är tolv till sexton tecken. Det ska skrivas av med
//   vantar på, i motljus mot snö, med en kö bakom sig. Varje avskrivning
//   är ett tillfälle att skriva fel, och ett felskrivet nummer betyder att
//   NÅGON ANNANS kort laddas – pengarna tas, och den som betalade blir
//   vänd i liften.
//
// Två vägar, i den ordningen:
//
//   zbarimg    – streckkoden eller QR:en, när kortet har en. Det som läses
//                där är exakt, inte gissat.
//   tesseract  – de tryckta siffrorna. En gissning, alltid.
//
// Gissningen får ALDRIG blippa eller ladda av sig själv. Den lämnas som
// förslag, och någon trycker på rätt. Det är hela skillnaden mellan ett
// hjälpmedel och ett system som laddar fel kort.
//
// Det som höjer en gissning till nästan en visshet är uppslagningen: en
// OCR-läsning som matchar ett kort klubben redan känner är rätt kort, även
// när tesseract läst I i stället för 1. Därför jämförs kandidaterna mot
// registret genom en förväxlingsnyckel, och bara när EN enda träff finns.
//
// Bilden sparas aldrig. Den skrivs till en temporärkatalog, läses, och
// katalogen tas bort i samma anrop. Ett foto av ett liftkort hör inte
// hemma på en disk, och det finns ingen fråga någon kan ställa i efterhand
// som motiverar att spara det.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { alla } from './db.mjs';
import { fel } from './http.mjs';
import { normaliseraKod } from './liftkort.mjs';

const kor = promisify(execFile);

const TYPER = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const TAK_BYTE = 8_000_000;

/**
 * Hur många tolkningar som får pågå samtidigt.
 *
 * tesseract är inte gratis. Rutten är öppen, för gästen i liftkön har
 * inget konto, och en öppen rutt som startar processer behöver ett tak som
 * inte går att komma runt genom att byta IP-adress.
 */
const SAMTIDIGT = 2;
let pagar = 0;

/** Finns verktygen på maskinen? Avgörs en gång, inte per bild. */
let verktyg = null;
async function verktygen() {
  if (verktyg) return verktyg;
  const har = async (namn) => {
    try { await kor(namn, ['--version'], { timeout: 4000 }); return true; } catch { return false; }
  };
  verktyg = {
    zbar: await har('zbarimg'),
    tesseract: await har('tesseract'),
    magick: await har('convert'),
  };
  return verktyg;
}

/**
 * Tecken som ett öga skiljer åt och en OCR-motor inte gör.
 *
 * Nyckeln används på BÅDA sidor – kandidaten och det kända kortet – så ett
 * kort som heter E004… jämförs som 3004… mot en läsning som också blir
 * 3004…. Att klasserna slår ihop riktiga hex-siffror gör därför ingen
 * skada, så länge jämförelsen bara accepteras när exakt ett kort träffas.
 */
const FORVAXLING = {
  O: '0', Q: '0', D: '0', U: 'V',
  I: '1', L: '1', J: '1',
  Z: '2', E: '3', A: '4', S: '5', G: '6', C: '6', T: '7', B: '8',
};

export const forvaxlingsnyckel = (v) =>
  normaliseraKod(v).split('').map((c) => FORVAXLING[c] ?? c).join('');

/**
 * Kan strängen alls vara ett kortnummer, när vi får slå upp den?
 *
 * Fyra tecken är samma undre gräns som registreringen har. Taket följer
 * kodfältets fyrtio. Rena ord sållas bort: ett kortnummer har siffror i
 * sig, och "HARNOSAND" tryckt på kortets framsida är inte ett nummer.
 *
 * Generös med flit: den här grinden leder bara till en uppslagning mot
 * registret, och den som matchar ett riktigt kort ÄR ett kortnummer hur
 * kort det än är.
 */
const kanVaraKod = (k) => k.length >= 4 && k.length <= 40 && /[0-9]/.test(k);

/**
 * Ser strängen ut som ett kortnummer, när ingen kan bekräfta den?
 *
 * Strängare, och det är hela poängen. En bild av en mörk vägg gav
 * kandidaterna P5ADSA, S974 och C374 – brus som tesseract hittade i
 * skuggorna, serverat som "tryck på rätt nummer" till någon som står i en
 * liftkö. Ett förslag ur ingenting är värre än inget förslag: det bjuder
 * in till ett tryck, och trycket blir en blipp på ett kort som inte finns.
 *
 * Ett riktigt kortnummer är långt och mestadels siffror. Gäller inte det
 * för en obekräftad läsning får den stå kvar i rå-raderna, där den syns
 * utan att gå att trycka på.
 */
const serUtSomNummer = (k) => {
  if (k.length < 6) return false;
  const siffror = (k.match(/[0-9]/g) || []).length;
  return siffror >= 4 && siffror * 2 >= k.length;
};

/** Bilden, nedskalad och uppkontrasterad så att tesseract har en chans. */
async function forbered(fil, ut, harMagick) {
  if (!harMagick) return fil;
  try {
    await kor('convert', [
      fil,
      '-auto-orient',
      // Ett kortnummer är tryckt litet. Uppskalning till en känd bredd gör
      // läsningen stabil oavsett vilken telefon bilden kom från.
      '-resize', '2000x2000>',
      '-colorspace', 'Gray',
      '-normalize',
      '-sharpen', '0x1',
      ut,
    ], { timeout: 20000 });
    return ut;
  } catch {
    // Går förbehandlingen inte igenom är den rå bilden fortfarande en bild.
    return fil;
  }
}

/** Streckkoderna i bilden. Det som står här är läst, inte gissat. */
async function streckkoder(fil) {
  try {
    const { stdout } = await kor('zbarimg', ['-q', '--raw', fil], { timeout: 20000 });
    return String(stdout).split('\n').map((r) => r.trim()).filter(Boolean);
  } catch (e) {
    // zbarimg svarar 4 när ingen kod hittades. Det är inget fel.
    if (e?.code === 4) return [];
    return [];
  }
}

/** Texten i bilden, en rad per rad. */
async function texten(fil, vitlista) {
  const args = [fil, 'stdout', '--psm', '6', '-l', 'eng'];
  if (vitlista) args.push(`-c`, `tessedit_char_whitelist=${vitlista}`);
  try {
    const { stdout } = await kor('tesseract', args, { timeout: 25000 });
    return String(stdout).split('\n').map((r) => r.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Korten klubben känner, som förväxlingsnycklar.
 *
 * Både den tryckta koden och chippets UID: fotograferar man ett kort som
 * bara är känt genom sitt chip ska det ändå hittas.
 */
function kandaKort() {
  const karta = new Map();
  for (const k of alla('SELECT id, kod, nfc_id FROM skipass')) {
    for (const v of [k.kod, k.nfc_id]) {
      if (!v) continue;
      const nyckel = forvaxlingsnyckel(v);
      if (!karta.has(nyckel)) karta.set(nyckel, new Set());
      karta.get(nyckel).add(k.kod);
    }
  }
  return karta;
}

/**
 * Tolkar en bild och lämnar kandidater, säkraste först.
 *
 *   sakerhet: 'last'  – streckkod. Exakt.
 *             'kand'  – OCR som pekar ut precis ett känt kort.
 *             'gissad'– OCR och inget mer.
 *
 * Ordningen är poängen: den som visar listan ska kunna lita på den första
 * raden och ändå se de andra.
 */
export async function tolkaKortfoto(dataUrl) {
  const m = /^data:([^;]+);base64,(.+)$/s.exec(String(dataUrl || ''));
  if (!m) throw fel(400, 'Bilden måste skickas som data-URL');
  const andelse = TYPER[m[1]];
  if (!andelse) throw fel(400, `Bildformatet ${m[1]} stöds inte`);
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) throw fel(400, 'Tom bild');
  if (bytes.length > TAK_BYTE) throw fel(413, 'Bilden är för stor, minska upplösningen');

  const v = await verktygen();
  if (!v.zbar && !v.tesseract)
    throw fel(503, 'Den här servern kan inte läsa kortnummer ur bilder. Skriv numret för hand.');

  if (pagar >= SAMTIDIGT)
    throw fel(503, 'Flera bilder läses just nu. Försök igen om en stund, eller skriv numret för hand.');
  pagar += 1;

  const katalog = mkdtempSync(join(tmpdir(), 'hak-kortfoto-'));
  try {
    const ra = join(katalog, `kort.${andelse}`);
    writeFileSync(ra, bytes);
    const bearbetad = await forbered(ra, join(katalog, 'kort.png'), v.magick);

    const koder = v.zbar ? await streckkoder(ra) : [];
    // Siffrorna först: de allra flesta kortnummer är rena tal, och en
    // vitlista utan bokstäver tar bort hela förväxlingsproblemet när den
    // gissningen räcker.
    const rader = v.tesseract
      ? [
          ...(await texten(bearbetad, '0123456789')),
          ...(await texten(bearbetad, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ')),
        ]
      : [];

    const kanda = kandaKort();
    const kandidater = [];
    const sedda = new Set();

    const lagg = (ra, sakerhet) => {
      const kod = normaliseraKod(ra);
      if (!kanVaraKod(kod) || sedda.has(kod)) return;
      // En gissning ingen kan bekräfta måste se ut som ett nummer. Läst ur
      // en streckkod eller uppslagen i registret behöver den inte det.
      if (sakerhet === 'gissad' && !serUtSomNummer(kod)) return;
      sedda.add(kod);
      kandidater.push({ kod, sakerhet, kant: kanda.has(forvaxlingsnyckel(kod)) });
    };

    for (const k of koder) lagg(k, 'last');

    // OCR-raderna bryts i ord. Ett kortnummer skrivs ofta i grupper om
    // fyra, och då är varje grupp för kort ensam – därför prövas också
    // raden som helhet, utan mellanrum.
    const ord = [];
    for (const rad of rader) {
      ord.push(rad);
      for (const bit of rad.split(/\s+/)) ord.push(bit);
    }

    for (const o of ord) {
      const kod = normaliseraKod(o);
      if (!kanVaraKod(kod)) continue;
      const traffar = kanda.get(forvaxlingsnyckel(kod));
      // Precis en träff betyder att läsningen pekar ut ett bestämt kort,
      // hur den än stavades. Två träffar betyder att den inte gör det, och
      // då får ingen av dem kalla sig känd.
      if (traffar?.size === 1) lagg([...traffar][0], 'kand');
    }
    for (const o of ord) lagg(o, 'gissad');

    const ordning = { last: 0, kand: 1, gissad: 2 };
    kandidater.sort((a, b) =>
      (ordning[a.sakerhet] - ordning[b.sakerhet]) || (b.kod.length - a.kod.length));

    return {
      kandidater: kandidater.slice(0, 8),
      // Det tesseract faktiskt såg. Hittade inget av det ett kortnummer
      // ska se ut som får den som står med kortet ändå läsa raderna och
      // skriva rätt – det är bättre än ett tomt "nej".
      rader: rader.slice(0, 6).map((r) => r.slice(0, 60)),
      verktyg: { streckkod: v.zbar, text: v.tesseract },
    };
  } finally {
    pagar -= 1;
    rmSync(katalog, { recursive: true, force: true });
  }
}
