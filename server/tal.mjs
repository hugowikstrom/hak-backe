// Tal till text via husets egen STT-router. Ljudet lämnar aldrig maskinen.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROT } from './db.mjs';
import { fel } from './http.mjs';

export const LJUDKATALOG = join(ROT, 'data', 'ljud');

// Husets STT-router, inte en modell direkt: modellvalet är ett val av port,
// och routern håller kön. Adressen sätts med HAK_STT_URL i drift/hak.env.
const URL_STT = process.env.HAK_STT_URL || 'http://127.0.0.1:8084/v1/audio/transcriptions';
const MODELL = process.env.HAK_STT_MODELL || 'kb-sv';

export const talPa = () => !!URL_STT;

/**
 * Lagar radbrytningarna whisper.cpp lämnar efter sig.
 *
 * Avskriften kommer som segment, och segmenten limmas med radbrytning. Den
 * brytningen faller inte alltid mellan två ord: ett uppmätt prov gav
 * "luftfuktigh\net" och "Driv\nstationen" – ord klippta mitt itu. Ett
 * halvt ord är värre än ett felhört, för det går varken att läsa, söka
 * eller tolka, och `jourfraga()` kan inte matcha "jou\nren".
 *
 * Regeln följer av hur Whisper bygger sina tecken: varje nytt ord bär sitt
 * eget inledande mellanslag. Står det bokstav direkt före OCH direkt efter
 * brytningen är det alltså ett ord som delats – då limmas det utan
 * mellanrum. Allt annat är en riktig segmentgräns och blir ett mellanslag.
 *
 * Rader bevaras alltså inte. Ingen av de fyra talvägarna visar sitt
 * transkript som strofer, och den som läser ronden vill ha meningar.
 */
export const laga = (s) =>
  String(s || '')
    .replace(/(\p{L})\n(\p{L})/gu, '$1$2')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

/**
 * Skickar ljudet till routern och får tillbaka ett ordagrant transkript.
 * Faller tillbaka på null – då får idén ligga kvar som ren inspelning.
 */
export async function transkribera(bytes, filnamn = 'ide.webm') {
  try {
    const form = new FormData();
    form.append('file', new Blob([bytes]), filnamn);
    form.append('model', MODELL);
    form.append('language', 'sv');
    form.append('response_format', 'json');
    const svar = await fetch(URL_STT, { method: 'POST', body: form, signal: AbortSignal.timeout(180000) });
    if (!svar.ok) throw new Error(`STT svarade ${svar.status}: ${(await svar.text()).slice(0, 200)}`);
    const data = await svar.json();
    const text = laga(data.text || data.transcript || '');
    return { text: text || null, fel: text ? null : 'Tomt transkript' };
  } catch (e) {
    return { text: null, fel: String(e.message || e) };
  }
}

/**
 * Avskrifter som gjorts i förväg, så att den som talat får se texten
 * innan hen skickar in något.
 *
 * VARFÖR DEN LIGGER PÅ SERVERN. Transkriptet är inlämnarens ordagranna
 * ord, och det är hela poängen med att behålla det: "den här texten
 * ändras aldrig". Hade klienten skickat tillbaka det den fick, hade det
 * varit klientens text och inte mikrofonens — och då är löftet värdelöst.
 * Därför minns servern vad den hörde, och klienten skickar bara
 * filnamnet.
 *
 * Minnet är kort. En avskrift som ingen gjort något av på en halvtimme
 * är övergiven, och då räcker det att ljudfilen ligger kvar.
 */
const avskrifter = new Map();
const AVSKRIFTSTID = 1800000;

const stadaAvskrifter = () => {
  const nu = Date.now();
  for (const [namn, a] of avskrifter)
    if (nu - a.tid > AVSKRIFTSTID) avskrifter.delete(namn);
};

export function minnsAvskrift(filnamn, text) {
  stadaAvskrifter();
  avskrifter.set(filnamn, { text: text || null, tid: Date.now() });
}

/**
 * Avskriften som hör till filnamnet, om servern gjort den själv nyss.
 *
 * Ett okänt filnamn ger null, och det är också spärren: klienten kan
 * aldrig peka ut en godtycklig fil på disken, bara en som den här
 * servern nyss skrivit och minns.
 */
export function hamtaAvskrift(filnamn) {
  stadaAvskrifter();
  const a = avskrifter.get(String(filnamn || ''));
  return a ? { ljudfil: filnamn, text: a.text } : null;
}

/** Filändelsen som hör till en ljudtyp. Whisper bryr sig, disken också. */
const andelsen = (typ) =>
  typ.includes('ogg') ? 'ogg' : typ.includes('mp4') ? 'mp4'
    : typ.includes('mpeg') ? 'mp3' : typ.includes('wav') ? 'wav' : 'webm';

/**
 * Lägger råa ljudbytes på disk och ger filnamnet.
 *
 * Den direkta vägen: klienten skickar ljudet som ljud, och det går rakt
 * vidare till Whisper. Ingen base64, ingen data-URL, ingen tredjedel extra
 * över mobilnätet.
 */
export function sparaBytes(bytes, typ = 'audio/webm') {
  if (!bytes?.length) throw fel(400, 'Tom inspelning');
  if (bytes.length > 25_000_000) throw fel(413, 'Inspelningen är för lång');
  const namn = `${randomBytes(10).toString('hex')}.${andelsen(String(typ))}`;
  mkdirSync(LJUDKATALOG, { recursive: true });
  writeFileSync(join(LJUDKATALOG, namn), bytes);
  return { namn, bytes };
}

/**
 * Tar emot en inspelning som data-URL och lägger den på disk.
 *
 * Den äldre vägen, kvar för idélådan och driftjournalen. Nya klienter ska
 * skicka ljudet som ljud – se `sparaBytes`.
 */
export function sparaLjud(dataUrl) {
  const m = /^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/is.exec(String(dataUrl || ''));
  if (!m) throw fel(400, 'Ljudet måste skickas som data-URL');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) throw fel(400, 'Tom inspelning');
  if (bytes.length > 25_000_000) throw fel(413, 'Inspelningen är för lång');
  return sparaBytes(bytes, m[1]);
}
