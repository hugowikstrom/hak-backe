// Utvecklaruppdraget och det tvingade lösenordsbytet.
//
// Två saker som båda handlar om vem ett konto tillhör. Utvecklaren ska
// kunna ta hand om en idé hela vägen utan att vara administratör för
// allt annat — och ett konto vars lösenord någon annan satt ska inte
// kunna göra någonting alls förrän det är bytt.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-utv-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8493';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';
process.env.HAK_STT_URL = 'http://127.0.0.1:1/omojlig';

// Stubbad backlog, så att provet aldrig skriver i den riktiga.
const stubb = join(katalog, 'backlog-stubb.sh');
writeFileSync(
  stubb,
  `#!/bin/sh
if [ "$1" = "project" ]; then echo '{"projects":[{"alias":"inbox","name":"Inkorg"}]}'; exit 0; fi
echo '{"id":"01TEST","seq":7,"project":{"alias":"inbox"},"title":"stub"}'
`
);
chmodSync(stubb, 0o755);
process.env.HAK_BACKLOG = stubb;

const BAS = 'http://127.0.0.1:8493';
let server;
let db;
const kakor = {};
let aktiv = null;

const anrop = async (metod, stig, kropp) => {
  const r = await fetch(BAS + stig, {
    method: metod,
    headers: {
      'content-type': 'application/json',
      'x-hak': '1',
      ...(aktiv && kakor[aktiv] ? { cookie: kakor[aktiv] } : {}),
    },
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

const loggaIn = async (anvandarnamn, losenord = 'hemligt123') => {
  const r = await fetch(`${BAS}/api/logga-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hak': '1' },
    body: JSON.stringify({ anvandarnamn, losenord }),
  });
  assert.equal(r.status, 200, `inloggning ${anvandarnamn} gav ${r.status}`);
  kakor[anvandarnamn] = (r.headers.getSetCookie?.() || [])[0].split(';')[0];
  aktiv = anvandarnamn;
  return r.json();
};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const konto = (anvandarnamn, namn, roll, extra = {}) =>
    db.spara('medlem', {
      anvandarnamn, namn, roll, losenordshash: hasha('hemligt123'), kompetens: '[]', ...extra,
    });

  const dev = konto('dev', 'Dev Devsson', 'medlem');
  db.spara('uppdrag', { medlem_id: dev, slag: 'utvecklare' });
  konto('vanlig', 'Vanlig Medlem', 'medlem');
  konto('chefen', 'Alla Admin', 'admin');
  konto('lanad', 'Lånad Lånsson', 'medlem', { byt_losen: 1 });
  konto('backeansvarig', 'Backe Ansvarig', 'backansvarig');
});

after(() => {
  server?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

test('utvecklaren exekverar en idé, den vanliga medlemmen får inte', async () => {
  await loggaIn('vanlig');
  const ide = await ok('POST', '/api/ideer', { rubrik: 'Snödjup i appen', text: 'Vore bra.' });
  assert.equal(ide.status, 'ny');
  assert.equal(ide.backlog_ref, null, 'inget hamnar i backlog av sig självt');

  const nekad = await anrop('POST', `/api/ideer/${ide.id}/backlog`, {});
  assert.equal(nekad.status, 403, 'den som lämnade idén beställer inte arbetet');

  await loggaIn('dev');
  const skickad = await ok('POST', `/api/ideer/${ide.id}/backlog`, { projekt: 'inbox' });
  assert.equal(skickad.status, 'skickad');
  assert.equal(skickad.backlog_ref, 'inbox-7');
  assert.equal(skickad.skickad_av, 'Dev Devsson');
});

test('utvecklaren ändrar en annans idé, men backansvarig får inte exekvera', async () => {
  await loggaIn('vanlig');
  const ide = await ok('POST', '/api/ideer', { rubrik: 'Kortare ronder', text: 'Tar för lång tid.' });

  // Backansvarig har bemanning och får därför granska — men inte beställa.
  await loggaIn('backeansvarig');
  const granskad = await ok('PUT', `/api/ideer/${ide.id}`, { status: 'granskad', anteckning: 'Tittar på det.' });
  assert.equal(granskad.status, 'granskad');
  const nekad = await anrop('POST', `/api/ideer/${ide.id}/backlog`, { projekt: 'inbox' });
  assert.equal(nekad.status, 403, 'bemanningsbehörighet beställer inte arbete');

  await loggaIn('dev');
  const rattad = await ok('PUT', `/api/ideer/${ide.id}`, { rubrik: 'Ronderna tar för lång tid' });
  assert.equal(rattad.rubrik, 'Ronderna tar för lång tid');
});

test('utvecklaruppdraget ger idéerna och ingenting annat', async () => {
  await loggaIn('dev');
  const jag = await ok('GET', '/api/jag');
  assert.ok(jag.medlem.behorigheter.includes('utveckling'), 'behörigheten finns');
  assert.ok(!jag.medlem.behorigheter.includes('medlemsregister'), 'matrikeln gör den inte');
  assert.ok(!jag.medlem.behorigheter.includes('ekonomi'), 'kassan gör den inte');

  const register = await anrop('POST', '/api/medlemmar', { anvandarnamn: 'ny', namn: 'Ny Person' });
  assert.equal(register.status, 403, 'utvecklaren skapar inga konton');
});

/**
 * Det tvingade bytet.
 *
 * Spärren sitter i servern och inte bara i klienten, för annars betyder
 * den ingenting: ett konto vars lösenord står i ett driftdokument ska
 * inte kunna beställa arbete eller kvittera en lift förrän någon valt
 * ett eget.
 */
test('ett lånat konto får läsa men inte ändra', async () => {
  const d = await loggaIn('lanad');
  assert.equal(d.medlem.byt_losen, true, 'klienten får veta att bytet väntar');

  const las = await anrop('GET', '/api/ideer');
  assert.equal(las.status, 200, 'läsning släpps igenom — man ska se vad man kommit till');

  const skriv = await anrop('POST', '/api/ideer', { text: 'Något jag vill' });
  assert.equal(skriv.status, 403);
  assert.match(skriv.kropp.fel, /Byt lösenord först/);
});

test('bytet släpper låset, och ett byte som inte byter något räknas inte', async () => {
  await loggaIn('lanad');

  const kort = await anrop('POST', '/api/jag/losenord', { gammalt: 'hemligt123', nytt: 'kort' });
  assert.equal(kort.status, 400);
  assert.match(kort.kropp.fel, /åtta tecken/);

  const samma = await anrop('POST', '/api/jag/losenord', { gammalt: 'hemligt123', nytt: 'hemligt123' });
  assert.equal(samma.status, 400, 'samma lösenord igen är inget byte');

  const bytt = await ok('POST', '/api/jag/losenord', { gammalt: 'hemligt123', nytt: 'mitt-eget-ord' });
  assert.equal(bytt.ok, true);

  // Sessionerna slängs vid bytet, så det är en ny inloggning som gäller.
  const d = await loggaIn('lanad', 'mitt-eget-ord');
  assert.equal(d.medlem.byt_losen, false, 'låset är borta');
  const skriv = await ok('POST', '/api/ideer', { text: 'Nu går det.' });
  assert.ok(skriv.id, 'och skrivningen går igenom');
});

test('den som får ett lösenord av någon annan måste byta det', async () => {
  await loggaIn('chefen');
  const ny = await ok('POST', '/api/medlemmar', {
    anvandarnamn: 'nykomling', namn: 'Ny Komling', losenord: 'satt-av-chefen',
  });
  assert.equal(ny.byt_losen, true, 'ett konto någon annan öppnat är lånat');

  // Och samma sak när backansvarig hjälper någon som glömt sitt.
  const hjalpt = await ok('PUT', `/api/medlemmar/${ny.id}`, { losenord: 'nytt-av-chefen' });
  assert.equal(hjalpt.byt_losen, true, 'hjälpen lämnar ett lånat lösenord efter sig');
});

/**
 * Rapporten och svaret.
 *
 * Den som talar in en idé i liften hör annars aldrig av systemet igen.
 * Idén försvinner in i en backlog, något byggs kanske, och nästa gång
 * hen ser appen är den förändrad utan att någon sagt att det var hens
 * förtjänst — eller oförändrad utan att någon sagt varför. Båda
 * tystnaderna lär folk att det inte är lönt att lämna en idé.
 */
test('varje idé får en rapport, och inlämnaren svarar på den', async () => {
  await loggaIn('vanlig');
  const ide = await ok('POST', '/api/ideer', { rubrik: 'Snödjup på startsidan', text: 'Vill se det direkt.' });

  // Ingen rapport finns än, så det går inte att svara.
  const forTidigt = await anrop('POST', `/api/ideer/${ide.id}/svar`, { ok: true });
  assert.equal(forTidigt.status, 409);

  await loggaIn('dev');
  const byggd = await ok('POST', `/api/ideer/${ide.id}/backlog`, { projekt: 'inbox', utforare: 'codex' });
  assert.equal(byggd.utforare, 'codex', 'utföraren står på idén');

  const rapporterad = await ok('POST', `/api/ideer/${ide.id}/rapport`, {
    text: 'Snödjupet står nu överst på startsidan, uppdaterat varje timme.',
  });
  assert.equal(rapporterad.status, 'levererad');
  assert.equal(rapporterad.rapport_av, 'Dev Devsson');

  // Utvecklaren svarar inte åt någon annan i onödan – men en utomstående
  // medlem får inte svara alls.
  await loggaIn('backeansvarig');
  const obehorig = await anrop('POST', `/api/ideer/${ide.id}/svar`, { ok: true });
  assert.equal(obehorig.status, 403, 'bara inlämnaren eller en utvecklare svarar');

  // Inlämnaren tycker att det blev fel.
  await loggaIn('vanlig');
  const tomt = await anrop('POST', `/api/ideer/${ide.id}/svar`, { ok: false });
  assert.equal(tomt.status, 400, 'ett gör om utan motivering är ingen hjälp för någon');

  const omgjord = await ok('POST', `/api/ideer/${ide.id}/svar`, {
    ok: false, text: 'Jag menade i mobilappen, inte på webben.',
  });
  assert.equal(omgjord.status, 'gor_om');
  assert.equal(omgjord.rundor, 1);
  assert.equal(omgjord.backlog_ref, null, 'idén går att exekvera på nytt');

  // Andra varvet: utvecklaren bygger om och rapporterar igen.
  await loggaIn('dev');
  await ok('POST', `/api/ideer/${ide.id}/backlog`, { projekt: 'inbox' });
  const igen = await ok('POST', `/api/ideer/${ide.id}/rapport`, { text: 'Nu i mobilappen också.' });
  assert.equal(igen.status, 'levererad');
  assert.equal(igen.svar, null, 'förra varvets dom står inte kvar över den nya rapporten');

  await loggaIn('vanlig');
  const klar = await ok('POST', `/api/ideer/${ide.id}/svar`, { ok: true });
  assert.equal(klar.status, 'godkand');
  assert.equal(klar.rundor, 1, 'det tog två varv, och det syns');
});

test('den som inte byggt rapporterar inte', async () => {
  await loggaIn('vanlig');
  const ide = await ok('POST', '/api/ideer', { text: 'Något annat.' });
  const nekad = await anrop('POST', `/api/ideer/${ide.id}/rapport`, { text: 'Fixat!' });
  assert.equal(nekad.status, 403);
});
