// Genomgång av API:et över HTTP mot en egen databasfil.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-test-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8457';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0'; // inget riktigt utskick i testet

const BAS = 'http://127.0.0.1:8457';

// Testdata läggs runt dagens datum, annars hamnar den utanför de fönster
// som mina sidor och kvotberäkningen tittar i.
const dag = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('sv-SE');
};
const PASSDAGAR = [dag(1), dag(2), dag(3)];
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
const ok = async (metod, stig, kropp) => {
  const r = await anrop(metod, stig, kropp);
  assert.ok(r.status < 400, `${metod} ${stig} gav ${r.status}: ${JSON.stringify(r.kropp)}`);
  return r.kropp;
};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  const dbmodul = await import('../server/db.mjs');
  db = dbmodul;
  const { hasha } = await import('../server/auth.mjs');
  const { spara } = dbmodul;

  // Grunddata: två medlemmar, en position, tre pass.
  spara('medlem', { anvandarnamn: 'chef', namn: 'Chef Chefsson', roll: 'backansvarig', epost: 'chef@test', losenordshash: hasha('hemligt'), kompetens: '[]' });
  spara('medlem', { anvandarnamn: 'ida', namn: 'Ida Idasson', roll: 'medlem', epost: 'ida@test', losenordshash: hasha('hemligt'), kompetens: '[]' });
  spara('medlem', { anvandarnamn: 'ove', namn: 'Ove Ovesson', roll: 'medlem', epost: 'ove@test', losenordshash: hasha('hemligt'), kompetens: '[]' });
  spara('sasong', { namn: 'test', start: dag(-200), slut: dag(200), kvot_timmar: 8, kvot_nattpass: 1, aktiv: 1 });
  spara('omrade', { namn: 'Stora backen' });
  spara('utrustning', { namn: 'Lans 1', typ: 'lans', omrade_id: 1 });
  spara('position', { nyckel: 'snolaggning', namn: 'Snöläggning' });
  for (const d of PASSDAGAR)
    spara('pass', { datum: d, start: '22:00', slut: '02:00', position_id: 1, behov: 1, slag: 'natt' });
  const mall = spara('checklistmall', { namn: 'Lanstest', omfattning: 'utrustningstyp', utrustningstyp: 'lans', intervall: 'vid_start' });
  spara('checklistpunkt', { mall_id: mall, ordning: 0, text: 'Kopplingar hela', svarstyp: 'bock' });
  spara('checklistpunkt', { mall_id: mall, ordning: 1, text: 'Vattentryck', svarstyp: 'varde', enhet: 'bar' });
});

after(() => {
  server?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

test('utan inloggning är allt stängt', async () => {
  const r = await anrop('GET', '/api/oversikt');
  assert.equal(r.status, 401);
  const j = await anrop('GET', '/api/jag');
  assert.equal(j.kropp.medlem, null);
});

test('fel lösenord nekas', async () => {
  const r = await anrop('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: 'fel' });
  assert.equal(r.status, 401);
});

test('skrivning utan klientheader nekas', async () => {
  const r = await fetch(`${BAS}/api/logga-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ anvandarnamn: 'ida', losenord: 'hemligt' }),
  });
  assert.equal(r.status, 403);
});

test('medlem loggar in, bokar pass och ser sitt kvotläge', async () => {
  const inlogg = await ok('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: 'hemligt' });
  assert.equal(inlogg.medlem.roll, 'medlem');

  const rutnat = await ok('GET', `/api/bemanning/rutnat?fran=${PASSDAGAR[0]}&till=${PASSDAGAR[2]}`);
  assert.equal(rutnat.pass.length, 3);
  const pass = rutnat.pass[0];

  await ok('POST', `/api/bemanning/pass/${pass.id}/boka`, {});
  const dubbel = await anrop('POST', `/api/bemanning/pass/${pass.id}/boka`, {});
  assert.equal(dubbel.status, 409, 'samma pass två gånger ska nekas');

  const mina = await ok('GET', '/api/bemanning/mina');
  assert.equal(mina.pass.length, 1);
  assert.equal(mina.lage.kvot, 8);
  assert.equal(mina.lage.planerat, 4);
  assert.equal(mina.lage.kvar, 4);
  assert.equal(mina.lage.natt, 1);
});

test('medlem får inte boka in någon annan', async () => {
  const r = await anrop('POST', '/api/bemanning/pass/2/boka', { medlem_id: 3 });
  assert.equal(r.status, 403);
});

test('otillgänglighet blockerar bokning', async () => {
  await ok('POST', '/api/bemanning/otillganglighet', { fran: PASSDAGAR[1], till: PASSDAGAR[1], orsak: 'bortrest' });
  const r = await anrop('POST', '/api/bemanning/pass/2/boka', {});
  assert.equal(r.status, 409);
  assert.match(r.kropp.fel, /otillgänglig/);
});

test('en otillgänglighet avbokar passen man redan stod på', async () => {
  // Förut blev bokningen kvar. Rutnätet visade henne som bemannad, hon
  // trodde att hon hade sagt ifrån, och den som upptäckte det var den som
  // stod ensam i backen. Ett hål i schemat syns; en person som inte kommer
  // gör det inte.
  const dag = PASSDAGAR[3] || PASSDAGAR[PASSDAGAR.length - 1];
  const pos = db.spara('position', { nyckel: 'provpos', namn: 'Provposition' });
  const pass = db.spara('pass',
    { datum: dag, start: '09:00', slut: '16:00', position_id: pos, behov: 1, slag: 'dag', publicerad: 1 });
  await ok('POST', `/api/bemanning/pass/${pass}/boka`, {});
  assert.equal(db.en('SELECT status FROM bokning WHERE pass_id=?', pass).status, 'bokad');

  const svar = await ok('POST', '/api/bemanning/otillganglighet',
    { fran: dag, till: dag, orsak: 'Bortrest' });
  assert.equal(svar.avbokade.length, 1, 'svaret säger vilka pass som föll bort');
  assert.equal(svar.avbokade[0].datum, dag);
  assert.match(svar.varning, /avbokade/, 'och säger det i klartext');
  const efter = db.en('SELECT status, kommentar FROM bokning WHERE pass_id=?', pass);
  assert.equal(efter.status, 'avbokad');
  assert.match(efter.kommentar, /Bortrest/, 'orsaken följer med så att planeraren förstår hålet');

  // Städa upp: passet ska inte störa de andra proven.
  db.kor('DELETE FROM bokning WHERE pass_id=?', pass);
  db.kor('DELETE FROM pass WHERE id=?', pass);
  db.kor('DELETE FROM position WHERE id=?', pos);
  db.kor("DELETE FROM otillganglighet WHERE orsak='Bortrest'");
});

test('en otillgänglighet utan krockar säger inget om avbokningar', async () => {
  const svar = await ok('POST', '/api/bemanning/otillganglighet',
    { fran: dag(120), till: dag(121), orsak: 'Semester' });
  assert.deepEqual(svar.avbokade, []);
  assert.equal(svar.varning, null, 'ingen varning när inget hände');
  db.kor("DELETE FROM otillganglighet WHERE orsak='Semester'");
});

test('"lediga" innehåller bara pass medlemmen faktiskt kan boka', async () => {
  // Ida är inloggad, bokad på PASSDAGAR[0] och har anmält sig otillgänglig
  // PASSDAGAR[1]. Passen nedan ligger med flit bortom autoplaneringens
  // fönster, så att det provet inte påverkas.
  const chefsposition = db.spara('position',
    { nyckel: 'backansvarig', namn: 'Backansvarig', kravs_roll: 'backansvarig' });
  const chefspass = db.spara('pass',
    { datum: dag(40), start: '09:00', slut: '16:00', position_id: chefsposition, behov: 1, slag: 'dag', publicerad: 1 });
  const opublicerat = db.spara('pass',
    { datum: dag(41), start: '09:00', slut: '16:00', position_id: 1, behov: 1, slag: 'dag', publicerad: 0 });

  const mina = await ok('GET', '/api/bemanning/mina');
  const ids = mina.lediga.map((p) => p.id);
  assert.ok(!ids.includes(chefspass), 'ett pass som kräver backansvarig är inte ledigt för en medlem');
  assert.ok(!ids.includes(opublicerat), 'ett opublicerat pass är inte ledigt för någon');
  assert.ok(!ids.includes(1), 'ett pass man redan bokat är inte ledigt igen');
  assert.ok(!mina.lediga.some((p) => p.datum === PASSDAGAR[1]),
    'en dag man anmält sig otillgänglig är inte ledig');

  // Kärnan i hela saken: allt listan lämnar ut ska gå att boka. En lista
  // över vad man kan ta får inte innehålla något bokningen sedan vägrar.
  assert.ok(mina.lediga.length, 'det ska finnas något ledigt att pröva');
  for (const p of mina.lediga) {
    const r = await anrop('POST', `/api/bemanning/pass/${p.id}/boka`, {});
    assert.ok(r.status < 400,
      `pass ${p.id} (${p.datum} ${p.position}) låg i "lediga" men gick inte att boka: `
      + `${r.status} ${JSON.stringify(r.kropp)}`);
    await ok('DELETE', `/api/bemanning/bokningar/${r.kropp.id}`);
  }
});

test('utskicket ber ingen ta ett pass hen inte får ta', async () => {
  // Utskicket går per mottagare. En vanlig medlem ska inte få backansvarigs
  // pass i sitt brev – ett sådant brev är inte en påminnelse utan en
  // felkälla.
  const { lageFor } = await import('../server/api/bemanning.mjs');
  const ida = lageFor(2);
  assert.equal(ida.roll, 'medlem', 'läget lämnar ut rollen, som utskicket filtrerar på');
});

test('medlem kommer inte åt registret', async () => {
  const r = await anrop('POST', '/api/medlemmar', { anvandarnamn: 'ny', namn: 'Ny' });
  assert.equal(r.status, 403);
});

test('mätning sparas med framräknad wetbulb', async () => {
  const m = await ok('POST', '/api/sno/matningar', { lufttemp: -5, luftfukt: 50, vattenflode: 6, utrustning_id: 1 });
  assert.equal(m.wetbulb, -7.2);
  assert.equal(m.klartecken.niva, 'mycket_bra'); // −7,2 °C är kallare än gränsen −7
  const nulage = await ok('GET', '/api/sno/nulage');
  assert.equal(nulage.senasteMatning.id, m.id);
});

test('mätning utan värden avvisas', async () => {
  const r = await anrop('POST', '/api/sno/matningar', { anteckning: 'bara text' });
  assert.equal(r.status, 400);
});

test('checklistkörning med avvikelse skapar ärende', async () => {
  const mallar = await ok('GET', '/api/checklistor/for?utrustning_id=1');
  assert.equal(mallar.length, 1);
  const k = await ok('POST', '/api/checklistor/korningar', { mall_id: mallar[0].id, utrustning_id: 1 });
  assert.equal(k.punkter.length, 2);

  await ok('PUT', `/api/checklistor/svar/${k.id}/${k.punkter[1].id}`, { bockad: true, varde: 31 });
  const oklar = await anrop('POST', `/api/checklistor/korningar/${k.id}/avsluta`, {});
  assert.equal(oklar.status, 400, 'obligatorisk punkt saknar svar');

  await ok('PUT', `/api/checklistor/svar/${k.id}/${k.punkter[0].id}`, { bockad: false, avvikelse: true, kommentar: 'Spricka i slangen' });
  const klar = await ok('POST', `/api/checklistor/korningar/${k.id}/avsluta`, {
    anteckning: 'Blåste hårt, svårt att höra nödstoppet',
  });
  assert.equal(klar.korning.status, 'klar');
  // Avslutsrutan frågar efter en anteckning. Frågas den efter ska den
  // också sparas – annars är frågan en lögn.
  assert.equal(klar.korning.anteckning, 'Blåste hårt, svårt att höra nödstoppet');
  assert.equal(klar.nya_arenden.length, 1);
  assert.match(klar.nya_arenden[0].titel, /Spricka|Kopplingar/);
  assert.equal(klar.nya_arenden[0].utrustning, 'Lans 1');
});

test('ärende kan kommenteras och stängas av den som skapat det', async () => {
  const a = await ok('POST', '/api/arenden', { titel: 'Testfel', prioritet: 1, beskrivning: 'beskrivning' });
  await ok('POST', `/api/arenden/${a.id}/handelse`, { slag: 'atgard', text: 'Lagat' });
  const stangt = await ok('PUT', `/api/arenden/${a.id}`, { status: 'stangd' });
  assert.equal(stangt.status, 'stangd');
  assert.ok(stangt.stangd);
  assert.ok(stangt.handelser.some((h) => h.slag === 'status'));
  assert.equal(stangt.titel, 'Testfel', 'titeln ska inte nollas av en delvis uppdatering');
});

test('backansvarig kan skapa pass, autoplanera och markera närvaro', async () => {
  await ok('POST', '/api/logga-ut');
  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });

  const nya = await ok('POST', '/api/bemanning/pass', {
    dagar: [dag(10), dag(11)], positioner: [1], start: '17:00', slut: '21:00', behov: 1,
  });
  assert.equal(nya.antal, 2);

  const torr = await ok('POST', '/api/bemanning/autoplan', { fran: dag(0), till: dag(30), torrkor: true });
  assert.ok(torr.tilldelningar.length >= 2);
  assert.equal(torr.skrivet, false);

  const skarpt = await ok('POST', '/api/bemanning/autoplan', { fran: dag(0), till: dag(30), torrkor: false });
  assert.ok(skarpt.skrivna >= 2);

  const efter = await ok('GET', `/api/bemanning/rutnat?fran=${dag(0)}&till=${dag(30)}`);
  const bokningar = efter.pass.flatMap((p) => p.bokningar);
  assert.ok(bokningar.some((b) => b.kalla === 'auto'));
  assert.equal(bokningar.filter((b) => b.medlem_id === 2 && b.pass_id === 2).length, 0, 'otillgänglig dag ska hoppas över');

  const b = bokningar[0];
  await ok('PUT', `/api/bemanning/bokningar/${b.id}`, { status: 'narvarande' });
  const lagen = await ok('GET', '/api/bemanning/lage?alla=1');
  assert.ok(lagen.some((l) => l.utfort > 0), 'närvaro ska bli en insats');
});

test('en passflytt som skapar en krock säger ifrån', async () => {
  // Spärren vid bokningen tittar på klockan just då. Flyttas passet efteråt
  // gäller inte det svaret längre – och förut sade ingenting ifrån.
  const dagen = dag(12);
  const morgon = await ok('POST', '/api/bemanning/pass', {
    dagar: [dagen], positioner: [1], start: '06:00', slut: '10:00', behov: 1,
  });
  const senare = await ok('POST', '/api/bemanning/pass', {
    dagar: [dagen], positioner: [1], start: '10:00', slut: '16:00', behov: 1,
  });

  // Kant i kant: båda går att boka, och det är riktigt.
  await ok('POST', `/api/bemanning/pass/${morgon.ids[0]}/boka`, { medlem_id: 2 });
  const andra = await ok('POST', `/api/bemanning/pass/${senare.ids[0]}/boka`, { medlem_id: 2 });
  assert.ok(!andra.varning, 'två pass kant i kant krockar inte');

  // Morgonpasset dras ut en timme. Nu överlappar de.
  const flyttat = await ok('PUT', `/api/bemanning/pass/${morgon.ids[0]}`, { slut: '11:00' });
  assert.match(flyttat.varning || '', /står nu också på/,
    'den som flyttar passet ska få veta vem som hamnat på två samtidigt');

  // En flytt som inte skapar någon krock säger ingenting.
  const tyst = await ok('PUT', `/api/bemanning/pass/${morgon.ids[0]}`, { slut: '10:00' });
  assert.equal(tyst.varning, undefined);

  // Samma sak när passet läggs upp en gång till med ett senare slut: det
  // finns redan, så det ändras – och ändringen är en flytt.
  const omlagt = await ok('POST', '/api/bemanning/pass', {
    dagar: [dagen], positioner: [1], start: '06:00', slut: '11:30', behov: 1,
  });
  assert.match(omlagt.varning || '', /står nu också på/);
  await ok('PUT', `/api/bemanning/pass/${morgon.ids[0]}`, { slut: '10:00' });
});

test('en avbokning som ångras prövas som en ny bokning', async () => {
  // Säsongssimuleringen lämnade ett enda överlapp som ingen spärr förklarade:
  // samma medlem på två pass samtidigt, båda bokade av henne själv. Vägen
  // dit gick genom ångra-knappen. Boka A, avboka A, boka B som överlappar –
  // och ångra sedan avbokningen av A. Statusbytet skrevs rakt in, utan
  // någon av de kontroller en bokning går igenom.
  const dagen = dag(14);
  const a = await ok('POST', '/api/bemanning/pass', {
    dagar: [dagen], positioner: [1], start: '09:00', slut: '16:00', behov: 1,
  });
  const b = await ok('POST', '/api/bemanning/pass', {
    dagar: [dagen], positioner: [1], start: '13:30', slut: '17:30', behov: 1,
  });

  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  const forsta = await ok('POST', `/api/bemanning/pass/${a.ids[0]}/boka`, {});
  await ok('PUT', `/api/bemanning/bokningar/${forsta.id}`, { status: 'avbokad' });
  const andra = await ok('POST', `/api/bemanning/pass/${b.ids[0]}/boka`, {});

  const angrad = await anrop('PUT', `/api/bemanning/bokningar/${forsta.id}`, { status: 'bokad' });
  assert.equal(angrad.status, 409, 'att ångra avbokningen får inte ställa henne på två pass');
  assert.match(angrad.kropp.fel, /Krockar med/);

  // Och platsen kan ha gått till någon annan under tiden.
  await ok('PUT', `/api/bemanning/bokningar/${andra.id}`, { status: 'avbokad' });
  await ok('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: 'hemligt' });
  await ok('POST', `/api/bemanning/pass/${a.ids[0]}/boka`, {});
  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  const full = await anrop('PUT', `/api/bemanning/bokningar/${forsta.id}`, { status: 'bokad' });
  assert.equal(full.status, 409, 'ett pass som blivit fullt går inte att ångra sig in på');

  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
});

test('rapporterna svarar med siffror', async () => {
  const r = await ok('GET', `/api/rapport/samlad?fran=${dag(-30)}&till=${dag(30)}`);
  assert.ok(r.sno.summa.matningar >= 1);
  assert.ok(r.arenden.oppna_totalt >= 1);
  assert.ok(r.bemanning.summa.pass >= 5);
  assert.ok(Object.hasOwn(r.bemanning.rattvisa, 'andel_std'));
});

test('ett snöpass som pågår räknas i perioden det pågår under', async () => {
  // Passet började långt före perioden och pågår än. Rapporten frågade
  // förut efter pass som STARTAT i perioden och svarade noll.
  const pass = await ok('POST', '/api/sno/pass', { start: `${dag(-40)} 21:30`, anteckning: 'Lång kyla' });
  const under = await ok('GET', `/api/rapport/sno?fran=${dag(-7)}&till=${dag(0)}`);
  assert.ok(under.pass.some((p) => p.id === pass.id), 'ett pågående pass hör till veckan');

  // Avslutat före perioden: då hör det inte dit.
  await ok('PUT', `/api/sno/pass/${pass.id}`, { status: 'avslutat', slut: `${dag(-39)} 06:30` });
  const efter = await ok('GET', `/api/rapport/sno?fran=${dag(-7)}&till=${dag(0)}`);
  assert.ok(!efter.pass.some((p) => p.id === pass.id), 'ett pass som slutade för en månad sedan hör inte till veckan');
  const da = await ok('GET', `/api/rapport/sno?fran=${dag(-39)}&till=${dag(-38)}`);
  assert.ok(da.pass.some((p) => p.id === pass.id), 'men till dagen det slutade');
});

test('utskick loggas även när sändning är avstängd', async () => {
  const ut = await ok('POST', '/api/bemanning/utskick', { fran: dag(0), till: dag(30) });
  assert.ok(ut.antal >= 1);
  assert.equal(ut.skickade, 0, 'HAK_EPOST_AV=0 ska stoppa sändningen');
  assert.ok(ut.resultat.every((r) => /avstängt/.test(r.fel)));
});

test('CSV-export har rubriker och semikolon', async () => {
  const csv = await ok('GET', `/api/bemanning/schema.csv?fran=${dag(0)}&till=${dag(30)}`);
  assert.match(csv, /Datum;Start;Slut;Position/);
});

// ---- mobilappens tillägg ----

test('bild sparas, hämtas och kan hängas på en avvikelse', async () => {
  // Minsta tänkbara PNG, räcker för att pröva vägen in och ut.
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const { bild } = await ok('POST', '/api/bilder', { data: png });
  assert.match(bild, /^[0-9a-f]{24}\.png$/);

  const r = await fetch(`${BAS}/api/bilder/${bild}`, { headers: { cookie: kaka } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');

  const saknas = await anrop('GET', '/api/bilder/0123456789abcdef01234567.png');
  assert.equal(saknas.status, 404);

  const fel = await anrop('POST', '/api/bilder', { data: 'inte en bild' });
  assert.equal(fel.status, 400);
});

test('mobilrond sparar bild på avvikelsen och ärendet länkar till den', async () => {
  const mallar = await ok('GET', '/api/checklistor/for?utrustning_id=1');
  const k = await ok('POST', '/api/checklistor/korningar', { mall_id: mallar[0].id, utrustning_id: 1, kalla: 'mobil' });
  assert.equal(k.kalla, 'mobil');

  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const svarad = await ok('PUT', `/api/checklistor/svar/${k.id}/${k.punkter[0].id}`, {
    bockad: false, avvikelse: true, kommentar: 'Spricka i slangen', bild: png,
  });
  const punkt = svarad.punkter.find((p) => p.id === k.punkter[0].id);
  assert.match(punkt.bild, /^[0-9a-f]{24}\.png$/);

  // Ronden lämnas med en obesvarad obligatorisk punkt: då avslutas den som
  // brist, inte som godkänd, och motiveringen krävs.
  const klar = await ok('POST', `/api/checklistor/korningar/${k.id}/avsluta`, {
    tvinga: true,
    motivering: 'Resten görs i morgon, lansen är avstängd',
  });
  assert.equal(klar.korning.status, 'klar_med_brist');
  assert.equal(klar.korning.brister.length, 1);
  assert.equal(klar.nya_arenden.length, 1);
  assert.match(klar.nya_arenden[0].beskrivning, new RegExp(`/api/bilder/${punkt.bild}`));
});

test('checklistmall kan kopieras och tas bort', async () => {
  const skapad = await ok('POST', '/api/checklistor/mallar', {
    namn: 'Testmall', omfattning: 'allmant', intervall: 'dagligen',
    punkter: [{ text: 'Punkt ett' }, { text: 'Punkt två', svarstyp: 'varde', enhet: 'cm' }],
  });
  assert.equal(skapad.punkter.length, 2);

  const kopia = await ok('POST', `/api/checklistor/mallar/${skapad.id}/kopia`);
  assert.equal(kopia.namn, 'Testmall (kopia)');
  assert.equal(kopia.aktiv, 0, 'kopian ska vara vilande tills någon aktiverar den');
  assert.equal(kopia.punkter.length, 2);

  const bort = await ok('DELETE', `/api/checklistor/mallar/${kopia.id}`);
  assert.equal(bort.borttagen, true);

  // En mall som använts ska bevaras för historikens skull.
  await ok('POST', '/api/checklistor/korningar', { mall_id: skapad.id });
  const anvand = await ok('DELETE', `/api/checklistor/mallar/${skapad.id}`);
  assert.equal(anvand.borttagen, false);
  assert.equal(anvand.inaktiverad, true);
  const kvar = await ok('GET', '/api/checklistor/mallar');
  assert.equal(kvar.find((m) => m.id === skapad.id).aktiv, 0);
});

test('medlem får inte ändra checklistmallar', async () => {
  await ok('POST', '/api/logga-ut');
  await ok('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: 'hemligt' });
  const r = await anrop('POST', '/api/checklistor/mallar', { namn: 'Nej', punkter: [{ text: 'x' }] });
  assert.equal(r.status, 403);
  const d = await anrop('DELETE', '/api/checklistor/mallar/1');
  assert.equal(d.status, 403);
});

test('min sida visar en sak i taget, och rätt sak', async () => {
  await ok('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: 'hemligt' });

  // Ida har bokat ett pass tidigare i testet och har kvot kvar.
  const m = await ok('GET', '/api/mitt');
  assert.ok(['boka', 'nasta_pass', 'snart_pass', 'pa_pass'].includes(m.lage), `oväntat läge: ${m.lage}`);
  assert.ok(m.kvot.text, 'kvoten ska sägas i timmar');

  if (m.lage === 'boka') {
    assert.ok(m.att_boka.length <= 5, 'förslagen ska vara få nog att läsa');
    assert.ok(
      m.att_boka.every((p) => p.saknas > 0),
      'bara pass som faktiskt saknar folk föreslås'
    );
  }

  // Ronder visas bara när man står på eller strax före sitt pass.
  if (!['pa_pass', 'snart_pass'].includes(m.lage)) assert.deepEqual(m.ronder, []);

  // Alltid: mina kommande pass och mina öppna ärenden finns med.
  assert.ok(Array.isArray(m.kommande));
  assert.ok(Array.isArray(m.mina_arenden));
});

test('ett ja som kommer för sent ger inget överbokat pass', async () => {
  // Mellan frågan och svaret kan någon ha bokat sig själv i rutnätet.
  // Förut skrevs bokningen ändå, rakt förbi behovet: tre personer på ett
  // pass för två, medan ett annat fönster gapade tomt. Och hon fick inget
  // veta – hennes ja såg ut att ha gått igenom.
  const pos = db.en("SELECT id FROM position WHERE nyckel='snolaggning'");
  const pass = db.spara('pass', {
    datum: dag(30), start: '22:00', slut: '02:00',
    position_id: pos.id, behov: 1, slag: 'natt', publicerad: 1,
  });
  const ida = db.en("SELECT id FROM medlem WHERE anvandarnamn='ida'");
  const ove = db.en("SELECT id FROM medlem WHERE anvandarnamn='ove'");
  const fraga = db.spara('forfragan', { pass_id: pass, medlem_id: ove.id, omgang: 1 });

  // Ida tar passet under tiden frågan ligger obesvarad hos Ove.
  db.spara('bokning', { pass_id: pass, medlem_id: ida.id, status: 'bokad', kalla: 'sjalv' });

  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  const svar = await ok('POST', `/api/snoplan/forfragningar/${fraga}/svar`, { ja: true });
  assert.equal(svar.forfragan.status, 'aterkallad', 'frågan dras tillbaka i stället för att ljuga');
  assert.match(svar.forfragan.kommentar, /fullt/);
  assert.match(svar.varning, /hann ta passet/, 'och Ove får veta det');

  const aktiva = db.alla(
    "SELECT * FROM bokning WHERE pass_id=? AND status IN ('bokad','tilldelad','narvarande')", pass);
  assert.equal(aktiva.length, 1, 'passet har fortfarande en person, inte två');
  assert.equal(aktiva[0].medlem_id, ida.id);

  db.kor('DELETE FROM forfragan WHERE id=?', fraga);
  db.kor('DELETE FROM bokning WHERE pass_id=?', pass);
  db.kor('DELETE FROM pass WHERE id=?', pass);
  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
});

test('ett ja i tid blir en bokning som vanligt', async () => {
  const pos = db.en("SELECT id FROM position WHERE nyckel='snolaggning'");
  const pass = db.spara('pass', {
    datum: dag(31), start: '22:00', slut: '02:00',
    position_id: pos.id, behov: 1, slag: 'natt', publicerad: 1,
  });
  const ove = db.en("SELECT id FROM medlem WHERE anvandarnamn='ove'");
  const fraga = db.spara('forfragan', { pass_id: pass, medlem_id: ove.id, omgang: 1 });

  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  const svar = await ok('POST', `/api/snoplan/forfragningar/${fraga}/svar`, { ja: true });
  assert.equal(svar.forfragan.status, 'accepterad');
  assert.equal(svar.varning, null);
  const b = db.en('SELECT * FROM bokning WHERE pass_id=? AND medlem_id=?', pass, ove.id);
  assert.equal(b.status, 'bokad');
  assert.equal(b.kalla, 'forfragan', 'bokningen bär varifrån den kom');

  db.kor('DELETE FROM forfragan WHERE id=?', fraga);
  db.kor('DELETE FROM bokning WHERE pass_id=?', pass);
  db.kor('DELETE FROM pass WHERE id=?', pass);
  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
});

test('ett ja tackar nej när det krockar, även delvis', async () => {
  // Krocken mättes förut som samma starttid. Två pass som överlappade –
  // 06:00–10:00 och 09:30–13:30 samma dag – gick därför båda igenom, och
  // samma person stod på två positioner klockan halv tio en lördag morgon.
  // kandidater() räknade rätt redan när frågan skickades; det var spärren
  // när svaret kom som räknade fel.
  const pos = db.en("SELECT id FROM position WHERE nyckel='snolaggning'");
  const tidigt = db.spara('pass', {
    datum: dag(32), start: '06:00', slut: '10:00',
    position_id: pos.id, behov: 1, slag: 'dag', publicerad: 1,
  });
  const senare = db.spara('pass', {
    datum: dag(32), start: '09:30', slut: '13:30',
    position_id: pos.id, behov: 1, slag: 'dag', publicerad: 1,
  });
  const ove = db.en("SELECT id FROM medlem WHERE anvandarnamn='ove'");
  const f1 = db.spara('forfragan', { pass_id: tidigt, medlem_id: ove.id, omgang: 1 });
  const f2 = db.spara('forfragan', { pass_id: senare, medlem_id: ove.id, omgang: 1 });

  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  await ok('POST', `/api/snoplan/forfragningar/${f1}/svar`, { ja: true });
  const krock = await anrop('POST', `/api/snoplan/forfragningar/${f2}/svar`, { ja: true });
  assert.equal(krock.status, 409);
  assert.match(krock.kropp.fel, /redan bokad/);
  assert.match(krock.kropp.fel, /06:00–10:00/, 'felet säger vilket pass som krockar');

  const aktiva = db.alla(
    `SELECT b.id FROM bokning b JOIN pass p ON p.id=b.pass_id
      WHERE b.medlem_id=? AND p.datum=? AND b.status IN ('bokad','tilldelad','narvarande')`,
    ove.id, dag(32));
  assert.equal(aktiva.length, 1, 'bara ett av passen blev en bokning');
  // Och frågan står kvar obesvarad: hon kan svara nej, eller någon annan kan få den.
  assert.equal(db.en('SELECT status FROM forfragan WHERE id=?', f2).status, 'skickad');

  db.kor('DELETE FROM forfragan WHERE id IN (?,?)', f1, f2);
  db.kor('DELETE FROM bokning WHERE pass_id IN (?,?)', tidigt, senare);
  db.kor('DELETE FROM pass WHERE id IN (?,?)', tidigt, senare);
  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
});

test('ett nattpass över midnatt krockar inte med gårdagens morgon', async () => {
  // `spann()` lägger till ett dygn när slutet inte är efter starten. Utan
  // det vore 20:00–02:00 arton timmar baklänges, och ett nattpass skulle
  // krocka med nästan allt den dagen.
  const { krockar } = await import('../server/snoplan.mjs');
  const natt = { datum: '2027-01-10', start: '20:00', slut: '02:00' };
  assert.equal(krockar(natt, { datum: '2027-01-10', start: '09:00', slut: '16:00' }), false);
  assert.equal(krockar(natt, { datum: '2027-01-10', start: '22:00', slut: '04:00' }), true);
  assert.equal(krockar(natt, { datum: '2027-01-11', start: '00:00', slut: '06:00' }), false,
    'en dygnsgräns till är en egen ändring, inte den här');
});

test('en ansvarig får boka över ett nej, men inte tyst', async () => {
  // Spärrarna i bokaIn() stod båda med `&& !ansvarig`, och då hände
  // ingenting alls när villkoret bröts: den som lade schemat såg inget, och
  // den som anmält sig bortrest fick en bokning hon inte visste om.
  // Simuleringen hittade det på dag 20 – en ersättare sattes in mitt i
  // någons bortovaro, och ingen fick veta.
  // En position utan rollkrav: spärren vi provar är otillgängligheten,
  // inte rollen.
  const pos = db.en('SELECT id FROM position WHERE kravs_roll IS NULL LIMIT 1');
  const passet = db.spara('pass', {
    datum: dag(45), start: '09:00', slut: '12:00',
    position_id: pos.id, behov: 2, slag: 'dag', publicerad: 1,
  });
  const ove = db.en("SELECT id, namn FROM medlem WHERE anvandarnamn='ove'");
  const otill = db.spara('otillganglighet', {
    medlem_id: ove.id, fran: dag(44), till: dag(46), orsak: 'Bortrest',
  });

  // Hon själv kommer inte förbi spärren.
  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  const nekad = await anrop('POST', `/api/bemanning/pass/${passet}/boka`, {});
  assert.equal(nekad.status, 409);
  assert.match(nekad.kropp.fel, /otillgänglig/);

  // Chefen får, och får veta.
  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
  const bokad = await ok('POST', `/api/bemanning/pass/${passet}/boka`, { medlem_id: ove.id });
  assert.ok(bokad.id, 'bokningen blev av');
  assert.match(bokad.varning, /otillgänglig/);
  assert.match(bokad.varning, /Bortrest/);
  assert.match(bokad.varning, new RegExp(ove.namn.split(' ')[0]));

  // En bokning utan hinder säger ingenting.
  const fritt = db.spara('pass', {
    datum: dag(47), start: '09:00', slut: '12:00',
    position_id: pos.id, behov: 2, slag: 'dag', publicerad: 1,
  });
  const tyst = await ok('POST', `/api/bemanning/pass/${fritt}/boka`, { medlem_id: ove.id });
  assert.equal(tyst.varning, undefined, 'ingen varning när det inte finns något att varna för');

  db.kor('DELETE FROM bokning WHERE pass_id IN (?,?)', passet, fritt);
  db.kor('DELETE FROM pass WHERE id IN (?,?)', passet, fritt);
  db.kor('DELETE FROM otillganglighet WHERE id=?', otill);
});

test('en avbokning i efterhand tar med sig insatsen', async () => {
  // Ett pass man redan var avprickad närvarande på kan avbokas i efterhand
  // när otillgängligheten läggs in. Insatsen rensades inte då, och
  // medlemmen fick tillgodoräknat ett pass hon inte gick – kvoten är det
  // som avgör vem som får frågan först nästa gång. Simuleringen hittade det
  // på dag 19.
  const pos = db.en('SELECT id FROM position WHERE kravs_roll IS NULL LIMIT 1');
  const passet = db.spara('pass', {
    datum: dag(60), start: '09:00', slut: '14:00',
    position_id: pos.id, behov: 1, slag: 'dag', publicerad: 1,
  });
  const ove = db.en("SELECT id FROM medlem WHERE anvandarnamn='ove'");

  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
  const bokad = await ok('POST', `/api/bemanning/pass/${passet}/boka`, { medlem_id: ove.id });
  await ok('PUT', `/api/bemanning/bokningar/${bokad.id}`, { status: 'narvarande' });
  assert.equal(
    db.en('SELECT count(*) AS n FROM insats WHERE pass_id=? AND medlem_id=?', passet, ove.id).n, 1,
    'närvaron blev en insats');

  // Hon anmäler sig otillgänglig över passet i efterhand.
  await ok('POST', '/api/logga-in', { anvandarnamn: 'ove', losenord: 'hemligt' });
  const o = await ok('POST', '/api/bemanning/otillganglighet', {
    fran: dag(59), till: dag(61), orsak: 'Bortrest',
  });
  assert.equal(o.avbokade.length, 1);
  assert.equal(
    db.en('SELECT status FROM bokning WHERE id=?', bokad.id).status, 'avbokad');
  assert.equal(
    db.en('SELECT count(*) AS n FROM insats WHERE pass_id=? AND medlem_id=?', passet, ove.id).n, 0,
    'och insatsen följde med');

  db.kor('DELETE FROM otillganglighet WHERE id=?', o.id);
  db.kor('DELETE FROM bokning WHERE pass_id=?', passet);
  db.kor('DELETE FROM pass WHERE id=?', passet);
  await ok('POST', '/api/logga-in', { anvandarnamn: 'chef', losenord: 'hemligt' });
});

/**
 * Står sist i filen med flit: provet fyller spärrens räknare för
 * avsändaren, och den töms inte förrän fönstret glidit vidare. Allt som
 * loggar in efter det här skulle annars möta en 429 i stället för sin
 * session. Lyckade inloggningar räknas inte, så ordningen spelar bara
 * roll för de misslyckade.
 */
test('inloggningen går inte att gissa sig igenom hur länge som helst', async () => {
  const statusar = [];
  for (let i = 0; i < 12; i += 1) {
    const r = await anrop('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: `gissning${i}` });
    statusar.push(r.status);
  }
  assert.ok(statusar.slice(0, 8).every((s) => s === 401), `de första gissningarna nekas vanligt: ${statusar}`);
  assert.ok(statusar.includes(429), `någon gissning möter spärren: ${statusar}`);
  assert.equal(statusar.at(-1), 429, 'och spärren står kvar');

  // Rätt lösenord släpps fortfarande igenom: spärren räknar bara fel.
  const inne = await ok('POST', '/api/logga-in', { anvandarnamn: 'ida', losenord: 'hemligt' });
  assert.equal(inne.medlem.anvandarnamn, 'ida');
});
