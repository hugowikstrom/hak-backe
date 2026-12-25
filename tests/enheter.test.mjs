// Enhetssidan när den externa källan inte finns.
//
// Feeder ligger utanför huset, och två fall är normala snarare än undantag:
// klubben har ingen väderstation alls, eller stationen svarar inte just nu.
// Båda gav förut `500 Feeder-token saknas (HAK_FEEDER_TOKEN)` rakt ut i
// webbläsaren — en krasch som råkar ha text, med namnet på en miljövariabel i.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-enheter-'));
process.env.HAK_DB = join(katalog, 'enheter.db');
process.env.HAK_PORT = '8489';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';
delete process.env.HAK_FEEDER_TOKEN;

const BAS = 'http://127.0.0.1:8489';
let server;
let db;
let kaka = '';

const anrop = async (metod, stig, kropp) => {
  const r = await fetch(BAS + stig, {
    method: metod,
    headers: { 'content-type': 'application/json', 'x-hak': '1', ...(kaka ? { cookie: kaka } : {}) },
    body: kropp === undefined ? undefined : JSON.stringify(kropp),
  });
  const sc = r.headers.getSetCookie?.() || [];
  if (sc.length) kaka = sc[0].split(';')[0];
  const typ = r.headers.get('content-type') || '';
  return { status: r.status, kropp: typ.includes('json') ? await r.json() : await r.text() };
};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  db.spara('medlem', {
    anvandarnamn: 'jonas', namn: 'Jonas', roll: 'anlaggningsansvarig',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  await anrop('POST', '/api/logga-in', { anvandarnamn: 'jonas', losenord: 'hemligt' });
});

after(() => {
  server?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

test('utan väderstation svarar enhetssidan 503 med ett besked, inte 500', async () => {
  for (const stig of ['/api/enheter', '/api/enheter/feeder-01']) {
    const r = await anrop('GET', stig);
    assert.equal(r.status, 503, `${stig} ska vara otillgänglig, inte trasig`);
    assert.match(r.kropp.fel, /väderstation|svarar inte/i, `${stig}: ${JSON.stringify(r.kropp)}`);
    assert.match(r.kropp.fel, /egen databas/,
      'beskedet ska säga att givarna nedan fortfarande går att lita på');
    // Namnet på en miljövariabel hör inte hemma i ett svar till en webbläsare.
    assert.doesNotMatch(JSON.stringify(r.kropp), /HAK_FEEDER|TOKEN|Bearer/i);
  }
});

test('givarna svarar fastän källan är borta – det är då man behöver dem', async () => {
  // Registret ligger i vår egen databas. Faller enhetssidan ska det inte
  // ta med sig den siffra backen faktiskt styr på.
  const r = await anrop('GET', '/api/givare');
  assert.ok(r.status < 400, `GET /api/givare gav ${r.status}: ${JSON.stringify(r.kropp)}`);
});
