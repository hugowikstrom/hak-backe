// Årshjulet: vad som ska hända när, och vad som redan skulle ha hänt.
//
// Det som provas är de gränser som gör hjulet värt att lita på: att
// verksamhetsåret bryts i juli och inte vid nyår, att en punkt bara
// kvitteras av den som äger arbetet, och att en överhoppad punkt bär sitt
// skäl – annars ser den ut som en glömska nästa år.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-arshjul-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8488';
process.env.HAK_VARD = '127.0.0.1';

const BAS = 'http://127.0.0.1:8488';
let server;
let db;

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

let admin;
let kassor;
let menig;
let API;

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  API = await import('../server/api/arshjul.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const { spara } = db;

  const medlem = (anvandarnamn, namn, roll = 'medlem') =>
    spara('medlem', {
      anvandarnamn, namn, roll, epost: `${anvandarnamn}@test`,
      losenordshash: hasha('hemligt'), kompetens: '[]',
    });
  const a = medlem('alfred', 'Alfred Admin', 'admin');
  const k = medlem('karin', 'Karin Kassör');
  medlem('mia', 'Mia Menig');
  spara('uppdrag', { medlem_id: k, slag: 'kassor', fran: '2020-01-01' });
  void a;

  admin = skapaKlient(); kassor = skapaKlient(); menig = skapaKlient();
  await admin.loggaIn('alfred');
  await kassor.loggaIn('karin');
  await menig.loggaIn('mia');
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Verksamhetsåret
// ---------------------------------------------------------------------------

test('verksamhetsåret bryts i juli, inte vid nyår', () => {
  const { verksamhetsar } = API;
  assert.equal(verksamhetsar('2026-06-30'), 2025, 'juni hör till året som började förra juli');
  assert.equal(verksamhetsar('2026-07-01'), 2026, 'juli börjar ett nytt');
  assert.equal(verksamhetsar('2026-12-24'), 2026);
  assert.equal(verksamhetsar('2027-03-01'), 2026, 'mars ligger mitt i säsongen');
});

test('förfallodagen landar i rätt kalenderår', () => {
  const { forfallodag } = API;
  // Juli ligger i verksamhetsårets första kalenderår, juni i nästa.
  assert.equal(forfallodag({ manad: 7, dag: null }, 2026), '2026-07-31');
  assert.equal(forfallodag({ manad: 6, dag: null }, 2026), '2027-06-30');
  assert.equal(forfallodag({ manad: 1, dag: 25 }, 2026), '2027-01-25');
  // Utan dag blir det månadens sista – också i februari.
  assert.equal(forfallodag({ manad: 2, dag: null }, 2026), '2027-02-28');
  assert.equal(forfallodag({ manad: 2, dag: null }, 2027), '2028-02-29', 'skottår');
  // En dag som inte finns i månaden klipps till den sista.
  assert.equal(forfallodag({ manad: 2, dag: 31 }, 2026), '2027-02-28');
});

// ---------------------------------------------------------------------------
// Hjulet
// ---------------------------------------------------------------------------

test('mallen sås vid uppstart och alla medlemmar får läsa den', async () => {
  const r = await menig.ok('GET', '/api/arshjul');
  assert.ok(r.punkter.length >= 15, `väntade hela mallen, fick ${r.punkter.length}`);
  assert.ok(r.punkter.some((p) => p.nyckel === 'arsmoteskallelse'));
  assert.ok(r.punkter.some((p) => p.nyckel === 'besiktning'));
  // Varje punkt har en väg vidare, eller åtminstone ett ansvar.
  for (const p of r.punkter)
    assert.ok(p.sida || p.ansvar, `${p.nyckel} saknar både sida och ansvar`);
});

test('mallen sås inte två gånger', async () => {
  const fore = (await admin.ok('GET', '/api/arshjul')).punkter.length;
  API.sakerstallArshjul();
  const efter = (await admin.ok('GET', '/api/arshjul')).punkter.length;
  assert.equal(efter, fore);
});

test('"nu" innehåller det som brinner, i den ordning det brinner', async () => {
  const r = await admin.ok('GET', '/api/arshjul');
  for (const p of r.nu) assert.ok(p.forsenad || p.snart, `${p.nyckel} hör inte hemma i nu`);
  const kvar = r.nu.map((p) => p.dagar_kvar);
  assert.deepEqual(kvar, [...kvar].sort((a, b) => a - b), 'det mest försenade först');
});

test('hjulet går att bläddra bakåt och framåt', async () => {
  const nu = await admin.ok('GET', '/api/arshjul');
  const forra = await admin.ok('GET', `/api/arshjul?ar=${nu.ar - 1}`);
  assert.equal(forra.ar, nu.ar - 1);
  assert.equal(forra.punkter.length, nu.punkter.length, 'samma mall, annat år');
  assert.notEqual(forra.punkter[0].forfaller, nu.punkter[0].forfaller);
});

// ---------------------------------------------------------------------------
// Kvitteringen
// ---------------------------------------------------------------------------

test('kassören kvitterar sina punkter men inte anläggningens', async () => {
  const r = await kassor.ok('GET', '/api/arshjul');
  const bokslut = r.punkter.find((p) => p.nyckel === 'bokslut');
  const besiktning = r.punkter.find((p) => p.nyckel === 'besiktning');
  assert.equal(bokslut.far_kvittera, true, 'bokslutet är kassörens');
  assert.equal(besiktning.far_kvittera, false, 'besiktningen är det inte');

  const klar = await kassor.ok('PUT', `/api/arshjul/${bokslut.id}`, { status: 'klar' });
  assert.equal(klar.punkter.find((p) => p.nyckel === 'bokslut').status, 'klar');
  assert.equal(klar.lage.klara, 1);

  const nej = await kassor.anrop('PUT', `/api/arshjul/${besiktning.id}`, { status: 'klar' });
  assert.equal(nej.status, 403);
  assert.match(nej.kropp.fel, /hör till/);
});

test('en vanlig medlem läser hjulet men bockar inte av det', async () => {
  const r = await menig.ok('GET', '/api/arshjul');
  assert.ok(r.punkter.length);
  assert.equal(r.punkter.every((p) => !p.far_kvittera), true);
  const nej = await menig.anrop('PUT', `/api/arshjul/${r.punkter[0].id}`, { status: 'klar' });
  assert.equal(nej.status, 403);
});

test('kvitteringen gäller ett år i taget', async () => {
  const nu = await kassor.ok('GET', '/api/arshjul');
  const bokslut = nu.punkter.find((p) => p.nyckel === 'bokslut');
  assert.equal(bokslut.status, 'klar', 'i år');

  const forra = await kassor.ok(`GET`, `/api/arshjul?ar=${nu.ar - 1}`);
  assert.equal(forra.punkter.find((p) => p.nyckel === 'bokslut').status, 'vantar',
    'förra året är orört');
});

test('en överhoppad punkt måste bära sitt skäl', async () => {
  const r = await kassor.ok('GET', '/api/arshjul');
  const taxa = r.punkter.find((p) => p.nyckel === 'taxa');
  const utan = await kassor.anrop('PUT', `/api/arshjul/${taxa.id}`, { status: 'hoppad' });
  assert.equal(utan.status, 400);
  assert.match(utan.kropp.fel, /varför/);

  const med = await kassor.ok('PUT', `/api/arshjul/${taxa.id}`, {
    status: 'hoppad', anteckning: 'Oförändrad taxa, inget nytt beslut behövs.',
  });
  const t = med.punkter.find((p) => p.nyckel === 'taxa');
  assert.equal(t.status, 'hoppad');
  assert.match(t.anteckning, /Oförändrad/);
  assert.ok(t.klar_tid, 'och vem som bestämde det, när');
  assert.equal(t.avslutad, true);
  assert.equal(t.forsenad, false, 'en överhoppad punkt är inte försenad');
});

test('en kvittering går att ångra', async () => {
  const r = await kassor.ok('GET', '/api/arshjul');
  const bokslut = r.punkter.find((p) => p.nyckel === 'bokslut');
  const back = await kassor.ok('PUT', `/api/arshjul/${bokslut.id}`, { status: 'vantar' });
  const b = back.punkter.find((p) => p.nyckel === 'bokslut');
  assert.equal(b.status, 'vantar');
  assert.equal(b.klar_tid, null);
});

// ---------------------------------------------------------------------------
// Mallen
// ---------------------------------------------------------------------------

test('en mallpunkt stängs av i stället för att tas bort', async () => {
  const r = await admin.ok('GET', '/api/arshjul');
  const sno = r.punkter.find((p) => p.nyckel === 'snoberedskap');
  const svar = await admin.ok('DELETE', `/api/arshjul/punkter/${sno.id}`);
  assert.equal(svar.avstangd, true);
  assert.match(svar.meddelande, /mallen/);
  assert.ok(!svar.punkter.some((p) => p.nyckel === 'snoberedskap'), 'försvinner ur hjulet');
  // Men raden finns kvar, så att den går att slå på igen.
  assert.ok(db.en('SELECT id FROM arshjulspunkt WHERE nyckel=?', 'snoberedskap'));
  await admin.ok('PUT', `/api/arshjul/punkter/${sno.id}`, { aktiv: true });
});

test('klubben lägger egna punkter, och de går att ta bort på riktigt', async () => {
  const ny = await admin.ok('POST', '/api/arshjul', {
    nyckel: 'vattendom', rubrik: 'Rapportera vattenuttaget', manad: 5,
    beskrivning: 'Länsstyrelsen vill ha siffrorna för snöläggningen.',
    ansvar: 'anlaggningsansvarig', sida: '/snoplan',
  });
  const p = ny.punkter.find((x) => x.nyckel === 'vattendom');
  assert.equal(p.egen, true);
  assert.equal(p.forfaller.slice(5), '05-31');

  const bort = await admin.ok('DELETE', `/api/arshjul/punkter/${p.id}`);
  assert.equal(bort.borttagen, true);
  assert.equal(db.en('SELECT id FROM arshjulspunkt WHERE nyckel=?', 'vattendom'), null);
});

test('en punkt utan giltig månad vägras', async () => {
  for (const manad of [0, 13, null]) {
    const r = await admin.anrop('POST', '/api/arshjul', { rubrik: 'Prov', manad });
    assert.equal(r.status, 400, `månad ${manad}`);
  }
});

test('mallen är bara administratörens att ändra', async () => {
  const r = await kassor.anrop('POST', '/api/arshjul', { rubrik: 'Min punkt', manad: 3 });
  assert.equal(r.status, 403);
});

// ---------------------------------------------------------------------------
// Härledningen
// ---------------------------------------------------------------------------
//
// Utan den möter den som öppnar hjulet första gången nio röda rader för
// arbete som redan är gjort. Ett verktyg som anklagar en för det man
// utfört lär en att strunta i dess varningar.

test('en punkt systemet kan se svaret på markeras klar med belägg', async () => {
  const { spara } = db;
  const nu = await admin.ok('GET', '/api/arshjul');
  const ar = nu.ar;
  const sasong = `${ar}/${String(ar + 1).slice(2)}`;

  const fore = nu.punkter.find((p) => p.nyckel === 'debitera');
  assert.equal(fore.status, 'vantar', 'inget är debiterat ännu');
  assert.equal(fore.harledd, false);

  const m = db.en('SELECT id FROM medlem LIMIT 1');
  spara('medlemsavgift', { medlem_id: m.id, sasong, belopp_ore: 45000, status: 'obetald' });

  const efter = await admin.ok('GET', '/api/arshjul');
  const p = efter.punkter.find((x) => x.nyckel === 'debitera');
  assert.equal(p.status, 'klar');
  assert.equal(p.harledd, true);
  assert.match(p.bevis, /1 avgifter är debiterade/, 'och säger vad som räknades');
  assert.equal(p.forsenad, false);
  assert.ok(efter.lage.harledda >= 1);
});

test('härledningen gäller rätt år', async () => {
  const nu = await admin.ok('GET', '/api/arshjul');
  const forra = await admin.ok('GET', `/api/arshjul?ar=${nu.ar - 1}`);
  assert.equal(forra.punkter.find((p) => p.nyckel === 'debitera').harledd, false,
    'förra årets säsong har inga avgifter');
});

test('en halvfärdig påminnelserunda räknas inte som gjord', async () => {
  const { kor, spara, en } = db;
  const nu = await admin.ok('GET', '/api/arshjul');
  const sasong = `${nu.ar}/${String(nu.ar + 1).slice(2)}`;
  const m = en('SELECT id FROM medlem LIMIT 1');
  const extra = en('SELECT id FROM medlem WHERE id <> ? LIMIT 1', m.id);
  spara('medlemsavgift', { medlem_id: extra.id, sasong, belopp_ore: 45000, status: 'obetald' });
  kor('UPDATE medlemsavgift SET paminnelser=1 WHERE medlem_id=? AND sasong=?', m.id, sasong);

  const halv = await admin.ok('GET', '/api/arshjul');
  assert.equal(halv.punkter.find((p) => p.nyckel === 'paminnelse').harledd, false,
    'att skicka till halva listan är inte att ha påmint');

  kor('UPDATE medlemsavgift SET paminnelser=1 WHERE sasong=?', sasong);
  const hel = await admin.ok('GET', '/api/arshjul');
  const p = hel.punkter.find((x) => x.nyckel === 'paminnelse');
  assert.equal(p.harledd, true);
  assert.match(p.bevis, /påminnelser är utskickade/);
});

test('en uttrycklig kvittering vinner över härledningen', async () => {
  const nu = await admin.ok('GET', '/api/arshjul');
  const p = nu.punkter.find((x) => x.nyckel === 'debitera');
  assert.equal(p.harledd, true);
  const r = await admin.ok('PUT', `/api/arshjul/${p.id}`, {
    status: 'pagar', anteckning: 'Resten av medlemmarna läggs in i veckan.',
  });
  const efter = r.punkter.find((x) => x.nyckel === 'debitera');
  assert.equal(efter.status, 'pagar', 'människan har sagt något systemet inte kan veta');
  assert.equal(efter.harledd, false);
});

test('en härledning som faller tar inte hjulet med sig', async () => {
  // En punkt vars fråga inte går att ställa ska visas som vanligt, inte
  // få hela sidan att svara 500.
  db.kor('DROP TABLE IF EXISTS tillfallig_prov');
  const r = await admin.ok('GET', '/api/arshjul');
  assert.ok(r.punkter.length, 'hjulet svarar fortfarande');
});
