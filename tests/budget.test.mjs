// Budget mot utfall: ligger vi i fas?
//
// Det som provas är de tre saker som gör jämförelsen användbar: att
// posten hänger på ett konto och inte på en text, att utfallet jämförs
// mot årets gång och inte bara mot helårssiffran, och att en fastställd
// budget inte går att skriva om.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-budget-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8485';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const BAS = 'http://127.0.0.1:8485';
let server;
let db;
let bokforing;

const skapaKlient = () => {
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
  return {
    anrop,
    ok: async (metod, stig, kropp) => {
      const r = await anrop(metod, stig, kropp);
      assert.ok(r.status < 400, `${metod} ${stig} gav ${r.status}: ${JSON.stringify(r.kropp)}`);
      return r.kropp;
    },
    loggaIn: (anvandarnamn) => anrop('POST', '/api/logga-in', { anvandarnamn, losenord: 'hemligt' }),
  };
};

// Ett FÖRFLUTET år, och fast: "hur stor del har gått" blir då ett känt
// tal, och ett prov som bokför på dagens datum kan inte läcka in i den
// här periodens utfall. Första versionen använde innevarande år och fick
// fem tusenlappar extra ur ett helt annat prov.
const AR = 2021;
const FRAN = `${AR}-01-01`;
const TILL = `${AR}-12-31`;

let kassor;
let vera;
const ID = {};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  bokforing = await import('../server/bokforing.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const { spara } = db;

  const medlem = (anvandarnamn, namn, roll = 'medlem') =>
    spara('medlem', {
      anvandarnamn, namn, roll, epost: `${anvandarnamn}@test`,
      losenordshash: hasha('hemligt'), kompetens: '[]',
    });
  ID.karin = medlem('karin', 'Karin Kassör');
  ID.vera = medlem('vera', 'Vera Vanlig');
  spara('uppdrag', { medlem_id: ID.karin, slag: 'kassor', fran: `${AR}-01-01` });

  // Kontoplanen finns redan i grunddatat. De konton proven behöver läggs
  // bara till om de saknas, och deras slag säkerställs – jämförelsen
  // vilar på att kontot vet om det är intäkt eller kostnad.
  const { kor } = db;
  for (const [nummer, namn, slag] of [
    ['1930', 'Bankkonto', 'tillgang'],
    ['3001', 'Liftkort', 'intakt'],
    ['3002', 'Kioskförsäljning', 'intakt'],
    ['3890', 'Bidrag', 'intakt'],
    ['5020', 'El', 'kostnad'],
    ['5410', 'Förbrukningsmaterial', 'kostnad'],
    ['6570', 'Bankkostnader', 'kostnad'],
  ]) {
    kor('INSERT OR IGNORE INTO konto (nummer, namn, slag) VALUES (?, ?, ?)', nummer, namn, slag);
    kor('UPDATE konto SET slag=? WHERE nummer=?', slag, nummer);
  }

  kassor = skapaKlient();
  vera = skapaKlient();
  await kassor.loggaIn('karin');
  await vera.loggaIn('vera');
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

/** Bokför en affär rakt, utan att gå via en modul. */
const bokfor = (datum, konto, ore, slag) =>
  bokforing.bokfor({
    serie: 'D', datum, beskrivning: `prov ${konto}`,
    rader: slag === 'intakt'
      ? [{ konto: '1930', debet_ore: ore }, { konto, kredit_ore: ore }]
      : [{ konto, debet_ore: ore }, { konto: '1930', kredit_ore: ore }],
  });

// ---------------------------------------------------------------------------
// Vem som får se
// ---------------------------------------------------------------------------

test('budgeten är kassörens, inte allas', async () => {
  const r = await vera.anrop('GET', '/api/budget');
  assert.equal(r.status, 403);
  const k = await kassor.ok('GET', '/api/budget');
  assert.deepEqual(k.budgetar, []);
  assert.ok(k.konton.length, 'kontoplanen följer med, så att posterna går att välja');
});

// ---------------------------------------------------------------------------
// Posterna hänger på konton
// ---------------------------------------------------------------------------

test('en budget läggs på intäkts- och kostnadskonton, inte på banken', async () => {
  const b = await kassor.ok('POST', '/api/budget', {
    beteckning: String(AR), fran: FRAN, till: TILL,
  });
  ID.budget = b.id;
  assert.equal(b.status, 'utkast');
  assert.deepEqual(b.poster, []);

  const nej = await kassor.anrop('POST', `/api/budget/${b.id}/poster`, {
    konto: '1930', belopp_ore: 10000,
  });
  assert.equal(nej.status, 400);
  assert.match(nej.kropp.fel, /tillgangskonto|intäkter och kostnader/);

  const okant = await kassor.anrop('POST', `/api/budget/${b.id}/poster`, { konto: '9999' });
  assert.equal(okant.status, 400);
  assert.match(okant.kropp.fel, /kontoplanen/);
});

test('samma konto läggs inte in två gånger', async () => {
  await kassor.ok('POST', `/api/budget/${ID.budget}/poster`, {
    konto: '3001', benamning: 'Liftkort', belopp_ore: 18000000,
  });
  const r = await kassor.anrop('POST', `/api/budget/${ID.budget}/poster`, {
    konto: '3001', belopp_ore: 1,
  });
  assert.equal(r.status, 409);
  assert.match(r.kropp.fel, /finns redan/);
});

test('beloppet är alltid positivt – kontots slag avgör riktningen', async () => {
  const r = await kassor.anrop('POST', `/api/budget/${ID.budget}/poster`, {
    konto: '5020', belopp_ore: -4000000,
  });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /alltid positivt/);
});

// ---------------------------------------------------------------------------
// Utfallet
// ---------------------------------------------------------------------------

test('utfallet räknas per konto och tecknas så att plus alltid är bra', async () => {
  await kassor.ok('POST', `/api/budget/${ID.budget}/poster`, { konto: '5020', belopp_ore: 4000000 });
  await kassor.ok('POST', `/api/budget/${ID.budget}/poster`, { konto: '3002', belopp_ore: 6000000 });

  // Halva året har gått i siffrorna nedan: vi bokför på 1 juli.
  bokfor(`${AR}-07-01`, '3001', 9000000, 'intakt');   // 90 000 av 180 000
  bokfor(`${AR}-07-01`, '5020', 3000000, 'kostnad');  // 30 000 av 40 000
  bokfor(`${AR}-07-01`, '3002', 2000000, 'intakt');   // 20 000 av 60 000

  const b = await kassor.ok('GET', `/api/budget/${ID.budget}`);
  const p = (konto) => b.poster.find((x) => x.konto === konto);

  assert.equal(p('3001').utfall_ore, 9000000);
  assert.equal(p('3001').andel, 50, 'hälften av liftkortsbudgeten');
  // Intäkt under budget → minus. Kostnad under budget → plus.
  assert.equal(p('3001').differens_ore, -9000000);
  assert.equal(p('5020').differens_ore, 1000000, 'tiotusen kvar av elbudgeten är ett plus');
  assert.equal(p('3002').differens_ore, -4000000);
});

test('summorna håller, och resultatet mot budget är ett enda tal', async () => {
  const b = await kassor.ok('GET', `/api/budget/${ID.budget}`);
  assert.equal(b.summa.budget_intakter_ore, 18000000 + 6000000);
  assert.equal(b.summa.budget_kostnader_ore, 4000000);
  assert.equal(b.summa.budget_resultat_ore, 24000000 - 4000000);
  assert.equal(b.summa.utfall_intakter_ore, 9000000 + 2000000);
  assert.equal(b.summa.utfall_kostnader_ore, 3000000);
  assert.equal(b.summa.utfall_resultat_ore, 11000000 - 3000000);
  assert.equal(b.summa.avvikelse_ore, 8000000 - 20000000);
});

test('en kostnad ingen budgeterat syns ändå', async () => {
  bokfor(`${AR}-08-15`, '6570', 150000, 'kostnad');
  const b = await kassor.ok('GET', `/api/budget/${ID.budget}`);
  const extra = b.obudgeterat.find((x) => x.konto === '6570');
  assert.ok(extra, 'ett konto med utfall men utan budgetpost ska komma med');
  assert.equal(extra.belopp_ore, 0);
  assert.equal(extra.utfall_ore, 150000);
  assert.equal(extra.forvantat_ore, null, 'utan budget finns ingen förväntan');
  // Och den räknas in i summorna.
  assert.equal(b.summa.utfall_kostnader_ore, 3000000 + 150000);
});

test('utfall utanför perioden räknas inte', async () => {
  bokfor(`${AR - 1}-07-01`, '3001', 99900000, 'intakt');
  const b = await kassor.ok('GET', `/api/budget/${ID.budget}`);
  assert.equal(b.poster.find((x) => x.konto === '3001').utfall_ore, 9000000, 'fjolårets intäkt hör inte hit');
});

// ---------------------------------------------------------------------------
// Årets gång
// ---------------------------------------------------------------------------

test('andelen av perioden räknas från kalendern och inte från kontot', async () => {
  const { andelGangen } = await import('../server/api/budget.mjs');
  assert.equal(andelGangen(FRAN, TILL, `${AR}-01-01`), 0);
  assert.equal(andelGangen(FRAN, TILL, `${AR}-12-31`), 1);
  assert.ok(Math.abs(andelGangen(FRAN, TILL, `${AR}-07-02`) - 0.5) < 0.01, 'halva året vid halvårsskiftet');
  assert.equal(andelGangen(FRAN, TILL, `${AR - 1}-06-01`), 0, 'före perioden är noll');
  assert.equal(andelGangen(FRAN, TILL, `${AR + 1}-06-01`), 1, 'efter perioden är ett');
});

test('förväntat utfall följer årets gång, och avvikelsen flaggas', async () => {
  // En budget som är precis dagens datum till ett år fram: då har nästan
  // ingenting gått, och allt utfall är en avvikelse uppåt.
  const idag = new Date().toISOString().slice(0, 10);
  const om_ett_ar = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  const b = await kassor.ok('POST', '/api/budget', {
    beteckning: 'Framtid', fran: idag, till: om_ett_ar,
  });
  await kassor.ok('POST', `/api/budget/${b.id}/poster`, { konto: '3001', belopp_ore: 12000000 });
  const ut = await kassor.ok('GET', `/api/budget/${b.id}`);
  assert.ok(ut.andel_gangen < 0.02, `knappt något av året har gått, fick ${ut.andel_gangen}`);
  assert.equal(ut.poster[0].forvantat_ore, 0, 'inget förväntas ännu');

  bokfor(idag, '3001', 5000000, 'intakt');
  const efter = await kassor.ok('GET', `/api/budget/${b.id}`);
  assert.equal(efter.poster[0].avviker, true, '50 000 kr dag ett är en avvikelse');
  ID.framtid = b.id;
});

// ---------------------------------------------------------------------------
// Kopiering
// ---------------------------------------------------------------------------

test('en ny budget kan läggas efter fjolårets utfall', async () => {
  const b = await kassor.ok('POST', '/api/budget', {
    beteckning: String(AR + 1), fran: `${AR + 1}-01-01`, till: `${AR + 1}-12-31`,
    efter: 'utfall',
  });
  // Föregående period är AR, där vi bokfört 3001, 3002, 5020 och 6570.
  const konton = b.poster.map((p) => p.konto).sort();
  assert.deepEqual(konton, ['3001', '3002', '5020', '6570']);
  assert.equal(b.poster.find((p) => p.konto === '3001').belopp_ore, 9000000);
  assert.match(b.poster[0].anteckning, new RegExp(`${AR}-01-01`));
  ID.nasta = b.id;
});

test('en ny budget kan läggas efter en tidigare budget', async () => {
  const b = await kassor.ok('POST', '/api/budget', {
    beteckning: `${AR + 2}`, fran: `${AR + 2}-01-01`, till: `${AR + 2}-12-31`,
    efter: 'budget', efter_id: ID.budget,
  });
  assert.equal(b.poster.length, 3);
  assert.equal(b.poster.find((p) => p.konto === '3001').belopp_ore, 18000000);
  assert.equal(b.poster.find((p) => p.konto === '3001').benamning, 'Liftkort');
});

test('en period som slutar före den börjar vägras', async () => {
  const r = await kassor.anrop('POST', '/api/budget', {
    beteckning: 'Fel', fran: `${AR}-12-31`, till: `${AR}-01-01`,
  });
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------
// Fastställandet
// ---------------------------------------------------------------------------

test('en tom budget går inte att fastställa', async () => {
  const tom = await kassor.ok('POST', '/api/budget', {
    beteckning: 'Tom', fran: `${AR + 5}-01-01`, till: `${AR + 5}-12-31`,
  });
  const r = await kassor.anrop('POST', `/api/budget/${tom.id}/faststall`);
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /utan poster/);
  await kassor.ok('DELETE', `/api/budget/${tom.id}`);
});

test('en fastställd budget skrivs inte om', async () => {
  const b = await kassor.ok('POST', `/api/budget/${ID.budget}/faststall`);
  assert.equal(b.status, 'faststalld');
  assert.ok(b.faststalld_tid);
  assert.equal(b.faststalld_av, 'Karin Kassör');

  for (const [metod, stig, kropp] of [
    ['PUT', `/api/budget/${ID.budget}`, { beteckning: 'Annat' }],
    ['POST', `/api/budget/${ID.budget}/poster`, { konto: '3890', belopp_ore: 100 }],
    ['PUT', `/api/budget/poster/${ID.budget && 1}`, { belopp_ore: 1 }],
  ]) {
    const r = await kassor.anrop(metod, stig, kropp);
    assert.equal(r.status, 409, `${metod} ${stig} gav ${r.status}`);
    assert.match(r.kropp.fel, /fastställd|ersatt/);
  }

  // Och den tas inte bort.
  const bort = await kassor.anrop('DELETE', `/api/budget/${ID.budget}`);
  assert.equal(bort.status, 409);
});

test('utfallet fortsätter räknas på en fastställd budget', async () => {
  bokfor(`${AR}-09-01`, '3001', 1000000, 'intakt');
  const b = await kassor.ok('GET', `/api/budget/${ID.budget}`);
  assert.equal(b.poster.find((p) => p.konto === '3001').utfall_ore, 10000000,
    'budgeten är låst, verkligheten är inte det');
});

test('en reviderad budget tar över och den gamla står kvar som historik', async () => {
  const ny = await kassor.ok('POST', '/api/budget', {
    beteckning: `${AR} (reviderad)`, fran: FRAN, till: TILL,
    efter: 'budget', efter_id: ID.budget, ersatter_id: ID.budget,
  });
  assert.equal(ny.ersatter_id, ID.budget);
  const gammal = await kassor.ok('GET', `/api/budget/${ID.budget}`);
  assert.equal(gammal.status, 'ersatt', 'den gamla ligger kvar, markerad');
  assert.equal(gammal.poster.length, 3, 'och med sina siffror i behåll');

  const r = await kassor.anrop('PUT', `/api/budget/${ID.budget}`, { beteckning: 'x' });
  assert.equal(r.status, 409);
});

test('fastställandet kan peka på beslutet i protokollet', async () => {
  const { spara } = db;
  const beslut_id = spara('beslut', {
    rubrik: 'Fastställande av budget', paragraf: '§ 12', utfall: 'bifall',
  });
  const b = await kassor.ok('POST', `/api/budget/${ID.nasta}/faststall`, { beslut_id });
  assert.equal(b.beslut_id, beslut_id);

  const fel_id = await kassor.anrop('POST', `/api/budget/${ID.framtid}/faststall`, { beslut_id: 99999 });
  assert.equal(fel_id.status, 404);
});

test('föregående period räknas lika lång', async () => {
  const { foregaende } = await import('../server/api/budget.mjs');
  assert.deepEqual(foregaende('2027-01-01', '2027-12-31'), { fran: '2026-01-01', till: '2026-12-31' });
  // Brutet verksamhetsår, maj till april: föregående maj till april.
  assert.deepEqual(foregaende('2027-05-01', '2028-04-30'), { fran: '2026-05-01', till: '2027-04-30' });
});
