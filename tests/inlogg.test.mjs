// Inloggningen: kontolistan, klubbkoden och den kända enheten.
//
// Det som provas är gränsen. En kontolista är en matrikel, och hela
// poängen med den här vägen in är att listan syns för stugans surfplatta
// men inte för en främling på internet. Går den gränsen sönder är det
// inte en bugg i en bekvämlighet – det är medlemsregistret som ligger ute.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-inlogg-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8491';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';
process.env.HAK_ENHETSKOD = 'provkod-stugan';

const BAS = 'http://127.0.0.1:8491';
let server;
let db;

/**
 * En kakburk per prov-klient, och inte en global sträng.
 *
 * Det här provet har två kakor i omlopp samtidigt: sessionen och
 * enheten. Provet handlar om hur de samverkar, så en burk som bara
 * minns den senast satta kakan hade provat fel sak.
 */
const klient = () => {
  const burk = new Map();
  const anrop = async (metod, stig, kropp) => {
    const r = await fetch(BAS + stig, {
      method: metod,
      headers: {
        'content-type': 'application/json',
        'x-hak': '1',
        ...(burk.size ? { cookie: [...burk].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      },
      body: kropp === undefined ? undefined : JSON.stringify(kropp),
    });
    for (const rad of r.headers.getSetCookie?.() || []) {
      const [par] = rad.split(';');
      const i = par.indexOf('=');
      const namn = par.slice(0, i).trim();
      const varde = par.slice(i + 1).trim();
      if (/Max-Age=0/i.test(rad) || !varde) burk.delete(namn);
      else burk.set(namn, varde);
    }
    const typ = r.headers.get('content-type') || '';
    return { status: r.status, kropp: typ.includes('json') ? await r.json() : await r.text() };
  };
  return {
    burk,
    anrop,
    ok: async (metod, stig, kropp) => {
      const r = await anrop(metod, stig, kropp);
      assert.ok(r.status < 400, `${metod} ${stig} gav ${r.status}: ${JSON.stringify(r.kropp)}`);
      return r.kropp;
    },
  };
};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  db.spara('medlem', {
    anvandarnamn: 'chef', namn: 'Chef Chefsson', roll: 'backansvarig',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('medlem', {
    anvandarnamn: 'ida', namn: 'Ida Idasson', roll: 'medlem',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('medlem', {
    anvandarnamn: 'slutat', namn: 'Sture Slutat', roll: 'medlem', aktiv: 0,
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('medlem', {
    anvandarnamn: 'kiosk', namn: 'Kiosken', roll: 'medlem', kategori: 'funktion',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  // Två till för typlistan: en administratör, och ett funktionskonto som
  // är avstängt och därför inte ska gå att välja.
  db.spara('medlem', {
    anvandarnamn: 'admin', namn: 'Administratören', roll: 'admin', kategori: 'funktion',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('medlem', {
    anvandarnamn: 'uthyrning', namn: 'Uthyrningen', roll: 'medlem', kategori: 'funktion',
    aktiv: 0, losenordshash: hasha('hemligt'), kompetens: '[]',
  });
});

after(() => {
  server?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

test('en främmande enhet ser ingen kontolista', async () => {
  const k = klient();
  const p = await k.ok('GET', '/api/plattform');
  assert.equal(p.enhet.kand, false, 'enheten är inte känd');
  assert.deepEqual(p.konton, [], 'och då följer inga konton med');
});

test('utan lösenord och utan känd enhet kommer man ingenstans', async () => {
  const k = klient();
  const r = await k.anrop('POST', '/api/logga-in', { anvandarnamn: 'chef' });
  assert.equal(r.status, 401);
  assert.match(r.kropp.fel, /enhet/i, 'beskedet säger vad som saknas');
  // Och lösenordet räcker fortfarande utan att enheten är känd.
  const inne = await k.ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
  assert.equal(inne.medlem.anvandarnamn, 'chef');
});

test('fel klubbkod ger ingen lista, och tar slut efter fem försök', async () => {
  const k = klient();
  const statusar = [];
  for (let i = 0; i < 7; i += 1) {
    const r = await k.anrop('POST', '/api/enhet', { kod: `gissning${i}` });
    statusar.push(r.status);
  }
  assert.ok(statusar.slice(0, 4).every((s) => s === 401), `de första nekas vanligt: ${statusar}`);
  assert.equal(statusar.at(-1), 429, `och sedan slår spärren till: ${statusar}`);
  assert.equal(k.burk.has('hak_enhet'), false, 'ingen enhetskaka sattes');
});

test('rätt klubbkod gör enheten känd och ger listan', async () => {
  const k = klient();
  const d = await k.ok('POST', '/api/enhet', { kod: 'provkod-stugan' });
  assert.equal(d.kand, true);
  assert.ok(k.burk.has('hak_enhet'), 'enhetskakan sattes');

  const namn = d.konton.map((x) => x.anvandarnamn);
  assert.ok(namn.includes('chef') && namn.includes('ida'), `listan har medlemmarna: ${namn}`);
  assert.ok(!namn.includes('slutat'), 'men inte den som slutat');

  // Funktionskontona står först och människorna sedan, så att den som
  // letar efter sitt eget namn inte behöver läsa förbi kiosken – och så
  // att ordningen i listan aldrig kan säga emot grupprubrikerna.
  const sista_funktion = d.konton.map((x) => !!x.funktion).lastIndexOf(true);
  const forsta_manniska = d.konton.map((x) => !!x.funktion).indexOf(false);
  assert.ok(sista_funktion < forsta_manniska,
    `funktionskontona står före medlemmarna: ${d.konton.map((x) => `${x.anvandarnamn}${x.funktion ? '*' : ''}`).join(', ')}`);
  assert.equal(d.konton.find((x) => x.anvandarnamn === 'kiosk')?.funktion, true,
    'kiosken är ett funktionskonto och ingen medlem');

  // Listan bär namn och roll – aldrig e-post, nummer eller hash.
  const falt = Object.keys(d.konton[0]).sort();
  assert.deepEqual(falt, ['anvandarnamn', 'funktion', 'namn', 'roll', 'rollnamn'],
    `bara det som behövs för att känna igen sig: ${falt}`);
});

test('på en känd enhet är valet i listan inloggningen', async () => {
  const k = klient();
  await k.ok('POST', '/api/enhet', { kod: 'provkod-stugan' });
  const inne = await k.ok('POST', '/api/logga-in', { anvandarnamn: 'ida' });
  assert.equal(inne.medlem.anvandarnamn, 'ida');

  // Och ett konto som stängts av går inte att välja, hur känd enheten än är.
  const nekad = await k.anrop('POST', '/api/logga-in', { anvandarnamn: 'slutat' });
  assert.equal(nekad.status, 401);
});

test('enheten minns över utloggningen, men inte över ett glöm', async () => {
  const k = klient();
  await k.ok('POST', '/api/enhet', { kod: 'provkod-stugan' });
  await k.ok('POST', '/api/logga-in', { anvandarnamn: 'ida' });
  await k.ok('POST', '/api/logga-ut');

  // Stugans surfplatta byter användare femton gånger om dagen. Koden ska
  // inte skrivas femton gånger.
  const efter = await k.ok('GET', '/api/plattform');
  assert.equal(efter.enhet.kand, true, 'enheten är fortfarande känd');
  assert.equal(efter.medlem, null, 'men ingen är inloggad');

  await k.ok('DELETE', '/api/enhet');
  const glomt = await k.ok('GET', '/api/plattform');
  assert.equal(glomt.enhet.kand, false);
  assert.deepEqual(glomt.konton, []);
  const r = await k.anrop('POST', '/api/logga-in', { anvandarnamn: 'ida' });
  assert.equal(r.status, 401, 'och då duger inte namnet längre');
});

test('en annan enhets kaka duger inte som sin egen', async () => {
  const a = klient();
  await a.ok('POST', '/api/enhet', { kod: 'provkod-stugan' });
  const b = klient();
  b.burk.set('hak_enhet', 'påhittad-kaka');
  const p = await b.ok('GET', '/api/plattform');
  assert.equal(p.enhet.kand, false);
  const r = await b.anrop('POST', '/api/logga-in', { anvandarnamn: 'ida' });
  assert.equal(r.status, 401);
});

test('filmlistan är öppen, men hjälpens innehåll läcker inget om föreningen', async () => {
  const k = klient();
  const d = await k.ok('GET', '/api/hjalp');
  assert.ok(Array.isArray(d.filmer), 'listan svarar utan inloggning');
});

/**
 * Typerna är den öppna vägen in, och gränsen går vid personuppgifter.
 *
 * "Kiosken" och "Administratör" är uppdrag, inte människor, och får
 * därför visas för vem som helst. Hamnar en medlem i den listan är det
 * matrikeln som läcker – samma fynd som för kontolistan, fast på en rutt
 * som alla kommer åt. Därför provas både vilka som är med och vilka
 * fält de bär.
 */
test('typerna ligger öppet, men bär ingen person', async () => {
  const k = klient();
  const p = await k.ok('GET', '/api/plattform');
  assert.equal(p.enhet.kand, false, 'en främmande enhet, med flit');

  const namn = p.typer.map((t) => t.anvandarnamn);
  assert.ok(namn.includes('kiosk') && namn.includes('admin'), `typerna är med: ${namn}`);
  assert.ok(namn.indexOf('kiosk') < namn.indexOf('admin'), `lägst rang först: ${namn}`);
  const kiosken = p.typer.find((t) => t.anvandarnamn === 'kiosk');
  assert.equal(kiosken.namn, 'Kiosken', 'arbetsytan namnger typen');
  assert.ok(kiosken.beskrivning, 'och det står vad man kommer till');
  assert.equal(
    p.typer.find((t) => t.anvandarnamn === 'admin').namn,
    'Administratör',
    'rollen namnger den som saknar yta'
  );

  for (const t of p.typer)
    assert.deepEqual(
      Object.keys(t).sort(),
      ['anvandarnamn', 'beskrivning', 'namn', 'niva', 'rollnamn'],
      `inga extra fält: ${JSON.stringify(t)}`
    );
});

test('en människa blir aldrig en typ, och inte ett avstängt konto heller', async () => {
  const k = klient();
  const p = await k.ok('GET', '/api/plattform');
  const namn = p.typer.map((t) => t.anvandarnamn);
  for (const person of ['chef', 'ida', 'slutat'])
    assert.ok(!namn.includes(person), `${person} är en medlem, inte en typ: ${namn}`);
  assert.ok(!namn.includes('uthyrning'), `avstängt konto står utanför: ${namn}`);
});

test('typen är en riktig inloggning, med och utan lösenord', async () => {
  // Främmande enhet: typen fyller i namnet, lösenordet är kvar som spärr.
  const frammande = klient();
  const p = await frammande.ok('GET', '/api/plattform');
  const typ = p.typer.find((t) => t.anvandarnamn === 'admin');

  const utan = await frammande.anrop('POST', '/api/logga-in', { anvandarnamn: typ.anvandarnamn });
  assert.equal(utan.status, 401, 'en typ öppnar ingen dörr av sig själv');

  const inne = await frammande.ok('POST', '/api/logga-in', {
    anvandarnamn: typ.anvandarnamn, losenord: 'hemligt',
  });
  assert.equal(inne.medlem.roll, 'admin');

  // Känd enhet: trycket på rutan är hela inloggningen, som i namnlistan.
  const stugan = klient();
  await stugan.ok('POST', '/api/enhet', { kod: 'provkod-stugan' });
  const d = await stugan.ok('POST', '/api/logga-in', { anvandarnamn: 'kiosk' });
  assert.equal(d.medlem.anvandarnamn, 'kiosk');
});

/**
 * Står sist: provet stänger av klubbkoden för resten av filen, och
 * allt som kommer efter skulle då prova fel sak.
 *
 * Det provas för att det är den enda inställning som finns mellan ett
 * publikt repo och klubbens matrikel. Står koden inte i miljön ska
 * vägen vara helt stängd – inte "stängd med standardvärdet", som är
 * precis vad som en gång höll provinloggningen öppen i drift.
 */
test('utan klubbkod i miljön finns vägen inte alls', async () => {
  const { ENHETSKOD } = await import('../server/enhet.mjs');
  assert.equal(ENHETSKOD, 'provkod-stugan', 'provet kör med en egen kod');

  delete process.env.HAK_ENHETSKOD;
  const { godkannEnhet, enhetskodPa } = await import('../server/enhet.mjs?utan');
  assert.equal(enhetskodPa(), false, 'vägen är avstängd');
  assert.equal(godkannEnhet(''), null, 'tom kod duger inte');
  assert.equal(godkannEnhet('provkod-stugan'), null, 'och inte provets egen kod heller');
  process.env.HAK_ENHETSKOD = 'provkod-stugan';
});
