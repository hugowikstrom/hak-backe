// Medlemsavgifter: debitering, betalning, eftergift och påminnelser.
//
// Tabellen fanns sedan början och fylldes aldrig. Det som provas är de
// gränser som gör rutinen pålitlig nog att ersätta kalkylarket: att
// avgiften bär sitt eget belopp, att en omkörning inte skriver om något,
// och att en bokförd intäkt inte går att radera med ett klick.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-avgifter-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8486';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const BAS = 'http://127.0.0.1:8486';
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

const SASONG = '2026/27';
let kassor;
let vera;
const ID = {};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const { spara, kor } = db;

  const medlem = (anvandarnamn, namn, extra = {}) =>
    spara('medlem', {
      anvandarnamn, namn, roll: 'medlem', epost: `${anvandarnamn}@test`,
      losenordshash: hasha('hemligt'), kompetens: '[]', kategori: 'aktiv', ...extra,
    });

  ID.karin = medlem('karin', 'Karin Kassör');
  ID.vera = medlem('vera', 'Vera Vuxen', { fodelsedatum: '1985-03-04' });
  // Ungdom: 16 år vid säsongens början.
  ID.ulla = medlem('ulla', 'Ulla Ungdom', { fodelsedatum: '2010-05-20' });
  // Barn utan egen adress – brevet ska gå till målsmannen.
  ID.bosse = medlem('bosse', 'Bosse Barn', {
    fodelsedatum: '2017-02-10', epost: null, malsman_epost: 'foralder@test',
  });
  ID.stig = medlem('stig', 'Stig Stödmedlem', { kategori: 'stod' });
  ID.hedda = medlem('hedda', 'Hedda Heders', { kategori: 'heders' });
  ID.ulf = medlem('ulf', 'Ulf Utträdd', { kategori: 'aktiv' });
  kor('UPDATE medlem SET aktiv=0 WHERE id=?', ID.ulf);
  // En kategori utan taxa, så att rapporten om "vem blir inte debiterad"
  // har något att rapportera.
  ID.lena = medlem('lena', 'Lena Ledare', { kategori: 'ledare' });

  spara('uppdrag', { medlem_id: ID.karin, slag: 'kassor', fran: '2026-01-01' });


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

// ---------------------------------------------------------------------------
// Taxan
// ---------------------------------------------------------------------------

test('avgifterna är kassörens, men var och en ser sin egen', async () => {
  const r = await vera.anrop('GET', '/api/avgifter');
  assert.equal(r.status, 403);
  const mina = await vera.ok('GET', '/api/avgifter/mina');
  assert.deepEqual(mina.avgifter, []);
  await kassor.ok('GET', '/api/avgifter');
});

test('taxan läggs per kategori, med en valfri åldersgräns', async () => {
  for (const t of [
    { kategori: 'aktiv', belopp_ore: 40000, benamning: 'Aktiv vuxen', forfallodag: '2026-11-30' },
    { kategori: 'aktiv', belopp_ore: 25000, max_alder: 20, benamning: 'Aktiv ungdom', forfallodag: '2026-11-30' },
    { kategori: 'stod', belopp_ore: 15000, forfallodag: '2026-11-30' },
    { kategori: 'heders', belopp_ore: 0, benamning: 'Hedersmedlem, avgiftsfri' },
  ]) await kassor.ok('POST', '/api/avgifter/taxa', { sasong: SASONG, ...t });

  const r = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  assert.equal(r.taxor.length, 4);
  // Den mest specifika först i listan: ungdom före vuxen.
  const aktiva = r.taxor.filter((t) => t.kategori === 'aktiv');
  assert.equal(aktiva[0].max_alder, 20);
});

test('samma taxa läggs inte två gånger', async () => {
  const r = await kassor.anrop('POST', '/api/avgifter/taxa', {
    sasong: SASONG, kategori: 'stod', belopp_ore: 1,
  });
  assert.equal(r.status, 409);
});

test('en negativ avgift vägras', async () => {
  const r = await kassor.anrop('POST', '/api/avgifter/taxa', {
    sasong: SASONG, kategori: 'provapa', belopp_ore: -100,
  });
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------
// Debiteringen
// ---------------------------------------------------------------------------

test('torrkörningen visar vad som skulle hända och skriver ingenting', async () => {
  const r = await kassor.ok('POST', '/api/avgifter/debitera', {
    sasong: SASONG, pa: '2026-10-01',
  });
  assert.equal(r.skrivet, false);
  // Karin, Vera, Ulla, Bosse, Stig, Hedda, Lena = 7 aktiva. Lena saknar taxa.
  assert.equal(r.nya.length, 6, JSON.stringify(r.nya.map((n) => n.namn)));
  assert.ok(!r.nya.some((n) => n.namn === 'Ulf Utträdd'), 'en inaktiv medlem debiteras inte');
  assert.deepEqual(r.utan_taxa.map((u) => u.namn), ['Lena Ledare']);

  const efter = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  assert.equal(efter.avgifter.length, 0, 'torrkörningen skrev inget');
});

test('åldern avgör vilken taxa som gäller, räknad på säsongens dag', async () => {
  const r = await kassor.ok('POST', '/api/avgifter/debitera', { sasong: SASONG, pa: '2026-10-01' });
  const belopp = Object.fromEntries(r.nya.map((n) => [n.namn, n.belopp_ore]));
  assert.equal(belopp['Vera Vuxen'], 40000, '41 år → vuxentaxa');
  assert.equal(belopp['Ulla Ungdom'], 25000, '16 år → ungdomstaxa');
  assert.equal(belopp['Bosse Barn'], 25000, '9 år → ungdomstaxa');
  assert.equal(belopp['Karin Kassör'], 40000, 'utan födelsedatum blir det vuxentaxan');
  assert.equal(belopp['Stig Stödmedlem'], 15000);
  assert.equal(belopp['Hedda Heders'], 0);
});

test('debiteringen skapar fordringarna, och en avgiftsfri blir eftergiven direkt', async () => {
  const r = await kassor.ok('POST', '/api/avgifter/debitera', {
    sasong: SASONG, pa: '2026-10-01', torrkor: false,
  });
  assert.equal(r.skrivet, true);
  assert.equal(r.antal, 6);
  assert.equal(r.summa_ore, 40000 + 25000 + 25000 + 40000 + 15000 + 0);

  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const hedda = lista.avgifter.find((a) => a.namn === 'Hedda Heders');
  assert.equal(hedda.status, 'eftergiven', 'en avgiftsfri medlem står inte som skyldig');
  assert.match(hedda.anteckning, /Avgiftsfri/);
  assert.equal(lista.lage.obetalda, 5);
  assert.equal(lista.lage.utestaende_ore, 145000);
});

test('en omkörning rör inte det som redan finns', async () => {
  const { spara } = db;
  spara('medlem', {
    anvandarnamn: 'nina', namn: 'Nina Ny', roll: 'medlem', epost: 'nina@test',
    losenordshash: 'x', kompetens: '[]', kategori: 'aktiv',
  });
  const r = await kassor.ok('POST', '/api/avgifter/debitera', {
    sasong: SASONG, pa: '2026-10-01', torrkor: false,
  });
  assert.equal(r.antal, 1, 'bara den nya medlemmen');
  assert.equal(r.fanns, 6);

  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  assert.equal(lista.avgifter.length, 7);
});

test('debitering utan taxa vägras med besked', async () => {
  const r = await kassor.anrop('POST', '/api/avgifter/debitera', { sasong: '2099/00' });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Lägg taxan först/);
});

test('en höjd taxa ändrar inte vad som redan debiterats', async () => {
  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const taxa = lista.taxor.find((t) => t.kategori === 'aktiv' && t.max_alder == null);
  await kassor.ok('PUT', `/api/avgifter/taxa/${taxa.id}`, { belopp_ore: 50000 });
  const efter = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  assert.equal(efter.avgifter.find((a) => a.namn === 'Vera Vuxen').belopp_ore, 40000,
    'fordran bär sitt eget belopp');
  // Men nästa medlem får den nya taxan.
  await kassor.ok('PUT', `/api/avgifter/taxa/${taxa.id}`, { belopp_ore: 40000 });
});

// ---------------------------------------------------------------------------
// Betalningen
// ---------------------------------------------------------------------------

test('en betalning bokförs och syns i läget', async () => {
  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const a = lista.avgifter.find((x) => x.namn === 'Vera Vuxen');
  ID.veras_avgift = a.id;
  const r = await kassor.ok('POST', `/api/avgifter/${a.id}/betald`, {
    betalsatt: 'swish', datum: '2026-11-02',
  });
  assert.equal(r.avgift.status, 'betald');
  assert.ok(r.avgift.betald_tid);
  assert.ok(r.verifikation.id, 'verifikationen skapas');
  assert.equal(r.avgift.verifikation_id, r.verifikation.id);
  assert.equal(r.lage.betalda, 1);
  assert.equal(r.lage.betalt_ore, 40000);
  assert.equal(r.lage.utestaende_ore, 145000 - 40000 + 40000, 'Nina tillkom i omkörningen');
});

test('samma avgift betalas inte två gånger', async () => {
  const r = await kassor.anrop('POST', `/api/avgifter/${ID.veras_avgift}/betald`, { betalsatt: 'swish' });
  assert.equal(r.status, 409);
  assert.match(r.kropp.fel, /redan betalat/);
});

test('två säsongers avgifter samma dag är en ikappbetalning, inte en dubblett', async () => {
  // En medlem som betalar två år på en gång betalar två gånger samma
  // belopp samma dag. Datum- och beloppsjämförelsen i bokföringen skulle
  // kalla det en dubblett; här är det rätt, och går igenom med en
  // varning i stället för ett avslag.
  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const karin = lista.avgifter.find((x) => x.namn === 'Karin Kassör');
  const forst = await kassor.ok('POST', `/api/avgifter/${karin.id}/betald`, { datum: '2026-11-05' });
  assert.equal(forst.varning, null, 'den första är obemärkt');

  const { spara } = db;
  const extra = spara('medlemsavgift', {
    medlem_id: karin.medlem_id, sasong: '2027/28', belopp_ore: 40000, status: 'obetald',
  });
  const andra = await kassor.ok('POST', `/api/avgifter/${extra}/betald`, { datum: '2026-11-05' });
  assert.equal(andra.avgift.status, 'betald');
  assert.ok(andra.verifikation.id, 'och bokförs på riktigt');
  assert.match(andra.varning, /en till inbetalning/, 'men kassören får veta om det');
});

test('en bokförd avgift går inte att ångra eller radera härifrån', async () => {
  const back = await kassor.anrop('PUT', `/api/avgifter/${ID.veras_avgift}`, { status: 'obetald' });
  assert.equal(back.status, 409);
  assert.match(back.kropp.fel, /bokförd/);

  const bort = await kassor.anrop('DELETE', `/api/avgifter/${ID.veras_avgift}`);
  assert.equal(bort.status, 409);
});

test('betald sätts inte för hand – den ska bokföras', async () => {
  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const stig = lista.avgifter.find((x) => x.namn === 'Stig Stödmedlem');
  const r = await kassor.anrop('PUT', `/api/avgifter/${stig.id}`, { status: 'betald' });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /knappen Betald/);
});

test('en avgift går att efterge med en anteckning', async () => {
  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const stig = lista.avgifter.find((x) => x.namn === 'Stig Stödmedlem');
  const r = await kassor.ok('PUT', `/api/avgifter/${stig.id}`, {
    status: 'eftergiven', anteckning: 'Långtidssjukskriven, styrelsebeslut § 7.',
  });
  assert.equal(r.avgift.status, 'eftergiven');
  assert.match(r.avgift.anteckning, /§ 7/);
  // Vera och Karin har betalat 40 000 var, Stig är eftergiven med 15 000,
  // Nina tillkom med 40 000.
  assert.equal(r.lage.utestaende_ore, 90000);
});

// ---------------------------------------------------------------------------
// Påminnelsen
// ---------------------------------------------------------------------------

test('påminnelsen går bara till den som passerat sin förfallodag', async () => {
  // Förfallodagen 2026-11-30 har passerat (vi är senare än så i provet).
  const r = await kassor.ok('POST', '/api/avgifter/paminnelse', { sasong: SASONG });
  assert.ok(r.antal >= 3, `väntade minst tre mottagare, fick ${r.antal}`);
  const namn = r.resultat.map((x) => x.namn);
  assert.ok(!namn.includes('Vera Vuxen'), 'den som betalat påminns inte');
  assert.ok(!namn.includes('Hedda Heders'), 'en eftergiven avgift påminns inte');
  assert.ok(!namn.includes('Stig Stödmedlem'), 'en eftergiven avgift påminns inte');
  assert.ok(namn.includes('Ulla Ungdom'));
});

test('brevet till ett barn går till målsmannen', async () => {
  const lista = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const bosse = lista.avgifter.find((a) => a.namn === 'Bosse Barn');
  assert.equal(bosse.epost_till, 'foralder@test', 'en påminnelse till en nioåring kommer inte fram');
  const logg = db.alla("SELECT * FROM epostlogg WHERE slag='medlemsavgift' ORDER BY id DESC LIMIT 20");
  assert.ok(logg.some((l) => l.till === 'foralder@test'), 'brevet gick till målsmannen');
});

test('ett brev som inte gick fram räknas inte som en påminnelse', async () => {
  // Utskicket är avstängt i provet, så sändningen misslyckas. Räknaren
  // ska stå kvar: annars tar påminnelserna slut mot en död adress utan
  // att någon människa någonsin fått ett brev.
  const efter = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  const ulla = efter.avgifter.find((a) => a.namn === 'Ulla Ungdom');
  assert.equal(ulla.paminnelser, 0, 'brevet gick inte fram, alltså ingen påminnelse');
  assert.equal(ulla.paminnelse_tid, null);
  // Men försöket står i e-postloggen, så att det går att felsöka.
  const logg = db.alla("SELECT * FROM epostlogg WHERE slag='medlemsavgift'");
  assert.ok(logg.length >= 3, 'försöken loggas');
  assert.ok(logg.every((l) => l.fel), 'och bär skälet de misslyckades av');
});

test('påminnelserna tar slut vid taket', async () => {
  const { kor } = db;
  const efter = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  for (const a of efter.avgifter.filter((x) => x.status === 'obetald'))
    kor('UPDATE medlemsavgift SET paminnelser=3 WHERE id=?', a.id);

  const slut = await kassor.ok('POST', '/api/avgifter/paminnelse', { sasong: SASONG });
  assert.equal(slut.antal, 0, 'den som fått tre brev får inte ett fjärde');
  assert.match(slut.skal, /påminna|förfallodag/);

  // Taket går att höja för den som vill driva in på allvar.
  const mer = await kassor.ok('POST', '/api/avgifter/paminnelse', {
    sasong: SASONG, max_paminnelser: 5,
  });
  assert.ok(mer.antal > 0, 'ett höjt tak släpper igenom');
});

test('den utan e-postadress räknas, så att någon kan ringa', async () => {
  const { kor } = db;
  kor('UPDATE medlem SET epost=NULL, malsman_epost=NULL WHERE anvandarnamn=?', 'nina');
  const r = await kassor.ok('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`);
  assert.ok(r.lage.utan_epost >= 1, 'listan säger hur många som inte går att nå med brev');
});

test('medlemmen ser sin egen avgift', async () => {
  const mina = await vera.ok('GET', '/api/avgifter/mina');
  assert.equal(mina.avgifter.length, 1);
  assert.equal(mina.avgifter[0].status, 'betald');
});

test('åldern räknas på dagen och inte på året', async () => {
  const { alderVid } = await import('../server/api/avgifter.mjs');
  assert.equal(alderVid('2010-05-20', '2026-05-19'), 15, 'dagen före födelsedagen');
  assert.equal(alderVid('2010-05-20', '2026-05-20'), 16, 'på födelsedagen');
  assert.equal(alderVid(null, '2026-10-01'), null);
});

test('sidan landar på den debiterade säsongen, inte på nästa års taxa', async () => {
  // Taxan för nästa år läggs på vårens årsmöte. Den skapar en säsong
  // långt innan någon ska betala något, och sidan ska inte landa där.
  await kassor.ok('POST', '/api/avgifter/taxa', {
    sasong: '2099/00', kategori: 'aktiv', belopp_ore: 99900,
  });
  const r = await kassor.ok('GET', '/api/avgifter');
  assert.notEqual(r.sasong, '2099/00', 'landar inte på en säsong som bara har en taxa');
  assert.ok(r.sasonger.includes('2099/00'), 'men den går att välja');
  assert.ok(r.avgifter.length > 0, 'och listan sidan landar på är inte tom');
});

test('säsongen bryts i juli, inte vid nyår', async () => {
  const { sasongNu } = await import('../server/api/avgifter.mjs');
  assert.equal(sasongNu('2026-06-30'), '2025/26', 'juni hör till vintern som började förra juli');
  assert.equal(sasongNu('2026-07-01'), '2026/27');
  assert.equal(sasongNu('2026-12-31'), '2026/27');
  assert.equal(sasongNu('2027-01-01'), '2026/27', 'nyår ligger mitt i säsongen');
  assert.equal(sasongNu('2099-10-01'), '2099/00', 'sekelskiftet ger 00, inte 100');

  // Och gränssnittet får regeln från servern i stället för att räkna själv.
  const r = await kassor.ok('GET', '/api/avgifter');
  assert.match(r.sasong_nu, /^\d{4}\/\d{2}$/);
});
