// Avskriften som går att läsa innan idén skickas.
//
// Poängen med att behålla ett transkript är att det är inlämnarens
// ordagranna ord: "den här texten ändras aldrig". Löftet håller bara om
// texten kommer från mikrofonen och inte från klienten — därför provas
// just det: servern minns vad den hörde, och klienten skickar bara ett
// filnamn.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-avskrift-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8496';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';
// Stubbad tal-till-text. Säger alltid samma sak, så att provet kan skilja
// på vad mikrofonen hörde och vad klienten påstår.
process.env.HAK_STT_URL = 'http://127.0.0.1:8492/v1/audio/transcriptions';

const HORT = 'Det borde gå att boka ett pass direkt i rutnätet';
const BAS = 'http://127.0.0.1:8496';
// Ett kort stycke tystnad räcker: stubben bryr sig inte om innehållet.
const LJUD = `data:audio/webm;base64,${Buffer.alloc(64, 7).toString('base64')}`;

let server;
let stt;
let db;
let kaka = null;

const anrop = async (metod, stig, kropp) => {
  const r = await fetch(BAS + stig, {
    method: metod,
    headers: { 'content-type': 'application/json', 'x-hak': '1', ...(kaka ? { cookie: kaka } : {}) },
    body: kropp === undefined ? undefined : JSON.stringify(kropp),
  });
  const typ = r.headers.get('content-type') || '';
  return { status: r.status, kropp: typ.includes('json') ? await r.json() : await r.text() };
};

const ok = async (metod, stig, kropp) => {
  const r = await anrop(metod, stig, kropp);
  assert.ok(r.status < 400, `${metod} ${stig} gav ${r.status}: ${JSON.stringify(r.kropp)}`);
  return r.kropp;
};

before(async () => {
  stt = createServer((req, res) => {
    // Begäran läses klart innan svaret skickas, annars hinner klienten
    // få ECONNRESET medan den fortfarande skriver kroppen.
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: HORT }));
    });
  });
  await new Promise((klar) => stt.listen(8492, '127.0.0.1', klar));

  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  db.spara('medlem', {
    anvandarnamn: 'talare', namn: 'Tove Talare', roll: 'medlem',
    losenordshash: hasha('hemligt123'), kompetens: '[]',
  });

  const r = await fetch(`${BAS}/api/logga-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hak': '1' },
    body: JSON.stringify({ anvandarnamn: 'talare', losenord: 'hemligt123' }),
  });
  kaka = (r.headers.getSetCookie?.() || [])[0].split(';')[0];
});

after(() => {
  server?.close();
  stt?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

test('inspelningen skrivs av innan något lämnas in', async () => {
  const d = await ok('POST', '/api/ideer/avskrift', { ljud: LJUD, sekunder: 4 });
  assert.equal(d.text, HORT, 'man får se vad mikrofonen hörde');
  assert.ok(d.ljudfil, 'och ljudet ligger kvar');
  assert.equal(d.fel, null);
});

test('transkriptet kommer från servern, inte från klienten', async () => {
  const a = await ok('POST', '/api/ideer/avskrift', { ljud: LJUD });

  // Klienten skickar en rättad text OCH försöker skriva om det ordagranna.
  const i = await ok('POST', '/api/ideer', {
    text: 'Det borde gå att boka ett pass direkt i rutnätet.',
    transkript: 'något helt annat som jag aldrig sagt',
    ljudfil: a.ljudfil,
    sida: 'Bemanning',
  });

  assert.equal(i.transkript, HORT, 'det ordagranna är vad mikrofonen hörde');
  assert.equal(i.ljudfil, a.ljudfil, 'och inspelningen hänger med');
  assert.equal(i.text, 'Det borde gå att boka ett pass direkt i rutnätet.', 'den rättade texten är inlämnarens');
  assert.equal(i.sida, 'Bemanning', 'sidan följer med, så ingen behöver gissa');
});

test('ett påhittat filnamn ger varken ljud eller transkript', async () => {
  for (const pahittat of ['finns-inte.webm', '../../drift/hak.env', '/etc/passwd']) {
    // eslint-disable-next-line no-await-in-loop
    const i = await ok('POST', '/api/ideer', { text: 'Skriven idé', ljudfil: pahittat });
    assert.equal(i.ljudfil, null, `${pahittat} pekade inte ut någon fil`);
    assert.equal(i.transkript, null, `${pahittat} gav inget transkript`);
  }
});

test('en idé utan både text och ljud avvisas fortfarande', async () => {
  const r = await anrop('POST', '/api/ideer', { ljudfil: 'finns-inte.webm' });
  assert.equal(r.status, 400);
});

test('den gamla vägen med ljudet i inlämningen fungerar som förut', async () => {
  const i = await ok('POST', '/api/ideer', { text: 'Gammal väg', ljud: LJUD });
  assert.equal(i.transkript, HORT);
  assert.ok(i.ljudfil);
});
