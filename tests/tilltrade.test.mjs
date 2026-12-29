// Behörighetsgrupper: att en medlem kan tillhöra flera grupper, och att
// gruppen öppnar delar av systemet som rollen inte gör.
//
// Det som provas är gränserna, för det är där det kostar att ha fel:
// gruppen får ge, den får inte ta bort, en utgången tillhörighet ger
// ingenting, och ingen kan dela ut mer än hen själv har.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { idag, plusDagar } from '../server/tid.mjs';

const katalog = mkdtempSync(join(tmpdir(), 'hak-tilltrade-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8469';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const BAS = 'http://127.0.0.1:8469';
let server;
let db;

/** Varje inloggning får hålla sin egen kaka, så att flera kan vara inne. */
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

// Dagen hämtas ur samma hjälpare som servern använder. toISOString() stod
// här förut, och den ger UTC: mellan midnatt och ett i svensk vintertid
// räknade provet på gårdagens datum medan appen räknade på dagens, och
// en tillhörighet som skulle ha gått ut i går var plötsligt giltig.
const dagar = (n) => plusDagar(idag(), n);

let admin;
let ordf;
let kassor;
let vera;

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const { spara } = db;

  const medlem = (anvandarnamn, namn, roll) =>
    spara('medlem', {
      anvandarnamn, namn, roll, epost: `${anvandarnamn}@test`,
      losenordshash: hasha('hemligt'), kompetens: '[]',
    });

  medlem('admin', 'Admin Adminsson', 'admin');
  const ordf_id = medlem('annika', 'Annika Ordförande', 'medlem');
  medlem('karin', 'Karin Kassör', 'medlem');
  medlem('vera', 'Vera Volontär', 'medlem');
  medlem('viktor', 'Viktor Vanlig', 'medlem');

  // Ordföranden får sitt uppdrag, och därmed behörighetsstyrningen.
  spara('uppdrag', { medlem_id: ordf_id, slag: 'ordforande', fran: dagar(-30) });
  spara('uppdrag', { medlem_id: 3, slag: 'kassor', fran: dagar(-30) });
  // Något att nå: ett område kräver @anlaggning för att skrivas.
  spara('omrade', { namn: 'Stora backen' });

  admin = skapaKlient();
  ordf = skapaKlient();
  kassor = skapaKlient();
  vera = skapaKlient();
  await admin.loggaIn('admin');
  await ordf.loggaIn('annika');
  await kassor.loggaIn('karin');
  await vera.loggaIn('vera');
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

test('matrikelns uppgifter når den medlemsansvariga, och ingen annan', async () => {
  // Sidan Föreningen ritade en matrikel av streck: fälten stod aldrig i
  // svaret. Och eftersom bildsamtycket alltid skickas med vid Spara skrevs
  // ett givet samtycke över med ett nej varje gång någon öppnade lådan.
  db.kor("UPDATE medlem SET fodelsedatum='2011-03-04', medlemsnummer='1042', samtycke_bild=1 WHERE anvandarnamn='viktor'");

  const hela = await admin.ok('GET', '/api/medlemmar');
  const viktor = hela.find((m) => m.anvandarnamn === 'viktor');
  assert.equal(viktor.fodelsedatum, '2011-03-04');
  assert.equal(viktor.medlemsnummer, '1042');
  assert.equal(viktor.samtycke_bild, 1);

  const vanlig = skapaKlient();
  await vanlig.loggaIn('vera');
  const namnlista = await vanlig.ok('GET', '/api/medlemmar');
  const sedd = namnlista.find((m) => m.anvandarnamn === 'viktor');
  assert.ok(sedd, 'namnlistan behövs för schemat');
  assert.ok(!('fodelsedatum' in sedd), 'en vanlig medlem ska inte se någons födelsedatum');
  assert.ok(!('adress' in sedd));
});

test('bara den som får styra tillträden kommer åt grupperna', async () => {
  // Kassören har ekonomin men inte nycklarna till systemet.
  const k = await kassor.anrop('GET', '/api/tilltrade');
  assert.equal(k.status, 403);
  const v = await vera.anrop('GET', '/api/tilltrade');
  assert.equal(v.status, 403);
  const o = await ordf.anrop('GET', '/api/tilltrade');
  assert.equal(o.status, 200);
});

// Ordföranden har inte @anlaggning själv och kan därför inte dela ut den –
// spärren nedan provar just det. Grupper som ger den sätts upp av
// administratören, medlemskapen sköter ordföranden.
test('en grupp ger behörighet som rollen inte ger', async () => {
  // Vera är vanlig medlem: det som kräver @anlaggning är stängt.
  const innan = await vera.anrop('GET', '/api/drift/leverantorer');
  assert.equal(innan.status, 403);

  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Snögänget',
    beskrivning: 'Kör snöläggningen',
    behorigheter: ['anlaggning'],
    ytor: ['back'],
  });
  assert.equal(grupp.nyckel, 'snoganget');
  assert.deepEqual(grupp.behorigheter, ['anlaggning']);

  await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 4 });

  // Samma anrop, samma roll – men nu med gruppen.
  const efter = await vera.anrop('GET', '/api/drift/leverantorer');
  assert.ok(efter.status < 400, `gav ${efter.status}: ${JSON.stringify(efter.kropp)}`);
});

test('medlemmen ser själv vilka grupper hon är med i, och sin nivå', async () => {
  const p = await vera.ok('GET', '/api/plattform');
  assert.equal(p.medlem.roll, 'medlem', 'rollen ändras inte av en grupp');
  assert.deepEqual(
    p.medlem.grupper.map((g) => g.nyckel),
    ['snoganget']
  );
  assert.ok(p.medlem.behorigheter.includes('anlaggning'));
  // Gruppen gav ingen nivå, bara en behörighet.
  assert.equal(p.medlem.roll_niva, 1);
  // Arbetsytan gruppen öppnar finns i ytväljaren.
  assert.ok(p.medlem.arbetsytor.some((y) => y.nyckel === 'back'));
});

test('rollgolv höjer nivån men sänker ingen', async () => {
  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Liftansvariga',
    roll_golv: 'backansvarig',
    behorigheter: ['anlaggning'],
  });
  await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 4 });

  const p = await vera.ok('GET', '/api/plattform');
  assert.equal(p.medlem.roll, 'medlem');
  assert.equal(p.medlem.roll_niva, 3, 'backansvarig är nivå 3');

  // Administratören står över golvet: hennes nivå rör sig inte nedåt.
  await admin.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 1 });
  const a = await admin.ok('GET', '/api/plattform');
  assert.equal(a.medlem.roll_niva, 5);
});

test('ingen kan ge bort mer än hen själv har', async () => {
  // Ordföranden har inte @anlaggning – den hänger på backansvarig eller
  // anläggningsansvarig. Då går den inte att lägga i en grupp heller.
  const r = await ordf.anrop('POST', '/api/tilltrade/grupper', {
    namn: 'Försök',
    behorigheter: ['anlaggning'],
  });
  assert.equal(r.status, 403);
  assert.match(r.kropp.fel, /har den inte själv/);

  // Och inte heller ett rollgolv över den egna nivån.
  const g = await ordf.anrop('POST', '/api/tilltrade/grupper', {
    namn: 'Försök två',
    roll_golv: 'admin',
  });
  assert.equal(g.status, 403);
  assert.match(g.kropp.fel, /över din egen nivå/);

  // Administratören får sätta upp det första.
  const ok = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Pistgruppen',
    behorigheter: ['anlaggning', 'incident'],
  });
  assert.deepEqual(ok.behorigheter.sort(), ['anlaggning', 'incident']);
});

test('tillhörigheten upphör med datum, och behörigheten med den', async () => {
  const grupp = await ordf.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Kioskvärdarna',
    behorigheter: ['kassa'],
  });
  await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });

  const viktor = skapaKlient();
  await viktor.loggaIn('viktor');
  let p = await viktor.ok('GET', '/api/plattform');
  assert.ok(p.medlem.behorigheter.includes('kassa'));

  await ordf.ok('DELETE', `/api/tilltrade/grupper/${grupp.id}/medlemmar/5`);
  p = await viktor.ok('GET', '/api/plattform');
  assert.ok(!p.medlem.behorigheter.includes('kassa'), 'behörigheten ska vara borta');

  // Raden ligger kvar: vem som haft tillträde är en uppgift i sig.
  const g = await ordf.ok('GET', `/api/tilltrade/grupper/${grupp.id}`);
  const rad = g.medlemmar.find((m) => m.medlem_id === 5);
  assert.ok(rad, 'tillhörigheten ska finnas kvar som historik');
  assert.equal(rad.till, idag());
  assert.equal(rad.upphord, true);
  assert.ok(rad.aterkallad, 'återkallelsen ska ha en tidsstämpel');
});

test('en tillhörighet som inte börjat ger ingenting', async () => {
  const grupp = await ordf.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Framtida laget',
    behorigheter: ['bemanning'],
  });
  await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, {
    medlem_id: 5,
    fran: dagar(14),
  });
  const viktor = skapaKlient();
  await viktor.loggaIn('viktor');
  const p = await viktor.ok('GET', '/api/plattform');
  assert.ok(!p.medlem.behorigheter.includes('bemanning'), 'framtida tillträde gäller inte i dag');
});

test('en avstängd grupp ger ingenting', async () => {
  // Provas på Viktor och inte på Vera: Vera har rollgolvet backansvarig
  // sedan ett tidigare test, och det ger bemanning oavsett gruppen.
  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Vilande laget',
    behorigheter: ['medlemsregister'],
  });
  await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });
  const viktor = skapaKlient();
  await viktor.loggaIn('viktor');
  let p = await viktor.ok('GET', '/api/plattform');
  assert.ok(p.medlem.behorigheter.includes('medlemsregister'));

  await ordf.ok('PATCH', `/api/tilltrade/grupper/${grupp.id}`, { aktiv: false });
  p = await viktor.ok('GET', '/api/plattform');
  assert.ok(!p.medlem.behorigheter.includes('medlemsregister'), 'avstängd grupp ska inte ge något');
});

test('återinträde öppnar samma rad i stället för att dubblera', async () => {
  const grupp = await ordf.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Återvändarna',
    behorigheter: ['bemanning'],
  });
  await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });
  await ordf.ok('DELETE', `/api/tilltrade/grupper/${grupp.id}/medlemmar/5`);
  const g = await ordf.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });
  const rader = g.medlemmar.filter((m) => m.medlem_id === 5);
  assert.equal(rader.length, 1, 'en medlem ska ha en rad per grupp');
  assert.equal(rader[0].till, null);
});

test('flera grupper läggs ihop, och grundgrupper går inte att ta bort', async () => {
  const p = await vera.ok('GET', '/api/plattform');
  // Vera är med i snögänget, liftansvariga och vilande laget (avstängd).
  assert.deepEqual(
    p.medlem.grupper.map((g) => g.nyckel).sort(),
    ['liftansvariga', 'snoganget']
  );
  assert.ok(p.medlem.behorigheter.includes('anlaggning'));
  assert.ok(p.medlem.behorigheter.includes('incident'), 'rollgolvet backansvarig ger incident');

  // Grundgrupper stängs av, de raderas inte.
  const { kor, en } = db;
  kor("UPDATE behorighetsgrupp SET inbyggd=1 WHERE nyckel='snoganget'");
  const id = en("SELECT id FROM behorighetsgrupp WHERE nyckel='snoganget'").id;
  const r = await ordf.anrop('DELETE', `/api/tilltrade/grupper/${id}`);
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Stäng av/);
});

// ---------------------------------------------------------------------------
// Provinloggningen får aldrig stå öppen med standardkoder i drift
// ---------------------------------------------------------------------------

test('standardkoderna gäller inte i drift', async () => {
  // Det här hände på riktigt: provinloggningen stod kvar när klubben gick
  // i drift. Koderna står i klartext i ett publikt repo, så vem som helst
  // kunde logga in som anläggningsansvarig och läsa hela matrikeln.
  const { provinloggPa } = await import('../server/provinlogg.mjs?nytt=' + Math.random());
  const fore = { ...process.env };
  try {
    delete process.env.HAK_PROVINLOGG;
    delete process.env.HAK_PROVKOD;
    delete process.env.HAK_PROJEKTKOD;
    delete process.env.HAK_KONTROLLPIN;

    process.env.NODE_ENV = 'production';
    assert.equal(provinloggPa(), false, 'drift + standardkoder → stängd');

    process.env.HAK_PROVKOD = 'nagot-eget';
    assert.equal(provinloggPa(), true, 'egna koder → öppen igen');
    delete process.env.HAK_PROVKOD;

    process.env.HAK_PROVINLOGG = '1';
    assert.equal(provinloggPa(), true, 'ett uttalat ja gäller även med standardkoder');
    delete process.env.HAK_PROVINLOGG;

    process.env.NODE_ENV = 'test';
    assert.equal(provinloggPa(), true, 'utanför drift är den på, som förut');

    process.env.HAK_PROVINLOGG = '0';
    assert.equal(provinloggPa(), false, 'ett uttalat nej gäller alltid');
  } finally {
    for (const k of ['HAK_PROVINLOGG', 'HAK_PROVKOD', 'HAK_PROJEKTKOD', 'HAK_KONTROLLPIN', 'NODE_ENV'])
      if (fore[k] === undefined) delete process.env[k]; else process.env[k] = fore[k];
  }
});

test('avstängd provinloggning stänger av kontona som redan finns', async () => {
  // Att sluta SKAPA dem räcker inte. Kontona ligger kvar i databasen med
  // sina kända lösenord och loggar in precis som förut – exakt så
  // överlevde hålet sin första lagning.
  const { PROVKONTON, stangProvkonton } = await import('../server/provinlogg.mjs');
  const { en, alla, spara, uppdatera } = db;
  const namn = PROVKONTON[1].anvandarnamn;
  const prov = en('SELECT * FROM medlem WHERE anvandarnamn=?', namn);
  assert.ok(prov, 'serverstarten ska ha skapat provkontot');
  assert.equal(prov.aktiv, 1);
  spara('session', { id: 'prov-kaka-1', medlem_id: prov.id, giltig_t: '2099-01-01T00:00:00.000Z' });

  const stangda = stangProvkonton();
  assert.ok(stangda.includes(namn), `${namn} skulle stängas av`);
  assert.equal(en('SELECT aktiv FROM medlem WHERE id=?', prov.id).aktiv, 0);
  // Ett avstängt konto med en levande kaka är lika öppet som ett påslaget.
  assert.equal(alla('SELECT 1 FROM session WHERE medlem_id=?', prov.id).length, 0);

  uppdatera('medlem', prov.id, { aktiv: 1 });   // lämna tillbaka världen som den var
});

test('en riktig medlem stängs inte av för att hon delar namn med en demo', async () => {
  const { PROVKONTON, stangProvkonton } = await import('../server/provinlogg.mjs');
  const { en, uppdatera } = db;
  const namn = PROVKONTON[2].anvandarnamn;
  const m = en('SELECT * FROM medlem WHERE anvandarnamn=?', namn);
  assert.ok(m);
  // Hon är en riktig medlem: ingen anteckning från systemet.
  uppdatera('medlem', m.id, { aktiv: 1, anteckning: 'Vår backansvariga sedan 2019' });
  stangProvkonton();
  assert.equal(en('SELECT aktiv FROM medlem WHERE id=?', m.id).aktiv, 1, 'hon ska vara kvar');
});

// ---------------------------------------------------------------------------
// Rollgolvet, hela vägen
// ---------------------------------------------------------------------------
//
// En grupp kan höja en medlems nivå i systemet – det är hela skälet att
// `roll_golv` finns: klubben vill säga "liftansvariga" och mena de tre som
// får sköta schemat, utan att göra var och en av dem backansvarig för
// allting annat.
//
// Golvet syns i rollNiva(), i arbetsytorna och i menyn. Frågan de här
// proven ställer är om det också gäller när medlemmen FAKTISKT trycker:
// ett golv som öppnar en sida men stängs i rutten ger en knapp som svarar
// 403, och det är värre än ingen knapp alls.

test('ett rollgolv i en grupp gäller också när medlemmen trycker på knappen', async () => {
  const { spara } = db;
  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Liftansvariga',
    beskrivning: 'Sköter schemat utan att vara backansvariga',
    roll_golv: 'backansvarig',
    ytor: ['back'],
  });
  // Viktor är vanlig medlem och ingenting annat.
  await admin.ok('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });

  const viktor = skapaKlient();
  await viktor.loggaIn('viktor');

  const jag = await viktor.ok('GET', '/api/plattform');
  assert.equal(jag.medlem.roll, 'medlem', 'rollen ändras inte av gruppen');
  assert.ok(jag.medlem.arbetsytor.some((y) => y.nyckel === 'back'),
    'gruppen ska öppna backens arbetsyta');

  // Något att administrera.
  const pos = spara('position', { nyckel: 'liften', namn: 'Liften', ordning: 90 });

  // 1. Lägga ut ett pass.
  const lagt = await viktor.anrop('POST', '/api/bemanning/pass', {
    dagar: [dagar(21)], positioner: [pos], start: '09:00', slut: '16:00', behov: 1, publicerad: true,
  });
  assert.ok(lagt.status < 400,
    `golvet skulle räcka för att lägga pass, gav ${lagt.status}: ${JSON.stringify(lagt.kropp)}`);
  const pass_id = lagt.kropp.ids[0];

  // 2. Boka in någon annan – det är det schemaläggning är.
  const bok = await viktor.anrop('POST', `/api/bemanning/pass/${pass_id}/boka`, { medlem_id: 4 });
  assert.ok(bok.status < 400,
    `golvet skulle räcka för att tilldela ett pass, gav ${bok.status}: ${JSON.stringify(bok.kropp)}`);
  assert.equal(bok.kropp.medlem_id, 4, 'passet ska hamna på den som tilldelades');
  assert.equal(bok.kropp.kalla, 'admin', 'en tilldelning är inte en självbokning');

  // 3. Sätta närvaro. Utan den mäter kvoten ingenting.
  const narvaro = await viktor.anrop('PUT', `/api/bemanning/bokningar/${bok.kropp.id}`,
    { status: 'narvarande' });
  assert.ok(narvaro.status < 400,
    `golvet skulle räcka för att sätta närvaro, gav ${narvaro.status}: ${JSON.stringify(narvaro.kropp)}`);

  // 4. Se allas kvoter, för det är underlaget man planerar efter.
  const lage = await viktor.anrop('GET', '/api/bemanning/lage?alla=1');
  assert.ok(Array.isArray(lage.kropp) && lage.kropp.length > 1,
    `golvet skulle ge hela listan, fick ${JSON.stringify(lage.kropp)}`);

  // 5. Avboka någon annans pass när hen inte kan.
  const av = await viktor.anrop('DELETE', `/api/bemanning/bokningar/${bok.kropp.id}`);
  assert.ok(av.status < 400,
    `golvet skulle räcka för att avboka åt någon, gav ${av.status}`);
});

test('ett rollgolv räcker för att ta ett pass som kräver den rollen', async () => {
  const { en, spara } = db;
  // Ett pass som bara backansvariga får ta.
  const pos = en("SELECT id FROM position WHERE nyckel='liften'")
    || { id: spara('position', { nyckel: 'liften2', namn: 'Liften 2' }) };
  spara('position', { nyckel: 'kravs', namn: 'Kräver ansvar', kravs_roll: 'backansvarig', ordning: 91 });
  const krav = en("SELECT id FROM position WHERE nyckel='kravs'");
  const viktor = skapaKlient();
  await viktor.loggaIn('viktor');
  const lagt = await viktor.ok('POST', '/api/bemanning/pass', {
    dagar: [dagar(22)], positioner: [krav.id], start: '09:00', slut: '16:00', behov: 1, publicerad: true,
  });
  const pass_id = lagt.ids[0];

  // Listan över pass han kan ta ska innehålla det, och bokningen ska gå.
  const mina = await viktor.ok('GET', '/api/bemanning/mina');
  assert.ok((mina.lediga || []).some((p) => p.id === pass_id),
    'passet skulle stå bland dem han kan ta');
  const bok = await viktor.anrop('POST', `/api/bemanning/pass/${pass_id}/boka`, {});
  assert.ok(bok.status < 400,
    `golvet skulle räcka för att ta passet, gav ${bok.status}: ${JSON.stringify(bok.kropp)}`);
  assert.equal(pos.id > 0, true);
});

test('ett rollgolv gäller också i ärendena', async () => {
  const { spara } = db;
  // Ett ärende någon annan öppnat.
  const arende = spara('arende', {
    titel: 'Lampa trasig i liften', typ: 'fel', status: 'ny', skapad_av_id: 4,
  });
  const viktor = skapaKlient();
  await viktor.loggaIn('viktor');
  const r = await viktor.anrop('PUT', `/api/arenden/${arende}`, { status: 'pagar' });
  assert.ok(r.status < 400,
    `golvet skulle räcka för att ta ett ärende, gav ${r.status}: ${JSON.stringify(r.kropp)}`);
});

// ---------------------------------------------------------------------------
// Vem som får lägga någon i en grupp
// ---------------------------------------------------------------------------
//
// Att skapa en grupp är att bestämma vad ett tillträde innehåller – det
// förblir ordförandens och administratörens. Att lägga en ny volontär i en
// färdig grupp är något annat, och var först spärrat lika hårt. Följden
// var att varje ny i liftlaget i november krävde ett telefonsamtal till
// ordföranden.

test('backansvarig får lägga någon i en grupp hen själv kunde ha satt ihop', async () => {
  const { spara } = db;
  const { hasha } = await import('../server/auth.mjs');
  spara('medlem', {
    anvandarnamn: 'bosse', namn: 'Bosse Backansvarig', roll: 'backansvarig',
    epost: 'bosse@test', losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  const bosse = skapaKlient();
  await bosse.loggaIn('bosse');

  // En grupp som bara ger sådant backansvarig själv har.
  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Snöskottarna', behorigheter: ['anlaggning'], ytor: ['back'],
  });

  const sedd = await bosse.ok('GET', '/api/tilltrade');
  assert.equal(sedd.far_andra, false, 'backansvarig skapar inte grupper');
  const rad = sedd.grupper.find((g) => g.id === grupp.id);
  assert.ok(rad, 'gruppen ska synas');
  assert.equal(rad.far_styra, true);

  const r = await bosse.anrop('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });
  assert.ok(r.status < 400, `backansvarig skulle få lägga in någon, gav ${r.status}: ${JSON.stringify(r.kropp)}`);

  // Och ta ut igen.
  const ut = await bosse.anrop('DELETE', `/api/tilltrade/grupper/${grupp.id}/medlemmar/5`);
  assert.ok(ut.status < 400, `backansvarig skulle få ta ut någon, gav ${ut.status}`);
});


test('en backansvarig sänker inte administratören och stänger inte av kontot', async () => {
  // Rangspärren prövade rollen man sätter, inte vem man sätter den på.
  const bosse = skapaKlient();
  await bosse.loggaIn('bosse', 'hemligt');
  const adm = db.en("SELECT * FROM medlem WHERE anvandarnamn='admin'");

  const sank = await bosse.anrop('PUT', `/api/medlemmar/${adm.id}`, { roll: 'medlem' });
  assert.equal(sank.status, 403);
  const av = await bosse.anrop('PUT', `/api/medlemmar/${adm.id}`, { aktiv: false });
  assert.equal(av.status, 403);
  const kvar = db.en('SELECT roll, aktiv FROM medlem WHERE id=?', adm.id);
  assert.equal(kvar.roll, 'admin');
  assert.equal(kvar.aktiv, 1);

  // Oförändrad roll följer alltid med från lådan och ska inte stoppa en
  // vanlig rättning.
  const ratta = await bosse.anrop('PUT', `/api/medlemmar/${adm.id}`, { roll: 'admin', telefon: '070-000 00 00' });
  assert.equal(ratta.status, 200);
});

test('backansvarig får INTE lägga någon i en grupp som ger mer än hen har', async () => {
  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Kassagruppen', behorigheter: ['ekonomi'], ytor: ['ekonomi'],
  });
  const bosse = skapaKlient();
  await bosse.loggaIn('bosse');

  const r = await bosse.anrop('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });
  assert.equal(r.status, 403, 'ekonomi är inte backansvarigs att dela ut');

  // Och gruppen syns inte ens i listan: en rad man ändå inte får röra är brus.
  const sedd = await bosse.ok('GET', '/api/tilltrade');
  assert.ok(!sedd.grupper.some((g) => g.id === grupp.id), 'gruppen ska inte visas');
});

test('backansvarig får inte skapa eller ändra grupper', async () => {
  const bosse = skapaKlient();
  await bosse.loggaIn('bosse');
  const skapa = await bosse.anrop('POST', '/api/tilltrade/grupper', { namn: 'Egen grupp' });
  assert.equal(skapa.status, 403);
});

test('en vanlig medlem ser inga grupper alls', async () => {
  const { spara } = db;
  const { hasha } = await import('../server/auth.mjs');
  // En helt orörd medlem: Vera och Viktor har fått rollgolv i proven ovan.
  spara('medlem', {
    anvandarnamn: 'nisse', namn: 'Nisse Nybliven', roll: 'medlem',
    epost: 'nisse@test', losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  const nisse = skapaKlient();
  await nisse.loggaIn('nisse');
  const r = await nisse.anrop('GET', '/api/tilltrade');
  assert.equal(r.status, 403);
});

test('ett rollgolv över den egna nivån går inte att dela ut som medlemskap', async () => {
  const grupp = await admin.ok('POST', '/api/tilltrade/grupper', {
    namn: 'Anläggningslaget', roll_golv: 'anlaggningsansvarig', ytor: ['anlaggning'],
  });
  const bosse = skapaKlient();
  await bosse.loggaIn('bosse');
  const r = await bosse.anrop('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`, { medlem_id: 5 });
  assert.equal(r.status, 403, 'backansvarig kan inte lyfta någon över sig själv');
});

// ---------------------------------------------------------------------------
// Kompetensen är en behörighetsutdelning förklädd till bemanningsnotering
// ---------------------------------------------------------------------------
//
// Fältet heter "vilka positioner medlemmen kan bemanna", men `fik` och
// `uthyrning` ger kassan, uthyrningen och liftkorten. Listan sparades rakt
// in som JSON, utan att någon prövade vare sig nyckeln eller vem som satte
// den — och då går provaDelning() att runda via matrikeln.

test('positionerna finns att sätta kompetens på', async () => {
  // Provdatabasen är tom – positionerna läggs här, med de nycklar
  // BEHORIGHETER faktiskt hänger behörigheter på.
  const { en, spara } = db;
  for (const [nyckel, namn] of [
    ['stora-backen', 'Stora backen'], ['fik', 'Fiket'],
    ['uthyrning', 'Skiduthyrning'], ['snolaggning', 'Snöläggning'], ['bandet', 'Bandet'],
  ]) if (!en('SELECT id FROM position WHERE nyckel=?', nyckel)) spara('position', { nyckel, namn });
  const p = await admin.ok('GET', '/api/positioner');
  for (const n of ['fik', 'uthyrning', 'bandet', 'snolaggning'])
    assert.ok(p.some((x) => x.nyckel === n), `positionen ${n} ska finnas`);
});

test('en kompetens på en position som inte finns vägras', async () => {
  const r = await admin.anrop('PUT', '/api/medlemmar/4', { kompetens: ['vadsomhelst'] });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Okänd position/);

  const lista = await admin.anrop('PUT', '/api/medlemmar/4', { kompetens: 'fik' });
  assert.equal(lista.status, 400, 'kompetensen är en lista');
});

test('kompetensen säger vad den ger', async () => {
  const positioner = await admin.ok('GET', '/api/positioner');
  const fik = positioner.find((p) => p.nyckel === 'fik');
  assert.ok(fik, 'fröet har en fikposition');
  const ger = fik.ger.map((g) => g.nyckel).sort();
  assert.deepEqual(ger, ['kassa', 'liftkort', 'uthyrning'],
    'den som kryssar i Fiket delar ut tre behörigheter');

  const snolaggning = positioner.find((p) => p.nyckel === 'snolaggning');
  if (snolaggning) assert.deepEqual(snolaggning.ger, [], 'snöläggningen är bara bemanning');
});

test('ingen delar ut en kompetens som ger mer än hen själv har', async () => {
  // En ny behörighet som hänger på en kompetensnyckel, för att pröva
  // spärren utan att vänta på att BEHORIGHETER växer.
  const { BEHORIGHETER } = await import('../server/behorighet.mjs');
  BEHORIGHETER.provbehorighet = { roller: ['admin'], kompetens: ['bandet'] };
  try {
    const bosse = skapaKlient();
    await bosse.loggaIn('bosse');           // backansvarig
    const r = await bosse.anrop('PUT', '/api/medlemmar/5', { kompetens: ['bandet'] });
    assert.equal(r.status, 403, 'backansvarig har inte provbehörigheten och kan inte ge bort den');
    assert.match(r.kropp.fel, /har du inte själv/);

    // Administratören står över spärren – någon måste kunna sätta upp det första.
    const a = await admin.anrop('PUT', '/api/medlemmar/5', { kompetens: ['bandet'] });
    assert.ok(a.status < 400, `admin skulle få, gav ${a.status}`);
  } finally {
    delete BEHORIGHETER.provbehorighet;
  }
});

test('en kompetens som ger det man själv har går fortfarande att sätta', async () => {
  const bosse = skapaKlient();
  await bosse.loggaIn('bosse');
  const r = await bosse.anrop('PUT', '/api/medlemmar/5', { kompetens: ['fik', 'stora-backen'] });
  assert.ok(r.status < 400, `backansvarig har kassan själv, gav ${r.status}: ${JSON.stringify(r.kropp)}`);
  assert.deepEqual(r.kropp.kompetens, ['fik', 'stora-backen']);
});

test('dubbletter i kompetenslistan slås ihop', async () => {
  const r = await admin.ok('PUT', '/api/medlemmar/5', { kompetens: ['fik', 'fik', 'uthyrning'] });
  assert.deepEqual(r.kompetens, ['fik', 'uthyrning']);
});
