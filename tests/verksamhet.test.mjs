// Kiosk, uthyrning, förening, träning och idélåda – över HTTP mot egen databas.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-verks-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8459';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';
process.env.HAK_STT_URL = 'http://127.0.0.1:1/omojlig'; // ingen tal-till-text i testet

// Stubbat backlog-kommando, så att testet inte skriver i den riktiga backlogen.
const stubb = join(katalog, 'backlog-stubb.sh');
writeFileSync(
  stubb,
  `#!/bin/sh
if [ "$1" = "project" ]; then echo '{"projects":[{"alias":"inbox","name":"Inkorg"}]}'; exit 0; fi
echo '{"id":"01TEST","seq":42,"project":{"alias":"inbox"},"title":"stub"}'
`
);
chmodSync(stubb, 0o755);
process.env.HAK_BACKLOG = stubb;

const BAS = 'http://127.0.0.1:8459';
let server;
let db;
const kakor = {};
let aktiv = null;

const anrop = async (metod, stig, kropp, { utanInloggning = false } = {}) => {
  const r = await fetch(BAS + stig, {
    method: metod,
    headers: {
      'content-type': 'application/json',
      'x-hak': '1',
      ...(!utanInloggning && aktiv && kakor[aktiv] ? { cookie: kakor[aktiv] } : {}),
    },
    body: kropp === undefined ? undefined : JSON.stringify(kropp),
  });
  const sc = r.headers.getSetCookie?.() || [];
  if (sc.length && aktiv) kakor[aktiv] = sc[0].split(';')[0];
  const typ = r.headers.get('content-type') || '';
  return { status: r.status, kropp: typ.includes('json') ? await r.json() : await r.text() };
};
const ok = async (metod, stig, kropp) => {
  const r = await anrop(metod, stig, kropp);
  assert.ok(r.status < 400, `${metod} ${stig} gav ${r.status}: ${JSON.stringify(r.kropp)}`);
  return r.kropp;
};
const loggaIn = async (anvandarnamn) => {
  aktiv = anvandarnamn;
  kakor[anvandarnamn] = '';
  await ok('POST', '/api/logga-in', { anvandarnamn, losenord: 'hemligt' });
};
const utloggad = () => (aktiv = null);

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const { spara } = db;

  const medlem = (anvandarnamn, namn, roll, extra = {}) =>
    spara('medlem', { anvandarnamn, namn, roll, losenordshash: hasha('hemligt'), kompetens: '[]', ...extra });

  const kassorId = medlem('kassor', 'Karin Kassör', 'medlem');
  medlem('kiosk', 'Kiosken', 'medlem', { kompetens: '["fik","uthyrning"]' });
  // Inte 'backansvarig': servern skapar själv ett demokonto med det
  // namnet och återställer dess lösenord vid varje start.
  medlem('bosse', 'Bosse Backansvarig', 'backansvarig');
  medlem('chefen', 'Alla Admin', 'admin');
  const tranareId = medlem('tranare', 'Tore Tränare', 'tranare', { fodelsedatum: '1980-01-01' });
  medlem('medlem', 'Vanlig Medlem', 'medlem', { fodelsedatum: '1990-01-01' });
  spara('uppdrag', { medlem_id: kassorId, slag: 'kassor' });

  // Sortiment och prislista
  spara('artikel', { namn: 'Varmkorv', kategori: 'mat', pris_ore: 3000, ordning: 1 });
  spara('artikel', { namn: 'Kaffe', kategori: 'dryck', pris_ore: 2500, ordning: 2 });
  spara('artikel', { namn: 'Dagkort', kategori: 'liftkort', pris_ore: 27000, ordning: 3 });
  spara('artikel', { namn: 'Slutsåld bulle', kategori: 'fika', pris_ore: 2500, slut: 1, ordning: 4 });
  spara('hyrespris', { grupp: 'paket', namn: 'Paket', aldersgrupp: 'vuxen', tid: 'heldag', pris_ore: 22000 });

  // Förening: sektion, grupp och barn
  const sektion = spara('sektion', { nyckel: 'alpint', namn: 'Alpint' });
  const grupp = spara('traningsgrupp', { sektion_id: sektion, namn: 'U12' });
  spara('gruppmedlem', { grupp_id: grupp, medlem_id: tranareId, roll: 'tranare' });
  for (const [namn, fodd] of [['Barn Ett', '2014-05-05'], ['Barn Två', '2015-06-06'], ['Barn Tre', '2014-07-07']]) {
    const id = medlem(namn.toLowerCase().replace(' ', ''), namn, 'medlem', { fodelsedatum: fodd, kvot_timmar: 0 });
    spara('gruppmedlem', { grupp_id: grupp, medlem_id: id, roll: 'aktiv' });
  }
});

after(() => {
  server?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

// ---------- kiosken ----------

test('menyn är öppen för alla utan inloggning', async () => {
  utloggad();
  const m = await ok('GET', '/api/fik/meny');
  assert.equal(m.artiklar.length, 4);
  assert.equal(m.artiklar.find((a) => a.namn === 'Varmkorv').pris, '30 kr');
  assert.equal(m.swish, null, 'utan HAK_SWISH_NUMMER erbjuds ingen swish');
});

test('gästen kan beställa och ser bara sin egen order', async () => {
  utloggad();
  const order = await ok('POST', '/api/fik/order', {
    rader: [{ artikel_id: 1, antal: 2 }, { artikel_id: 2, antal: 1 }],
    mobil: '070-123 45 67',
    plats: 'Bord 3',
  });
  assert.match(order.nummer, /^K\d+$/);
  assert.equal(order.belopp_ore, 8500);
  assert.equal(order.status, 'ny');
  assert.ok(order.kod);

  const med = await ok('GET', `/api/fik/order/${order.nummer}?kod=${order.kod}`);
  assert.equal(med.belopp_ore, 8500);
  const utan = await anrop('GET', `/api/fik/order/${order.nummer}`);
  assert.equal(utan.status, 404, 'utan kod ska ordern inte gå att läsa');
});

test('priset bestäms av servern, inte av beställningen', async () => {
  utloggad();
  const order = await ok('POST', '/api/fik/order', {
    rader: [{ artikel_id: 1, antal: 1, pris_ore: 1, styckpris_ore: 1 }],
  });
  assert.equal(order.belopp_ore, 3000);
});

test('slutsålt och okända artiklar nekas', async () => {
  utloggad();
  const slut = await anrop('POST', '/api/fik/order', { rader: [{ artikel_id: 4, antal: 1 }] });
  assert.equal(slut.status, 409);
  const fel = await anrop('POST', '/api/fik/order', { rader: [{ artikel_id: 999, antal: 1 }] });
  assert.equal(fel.status, 400);
  const tom = await anrop('POST', '/api/fik/order', { rader: [] });
  assert.equal(tom.status, 400);
});

test('kassan slår in, bokför och ser dagens försäljning', async () => {
  await loggaIn('kiosk');
  const order = await ok('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 1, antal: 1 }, { artikel_id: 3, antal: 1 }],
    betalsatt: 'kontant',
  });
  assert.equal(order.belopp_ore, 30000);
  assert.ok(order.verifikation, 'försäljningen ska bokföras direkt');
  assert.equal(order.verifikation.serie, 'K');
  // Kiosk och liftkort hamnar på var sitt intäktskonto.
  const konton = order.verifikation.rader.map((r) => r.konto).sort();
  assert.deepEqual(konton, ['1910', '3010', '3030']);

  const kassa = await ok('GET', '/api/fik/kassa');
  assert.ok(kassa.antal >= 1);
  assert.ok(kassa.oppna.length >= 1, 'gästernas obetalda order ligger kvar som öppen');
});

test('kundens egen swishuppgift döljer inte kassans kvittering', async () => {
  // Förr skrevs kundens "jag har swishat" in som betald_tid. Då försvann
  // kvitteringsknappen ur båda kassagränssnitten, personalen lagade och
  // lämnade ut maten, och ingen verifikation skapades. Varje QR-swish blev
  // en beställning som syntes i kassan men aldrig i böckerna.
  utloggad();
  const order = await ok('POST', '/api/fik/order', {
    rader: [{ artikel_id: 1, antal: 1 }],
  });
  const sagt = await ok('POST', `/api/fik/order/${order.nummer}/betald?kod=${order.kod}`, { kod: order.kod });
  assert.equal(sagt.uppgiven, true, 'kunden ska se att uppgiften tagits emot');
  assert.equal(sagt.betald, false, 'men den är inte en kvitterad betalning');

  await loggaIn('kiosk');
  const kassa = await ok('GET', '/api/fik/kassa');
  const i_kassan = kassa.oppna.find((o) => o.nummer === order.nummer);
  assert.ok(i_kassan, 'ordern ska ligga kvar som öppen');
  assert.equal(i_kassan.betald_tid, null, 'utan kvitterad betalning syns kvitteringen');
  assert.ok(i_kassan.uppgiven_tid, 'men kassan ska se att kunden säger sig ha swishat');

  // Och kvitteringen bokför, precis som för vilken annan order som helst.
  const kvitterad = await ok('PUT', `/api/fik/kassa/order/${i_kassan.id}`, {
    betalsatt: 'swish', status: 'betald',
  });
  assert.ok(kvitterad.verifikation, 'kvitteringen ska bokföra');
  assert.equal(kvitterad.verifikation.belopp_ore, order.belopp_ore);
});

test('en order bokförs bara en gång', async () => {
  await loggaIn('kiosk');
  const kassa = await ok('GET', '/api/fik/kassa');
  const obetald = kassa.oppna.find((o) => !o.betald_tid);
  const forst = await ok('PUT', `/api/fik/kassa/order/${obetald.id}`, { betalsatt: 'swish', status: 'betald' });
  assert.ok(forst.verifikation);
  const igen = await ok('PUT', `/api/fik/kassa/order/${obetald.id}`, { betalsatt: 'swish', status: 'klar' });
  assert.equal(igen.verifikation, null, 'ingen andra verifikation för samma order');
});

// ---------- uthyrningen ----------

test('hyresbokning, utlämning med märkning och återlämning', async () => {
  utloggad();
  const pris = await ok('GET', '/api/uthyrning/prislista');
  const id = pris.grupper[0].tider[0].id;
  const avtal = await ok('POST', '/api/uthyrning/bokning', {
    rader: [{ hyrespris_id: id, antal: 2 }],
    mobil: '0701234567',
    namn: 'Testkund',
  });
  assert.match(avtal.nummer, /^U\d+$/);
  assert.equal(avtal.belopp_ore, 44000);
  assert.equal(avtal.status, 'bokad');

  await loggaIn('kiosk');
  const kassa = await ok('GET', '/api/uthyrning/kassa');
  const hyra = kassa.ute.find((a) => a.nummer === avtal.nummer);
  assert.ok(hyra);

  const utlamnad = await ok('POST', `/api/uthyrning/avtal/${hyra.id}/utlamning`, {
    rader: [{ id: hyra.rader[0].id, markning: 'SKI-114' }],
    retur_senast: 'i dag 17:00',
    sms: false,
  });
  assert.equal(utlamnad.status, 'ute');
  assert.equal(utlamnad.rader[0].markning, 'SKI-114');

  // Kunden anmäler själv med sin kod.
  utloggad();
  const anmald = await ok('POST', `/api/uthyrning/avtal/${avtal.nummer}/anmal-retur?kod=${avtal.kod}`, {});
  // Kundens ord räcker inte för att stänga hyran: den står kvar som ute,
  // märkt som anmäld, tills personalen tagit emot utrustningen.
  assert.notEqual(anmald.status, 'aterlamnad');
  assert.ok(anmald.retur_anmald, 'anmälan ska synas på avtalet');

  const felKod = await anrop('POST', `/api/uthyrning/avtal/${avtal.nummer}/anmal-retur?kod=fel`, {});
  assert.equal(felKod.status, 404);
});

test('betald hyra bokförs mot uthyrningskontot', async () => {
  await loggaIn('kiosk');
  const kassa = await ok('GET', '/api/uthyrning/kassa');
  const avtal = kassa.dagens[0];
  const uppdaterad = await ok('PUT', `/api/uthyrning/avtal/${avtal.id}`, { betalsatt: 'kort' });
  assert.ok(uppdaterad.verifikation);
  assert.equal(uppdaterad.verifikation.serie, 'U');
  assert.ok(uppdaterad.verifikation.rader.some((r) => r.konto === '3020'));
});

// ---------- behörigheter ----------

test('kassören når ekonomin, kiosken gör det inte', async () => {
  await loggaIn('kassor');
  const jag = await ok('GET', '/api/jag');
  assert.ok(jag.medlem.behorigheter.includes('ekonomi'));
  assert.ok(!jag.medlem.behorigheter.includes('bemanning'), 'kassören sköter inte bemanningen');
  await ok('GET', '/api/bokforing/verifikationer');

  await loggaIn('kiosk');
  const nekad = await anrop('GET', '/api/bokforing/verifikationer');
  assert.equal(nekad.status, 403);
  const nekadBokforing = await anrop('POST', '/api/bokforing/verifikationer', { beskrivning: 'nej', rader: [] });
  assert.equal(nekadBokforing.status, 403);
});

test('tränaren når träningen men inte medlemsregistret', async () => {
  await loggaIn('tranare');
  const jag = await ok('GET', '/api/jag');
  assert.ok(jag.medlem.behorigheter.includes('traning'));
  assert.ok(!jag.medlem.behorigheter.includes('medlemsregister'));
  const nekad = await anrop('GET', '/api/traning/medlemsrapport');
  assert.equal(nekad.status, 403);
});

// ---------- träning och aktivitetsstöd ----------

test('tränaren lägger upp träningsfönster och prickar av närvaro', async () => {
  await loggaIn('tranare');
  const forening = await ok('GET', '/api/forening');
  const grupp = forening.sektioner[0].grupper[0];
  assert.equal(grupp.namn, 'U12');
  assert.equal(grupp.antal_aktiva, 3);

  const serie = await ok('POST', '/api/traning/tillfallen/serie', {
    grupp_id: grupp.id,
    fran: '2026-12-01',
    till: '2026-12-14',
    veckodagar: [1, 3],
    start: '17:30',
    slut: '19:30',
  });
  assert.equal(serie.antal, 4, 'två dagar i veckan under två veckor');

  const igen = await ok('POST', '/api/traning/tillfallen/serie', {
    grupp_id: grupp.id, fran: '2026-12-01', till: '2026-12-14', veckodagar: [1, 3], start: '17:30', slut: '19:30',
  });
  assert.equal(igen.antal, 0, 'samma fönster läggs inte dubbelt');

  const tillfallen = await ok('GET', '/api/traning/tillfallen?fran=2026-12-01&till=2026-12-14');
  const forst = tillfallen[tillfallen.length - 1];
  const fullt = await ok('GET', `/api/traning/tillfallen/${forst.id}`);
  assert.equal(fullt.deltagare.length, 4, 'gruppen förifylls, ledaren med');
  assert.ok(fullt.deltagare.every((d) => !d.narvarande), 'ingen är bockad från början');

  await ok('PUT', `/api/traning/tillfallen/${forst.id}/narvaro`, {
    narvaro: fullt.deltagare.map((d) => ({ medlem_id: d.medlem_id, narvarande: true, roll: d.roll })),
  });
  const efter = await ok('GET', `/api/traning/tillfallen/${forst.id}`);
  assert.equal(efter.deltagare.filter((d) => d.narvarande).length, 4);
});

test('aktivitetsstödet räknar bara tillfällen som uppfyller villkoren', async () => {
  await loggaIn('tranare');
  const stod = await ok('GET', '/api/traning/stod?regel=lok&fran=2026-12-01&till=2026-12-14');
  assert.equal(stod.sammankomster, 1, 'bara tillfället med avprickad närvaro räknas');
  assert.equal(stod.deltagartillfallen, 3);
  assert.equal(stod.ledartillfallen, 1);
  assert.equal(stod.underkanda.length, 3);
  assert.match(stod.underkanda[0].brister.join(' '), /deltagare|Ledare/);

  const kommun = await ok('GET', '/api/traning/stod?regel=kommun&fran=2026-12-01&till=2026-12-14');
  assert.equal(kommun.regel.alder_max, 20, 'kommunen har egen åldersgräns');
});

// ---------- idélådan ----------

test('idé skrivs in, läses och exekveras av administratören', async () => {
  await loggaIn('medlem');
  const ide = await ok('POST', '/api/ideer', {
    rubrik: 'Varmvattenkran',
    text: 'Vi borde ha varmvatten vid uthyrningen.',
    kategori: 'uthyrning',
  });
  assert.equal(ide.status, 'ny');
  assert.equal(ide.skapad_av, 'Vanlig Medlem');
  assert.equal(ide.backlog_ref, null, 'inget hamnar i backlog automatiskt');

  // En vanlig medlem får inte exekvera.
  const nekad = await anrop('POST', `/api/ideer/${ide.id}/backlog`, {});
  assert.equal(nekad.status, 403);

  // Och inte heller kassören, hur mycket behörighet hen än har i övrigt.
  // Att lägga något i Backlog är att beställa arbete, och beställningen
  // hör till den som svarar för systemet.
  await loggaIn('kassor');
  const styrelsen = await anrop('POST', `/api/ideer/${ide.id}/backlog`, { projekt: 'inbox' });
  assert.equal(styrelsen.status, 403, 'bara administratören exekverar');

  // Men kassören får fortfarande läsa, svara och avfärda.
  const last = await ok('PUT', `/api/ideer/${ide.id}`, { status: 'granskad', anteckning: 'Bra idé, tittar på det.' });
  assert.equal(last.status, 'granskad');

  await loggaIn('chefen');
  const skickad = await ok('POST', `/api/ideer/${ide.id}/backlog`, { projekt: 'inbox' });
  assert.equal(skickad.status, 'skickad');
  assert.equal(skickad.backlog_ref, 'inbox-42');
  assert.equal(skickad.skickad_av, 'Alla Admin');

  const igen = await anrop('POST', `/api/ideer/${ide.id}/backlog`, {});
  assert.equal(igen.status, 409, 'samma idé skickas inte två gånger');
});

test('tom idé avvisas', async () => {
  await loggaIn('medlem');
  const r = await anrop('POST', '/api/ideer', { kategori: 'ovrigt' });
  assert.equal(r.status, 400);
});

// ---------- plånboken ----------

test('plånboken fylls på och bokförs som skuld till medlemmen', async () => {
  await loggaIn('kassor');
  const medlemmar = await ok('GET', '/api/medlemmar');
  const kund = medlemmar.find((m) => m.anvandarnamn === 'medlem');

  const tom = await ok('GET', `/api/planbok/medlem/${kund.id}`);
  assert.equal(tom.saldo_ore, 0);

  const fyllt = await ok('POST', '/api/planbok/insattning', {
    medlem_id: kund.id, belopp_ore: 50000, betalmedel: 'swish',
  });
  assert.equal(fyllt.saldo_efter_ore, 50000);
  assert.equal(fyllt.slag, 'insattning');

  // Påfyllningen är ingen intäkt – den är en skuld tills medlemmen handlar.
  const ver = await ok('GET', '/api/bokforing/verifikationer');
  const paafyllning = ver.verifikationer.find((v) => v.referens_slag === 'planbok');
  assert.ok(paafyllning, 'påfyllningen ska finnas som verifikation');
  assert.equal(paafyllning.rader.find((r) => r.konto === '2420').kredit_ore, 50000);
  assert.equal(paafyllning.rader.find((r) => r.konto === '1930').debet_ore, 50000);
});

test('köp ur plånboken ger medlemsrabatt och flyttar skulden till intäkt', async () => {
  await loggaIn('kassor');
  const kund = (await ok('GET', '/api/medlemmar')).find((m) => m.anvandarnamn === 'medlem');

  await loggaIn('kiosk');
  // Varmkorv 30 kr (rabatteras) + dagkort 270 kr (rabatteras inte).
  const order = await ok('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 1, antal: 1 }, { artikel_id: 3, antal: 1 }],
    betalsatt: 'planbok',
    medlem_id: kund.id,
  });
  assert.equal(order.belopp_ore, 30000, 'ordern visar ordinarie pris');
  // 10 % på korven, inget på liftkortet.
  assert.equal(order.verifikation.belopp_ore, 29700);
  assert.equal(order.verifikation.rader.find((r) => r.konto === '2420').debet_ore, 29700);
  assert.equal(order.verifikation.rader.find((r) => r.konto === '3010').kredit_ore, 2700);
  assert.equal(order.verifikation.rader.find((r) => r.konto === '3030').kredit_ore, 27000);
  assert.equal(order.planbokssaldo, 50000 - 29700);
});

test('plånboken kan inte övertrasseras och ingen spökorder blir kvar', async () => {
  await loggaIn('kiosk');
  const kund = (await ok('GET', '/api/medlemmar')).find((m) => m.anvandarnamn === 'medlem');
  const fore = await ok('GET', '/api/fik/kassa');

  const nekad = await anrop('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 3, antal: 10 }],
    betalsatt: 'planbok',
    medlem_id: kund.id,
  });
  assert.equal(nekad.status, 409);
  assert.match(nekad.kropp.fel, /räcker inte/);

  const efter = await ok('GET', '/api/fik/kassa');
  assert.equal(efter.antal, fore.antal, 'ordern rullades tillbaka med betalningen');

  const utanMedlem = await anrop('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 1, antal: 1 }], betalsatt: 'planbok',
  });
  assert.equal(utanMedlem.status, 400);
});

test('en betalning som inte går igenom lämnar ingen betald order', async () => {
  // Ordern skrevs förr om till betald FÖRE plånbokens saldokontroll. Räckte
  // inte pengarna kastades felet, men ordern låg kvar som betald med
  // betald_tid satt. Personalen såg "betald", lämnade ut maten, och noll
  // kronor hade dragits.
  await loggaIn('kiosk');
  const kund = (await ok('GET', '/api/medlemmar')).find((m) => m.anvandarnamn === 'medlem');
  const order = await ok('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 3, antal: 8 }], betalsatt: 'ej_betald',
  });
  assert.equal(order.betald_tid, null);

  const nekad = await anrop('PUT', `/api/fik/kassa/order/${order.id}`, {
    betalsatt: 'planbok', status: 'betald', medlem_id: kund.id,
  });
  assert.equal(nekad.status, 409, 'plånboken räcker inte');

  const efter = db.en('SELECT * FROM kundorder WHERE id=?', order.id);
  assert.equal(efter.betald_tid, null, 'ingen betalningstid på en obetald order');
  assert.notEqual(efter.status, 'betald', 'och ingen betald status');
});

test('en avbruten order backas ur böckerna och pengarna tillbaka i plånboken', async () => {
  // Affären försvinner ur kassans summering när den avbryts. Låg
  // verifikationen kvar visade rapporten 0 kr och bokföringen hela
  // beloppet – och kunden hade inte fått tillbaka sina pengar.
  await loggaIn('kassor');
  const kund = (await ok('GET', '/api/medlemmar')).find((m) => m.anvandarnamn === 'medlem');
  await ok('POST', '/api/planbok/insattning', { medlem_id: kund.id, belopp_ore: 10000, betalmedel: 'swish' });
  const fore = (await ok('GET', `/api/planbok/medlem/${kund.id}`)).saldo_ore;

  await loggaIn('kiosk');
  const order = await ok('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 1, antal: 1 }], betalsatt: 'planbok', medlem_id: kund.id,
  });
  const draget = fore - order.planbokssaldo;
  assert.ok(draget > 0, 'något ska ha dragits');

  await ok('PUT', `/api/fik/kassa/order/${order.id}`, { status: 'avbruten' });

  const rattelse = db.en('SELECT * FROM verifikation WHERE rattar_id=?', order.verifikation.id);
  assert.ok(rattelse, 'den bokförda affären ska backas med en motverifikation');
  assert.equal(rattelse.belopp_ore, order.verifikation.belopp_ore);

  await loggaIn('kassor');
  const efter = (await ok('GET', `/api/planbok/medlem/${kund.id}`)).saldo_ore;
  assert.equal(efter, fore, 'pengarna ska tillbaka i plånboken');

  // Att avbryta två gånger ska inte backa två gånger.
  await loggaIn('kiosk');
  await ok('PUT', `/api/fik/kassa/order/${order.id}`, { status: 'avbruten' });
  await loggaIn('kassor');
  assert.equal((await ok('GET', `/api/planbok/medlem/${kund.id}`)).saldo_ore, fore);
});

test('samma medlemsbetalning bokförs inte två gånger', async () => {
  // Kassören registrerar avgiften, svaret försvinner på vägen, och samma
  // anrop skickas igen. 500 kr blev 1 000 kr i både intäkt och bank.
  await loggaIn('kassor');
  const kund = (await ok('GET', '/api/medlemmar')).find((m) => m.anvandarnamn === 'medlem');
  const forst = await ok('POST', '/api/bokforing/medlemsbetalning', {
    medlem_id: kund.id, belopp_ore: 50000, betalmedel: 'swish',
  });
  assert.equal(forst.belopp_ore, 50000);

  const igen = await anrop('POST', '/api/bokforing/medlemsbetalning', {
    medlem_id: kund.id, belopp_ore: 50000, betalmedel: 'swish',
  });
  assert.equal(igen.status, 409);
  assert.match(igen.kropp.fel, /redan en bokförd inbetalning/);

  // Men ett annat belopp samma dag är en annan betalning.
  const annat = await ok('POST', '/api/bokforing/medlemsbetalning', {
    medlem_id: kund.id, belopp_ore: 12500, betalmedel: 'swish',
  });
  assert.equal(annat.belopp_ore, 12500);
});

test('ett godkänt utlägg bokförs bara en gång', async () => {
  await loggaIn('medlem');
  const u = await ok('POST', '/api/utlagg', {
    syfte: 'Skruv till liftstolen', belopp_ore: 150000, datum: '2026-12-01', kategori: 'backen',
  });
  await loggaIn('kassor');
  const godkant = await ok('POST', `/api/utlagg/${u.id}/godkann`, {});
  assert.ok(godkant.verifikation, 'kostnaden och skulden ska bokföras');

  // Statusen sätts sist av tre steg. Avbröts servern däremellan låg
  // utlägget kvar som nytt och kunde godkännas igen – 1 500 kr blev
  // 3 000 kr i både kostnad och skuld. Spärren sitter därför på
  // verifikationens referens, som överlever ett avbrott.
  db.kor("UPDATE utlagg SET status='ny' WHERE id=?", u.id);
  const igen = await anrop('POST', `/api/utlagg/${u.id}/godkann`, {});
  assert.equal(igen.status, 409);
  assert.match(igen.kropp.fel, /redan bokfört/);
});

test('plånbokstransaktioner går inte att ändra eller ta bort', async () => {
  const rad = db.en('SELECT * FROM planbokstransaktion ORDER BY id DESC LIMIT 1');
  assert.throws(() => db.kor('UPDATE planbokstransaktion SET belopp_ore=0 WHERE id=?', rad.id), /får inte ändras/);
  assert.throws(() => db.kor('DELETE FROM planbokstransaktion WHERE id=?', rad.id), /får inte tas bort/);
});

test('medlemmen ser sin egen plånbok men inte andras', async () => {
  await loggaIn('medlem');
  const min = await ok('GET', '/api/planbok/min');
  assert.ok(min.saldo_ore > 0);
  assert.equal(min.rabatt_procent, 10);
  assert.ok(min.historik.length >= 2);

  const kassorId = (await ok('GET', '/api/medlemmar')).find((m) => m.anvandarnamn === 'kassor').id;
  const annans = await anrop('GET', `/api/planbok/medlem/${kassorId}`);
  assert.equal(annans.status, 403);
  const oversikt = await anrop('GET', '/api/planbok');
  assert.equal(oversikt.status, 403, 'bara de som står i kassan ser allas plånböcker');
});

test('rabattsatsen går att ändra av kassören', async () => {
  await loggaIn('kassor');
  const nya = await ok('PUT', '/api/planbok/installningar', { medlemsrabatt_procent: '15' });
  assert.equal(nya.medlemsrabatt_procent, '15');
  const min = await ok('GET', '/api/planbok/min');
  assert.equal(min.rabatt_procent, 15);
  await ok('PUT', '/api/planbok/installningar', { medlemsrabatt_procent: '10' });
});

/**
 * Menysiffrorna.
 *
 * Reglerna som gör dem användbara: bara sådant som kräver en åtgärd, och
 * aldrig en nolla. En siffra som alltid står där slutar betyda något.
 */
test('notiser räknar bara det som väntar på någon', async () => {
  const { notiser } = await import('../server/notiser.mjs');
  const { spara, kor } = db;
  const forening = { moduler: ['*'] };
  const chef = { id: 1, roll: 'admin', uppdrag: [], grupper: [] };

  const fore = notiser(chef, forening);

  // Ett lågprioriterat ärende är ingen notis – det ligger och väntar på
  // rätt väder eller rätt reservdel.
  spara('arende', { titel: 'Önskemål: fler krokar', prioritet: 4, status: 'ny', typ: 'forbattring' });
  assert.equal(
    notiser(chef, forening).arenden ?? 0,
    fore.arenden ?? 0,
    'lågprioriterat ärende ska inte räknas'
  );

  // Ett akut gör det.
  spara('arende', { titel: 'Nödstopp trögt', prioritet: 1, status: 'ny', typ: 'fel' });
  assert.equal((notiser(chef, forening).arenden ?? 0) - (fore.arenden ?? 0), 1);

  // Och en säkerhetsrisk, oavsett prioritet.
  spara('arende', { titel: 'Lös skylt', prioritet: 4, status: 'ny', typ: 'brist', allvarlighet: 'sakerhetsrisk' });
  assert.equal((notiser(chef, forening).arenden ?? 0) - (fore.arenden ?? 0), 2);

  // En avstängd modul räknas inte alls.
  const utanArenden = notiser(chef, { moduler: ['ideer'] });
  assert.equal(utanArenden.arenden, undefined, 'avstängd modul ger ingen siffra');

  // Och en nolla visas inte.
  kor("UPDATE arende SET status='stangd'");
  assert.equal(notiser(chef, forening).arenden, undefined, 'noll ska utelämnas');
});

// ---------------------------------------------------------------------------
// Behörigheter som en gång saknades
//
// Varje prov här motsvarar ett verkligt hål som fanns i drift. De står
// kvar för att hålet inte ska kunna öppnas igen av en ruttrad som råkar
// skrivas 'medlem'.
// ---------------------------------------------------------------------------

test('en vanlig medlem kommer inte åt kassan', async () => {
  // Hålet: alla kassarutter krävde bara inloggning. Vem som helst kunde
  // se dagens försäljning med kundernas mobilnummer, kvittera ordrar som
  // betalda, och handla för någon annans plånbokspengar.
  await loggaIn('medlem');
  for (const [metod, stig] of [
    ['GET', '/api/fik/kassa'],
    ['POST', '/api/fik/kassa/order'],
    ['GET', '/api/fik/forsaljning.csv'],
    ['GET', '/api/uthyrning/kassa'],
    ['POST', '/api/uthyrning/avtal'],
  ]) {
    const r = await anrop(metod, stig, metod === 'GET' ? undefined : {});
    assert.equal(r.status, 403, `${metod} ${stig} ska kräva behörighet`);
  }
});

test('ingen betalar med någon annans plånbok', async () => {
  // Verifierat hål: en vanlig medlem lade en order med medlem_id på
  // någon annan och drog pengarna ur deras plånbok.
  await loggaIn('kiosk');
  const chef = db.en("SELECT id FROM medlem WHERE anvandarnamn='kassor'").id;
  const fore = db.en(
    'SELECT coalesce(sum(belopp_ore),0) s FROM planbokstransaktion WHERE medlem_id=?', chef).s;
  await loggaIn('medlem');
  const r = await anrop('POST', '/api/fik/kassa/order', {
    rader: [{ artikel_id: 1, antal: 1 }], betalsatt: 'planbok', medlem_id: chef,
  });
  assert.equal(r.status, 403);
  assert.equal(
    db.en('SELECT coalesce(sum(belopp_ore),0) s FROM planbokstransaktion WHERE medlem_id=?', chef).s,
    fore, 'ingen annans saldo får röras');
});

test('en backansvarig kan inte skapa ett admin-konto', async () => {
  // Hålet: POST saknade den rangspärr PUT hade. Hela behörighetsmodellen
  // föll på en rad – backansvarig skapade admin och loggade in på det.
  await loggaIn('bosse');
  const r = await anrop('POST', '/api/medlemmar', {
    anvandarnamn: 'bakdorr', namn: 'Bak Dörr', roll: 'admin', losenord: 'pw123',
  });
  assert.equal(r.status, 403);
  assert.equal(db.en("SELECT count(*) n FROM medlem WHERE anvandarnamn='bakdorr'").n, 0);
});

test('en backansvarig kan inte byta lösenord på någon med högre behörighet', async () => {
  // Hålet: rangspärren gällde bara fältet roll. Lösenordsvägen gick förbi
  // den – man höjde inte sin egen roll, man tog över ett konto som redan
  // hade högre.
  const adminId = db.en("SELECT id FROM medlem WHERE roll='admin' LIMIT 1")?.id;
  if (!adminId) return;
  const fore = db.en('SELECT losenordshash h FROM medlem WHERE id=?', adminId).h;
  await loggaIn('bosse');
  const r = await anrop('PUT', `/api/medlemmar/${adminId}`, { losenord: 'kapad' });
  assert.equal(r.status, 403);
  assert.equal(db.en('SELECT losenordshash h FROM medlem WHERE id=?', adminId).h, fore);
});

test('den öppna projektsidan röjer inte vem som lämnat en idé', async () => {
  // Sidan nås från internet. Filen säger själv att styrelserapporten
  // kräver inloggning "för att den innehåller vem som lämnat vilken idé" –
  // den regeln gällde bara inte den här vägen.
  const r = await anrop('GET', '/api/projekt', undefined, { utanInloggning: true });
  const text = JSON.stringify(r.kropp ?? {});
  assert.ok(!text.includes('skapad_av_id'), 'inlämnarens id får inte följa med');
  assert.ok(!/"anteckning":"[^"]/.test(text), 'det interna svaret får inte följa med');
});

test('kontrollvyn är ett klubbval, inte ett val per telefon', async () => {
  // Vyn valdes förut av `localStorage` i varje telefon. Den har ett eget
  // ordförråd – ett ärende heter "avvikelse" och får numret D000123 i
  // stället för #123 – så två personer i samma klubb kunde ha olika ord för
  // samma post utan att någon av dem visste om det.
  await loggaIn('tranare');
  const som_tranare = await ok('GET', '/api/forening/installningar');
  assert.equal(som_tranare.kontrollvy, false, 'av som standard');
  // En vanlig medlem får läsa men inte bestämma.
  const nekad = await anrop('PUT', '/api/forening/installningar', { kontrollvy: true });
  assert.ok(nekad.status >= 400, `tränaren skulle nekas men fick ${nekad.status}`);

  await loggaIn('chefen');
  assert.equal((await ok('PUT', '/api/forening/installningar', { kontrollvy: true })).kontrollvy, true);
  // Och klienten får veta det i samma svar som allt annat om föreningen.
  const plattform = await ok('GET', '/api/plattform');
  assert.equal(plattform.forening.kontrollvy, true, 'mobilen läser valet ur /api/plattform');
  assert.equal((await ok('PUT', '/api/forening/installningar', { kontrollvy: false })).kontrollvy, false);
  assert.equal((await ok('GET', '/api/plattform')).forening.kontrollvy, false);
});

test('utrustning som inte kommit tillbaka räknas som försenad', async () => {
  // Statusen `forsenad` fanns i värdemängden men skrevs aldrig av någon
  // kodväg: retur_senast kunde passera med två veckor utan att något hände
  // någonstans. Avtalet låg kvar som `ute` i en lista sorterad på när det
  // skapades, och notissiffran för luckan räknade `('bokad','forsenad')` –
  // alltså inte `ute`. Ett par skidor i någons garage, osynliga.
  await loggaIn('kiosk');
  const pris = await ok('GET', '/api/uthyrning/prislista');
  const avtal = await ok('POST', '/api/uthyrning/avtal', {
    rader: [{ hyrespris_id: pris.grupper[0].tider[0].id, antal: 1 }],
    namn: 'Sentkund',
    betalsatt: 'kontant',
  });
  const forfallet = new Date();
  forfallet.setDate(forfallet.getDate() - 3);
  await ok('POST', `/api/uthyrning/avtal/${avtal.id}/utlamning`, {
    retur_senast: forfallet.toLocaleDateString('sv-SE'),
    sms: false,
  });

  const kassa = await ok('GET', '/api/uthyrning/kassa');
  const hyra = kassa.ute.find((a) => a.nummer === avtal.nummer);
  assert.equal(hyra.forsenad, true);
  assert.equal(hyra.forsenad_dagar, 3, 'antalet dagar, inte bara en flagga');
  assert.equal(kassa.ute[0].nummer, avtal.nummer, 'försenade står först i listan');
  assert.ok(kassa.forsenade.some((a) => a.nummer === avtal.nummer), 'och i en egen lista');

  // Och siffran i menyn räknar den.
  const notiser = await ok('GET', '/api/notiser');
  assert.ok(notiser.luckan >= 1, 'luckan har något som väntar');

  // Ett fritextbesked är inget datum och ska inte räknas som försenat.
  const fritext = await ok('POST', '/api/uthyrning/avtal', {
    rader: [{ hyrespris_id: pris.grupper[0].tider[0].id, antal: 1 }],
    namn: 'Dagskund',
    betalsatt: 'kontant',
  });
  await ok('POST', `/api/uthyrning/avtal/${fritext.id}/utlamning`, {
    retur_senast: 'i dag 17:00',
    sms: false,
  });
  const igen = await ok('GET', '/api/uthyrning/kassa');
  assert.equal(igen.ute.find((a) => a.nummer === fritext.nummer).forsenad, false);

  // Returen tar bort förseningen.
  await ok('POST', `/api/uthyrning/avtal/${avtal.id}/retur`, {});
  const efter = await ok('GET', '/api/uthyrning/kassa');
  assert.ok(!efter.forsenade.some((a) => a.nummer === avtal.nummer));
});

test('en inställd träning räknas inte som sammankomst mot kommunen', async () => {
  // Aktivitetsstöd på en träning som aldrig hölls är pengar klubben ska
  // betala tillbaka. Bockarna får stå kvar – man ställer ofta in efter att
  // några redan prickats av – men underlaget ska räkna bort tillfället.
  const dagens = new Date().toLocaleDateString('sv-SE');
  await loggaIn('tranare');
  const grupp = db.en('SELECT id FROM traningsgrupp LIMIT 1');

  // Gruppens medlemmar fylls i automatiskt som obockade; tränaren prickar av.
  const t = await ok('POST', '/api/traning/tillfallen', {
    grupp_id: grupp.id, datum: dagens, start: '17:30', slut: '19:00',
    rubrik: 'Provträning',
  });
  assert.ok(t.deltagare.length >= 3, 'gruppen fylldes i');
  await ok('PUT', `/api/traning/tillfallen/${t.id}/narvaro`, {
    narvaro: t.deltagare.map((dl) => ({ medlem_id: dl.medlem_id, roll: dl.roll, narvarande: true })),
  });

  const fore = await ok('GET', `/api/traning/stod?fran=${dagens}&till=${dagens}`);
  const raden = fore.tillfallen.find((x) => x.id === t.id);
  assert.ok(raden, 'tillfället kom med i underlaget');
  assert.equal(raden.godkand, true, `en hållen träning ska vara godkänd: ${raden.brister}`);

  await ok('PUT', `/api/traning/tillfallen/${t.id}`, { installt: true });

  const efter = await ok('GET', `/api/traning/stod?fran=${dagens}&till=${dagens}`);
  const nu = efter.tillfallen.find((x) => x.id === t.id);
  assert.equal(nu.godkand, false, 'inställt är inte godkänt');
  assert.ok(nu.brister.some((b) => /inställ/i.test(b)), `bristen ska säga varför: ${nu.brister}`);
  assert.equal(efter.sammankomster, fore.sammankomster - 1, 'och sammankomsterna blir en färre');

  // Bockarna står kvar – det är underlaget som räknar bort, inte listan.
  const kvar = db.en('SELECT count(*) AS n FROM narvaro WHERE tillfalle_id=? AND narvarande=1', t.id);
  assert.ok(kvar.n > 0, 'närvarolistan rensas inte');

  db.kor('DELETE FROM narvaro WHERE tillfalle_id=?', t.id);
  db.kor('DELETE FROM traningstillfalle WHERE id=?', t.id);
});

// ---------- projektsidan ----------

test('projektdelens läge går att flytta, men bara av den som äger sidan', async () => {
  // Statusen sätts en gång när delen sås ur katalogen. Utan den här rutten
  // kunde den aldrig ändras igen: en del som stod som "Byggs" i maj stod
  // kvar som "Byggs" i december, för rutten fanns men ingen klient hade en
  // knapp till den.
  const sida = await ok('GET', '/api/projekt');
  const del = sida.delar[0];
  assert.ok(del, 'katalogen ska vara sådd');

  await loggaIn('medlem');
  const nej = await anrop('PUT', `/api/projekt/del/${del.nyckel}`, { status: 'i_drift' });
  assert.equal(nej.status, 403, 'en vanlig medlem flyttar inte projektets läge');
  assert.equal((await ok('GET', '/api/projekt')).far_andra, false);

  await loggaIn('chefen');
  assert.equal((await ok('GET', '/api/projekt')).far_andra, true);
  const efter = await ok('PUT', `/api/projekt/del/${del.nyckel}`, {
    status: 'provas', planerad_start: '2027-01-10', planerad_klar: '2027-02-20', beslutad: true,
  });
  assert.equal(efter.status, 'provas');
  assert.equal(efter.statusnamn, 'Provas');
  assert.equal(efter.planerad_start, '2027-01-10');
  assert.equal(efter.beslutad, 1);

  // Och tidplanen följer med, med beskedet om datumen är beslutade.
  const plan = await ok('GET', '/api/projekt/tidplan');
  assert.equal(typeof plan.beslutad, 'boolean', 'en plan utan det ordet läses som ett löfte');
  assert.ok(plan.delar.some((d) => d.nyckel === del.nyckel && d.planerad_start === '2027-01-10'));
});

test('svaret på en idé når den som lämnade den, och ingen annan utifrån', async () => {
  const sida = await ok('GET', '/api/projekt');
  const del = sida.delar[0];

  await loggaIn('medlem');
  const ide = await ok('POST', '/api/ideer', {
    text: 'Det här borde gå att göra från mobilen.',
    kategori: 'ovrigt',
    projektdel_id: del.id,
  });

  // Ingen får svara utom den som äger sidan.
  const nej = await anrop('POST', `/api/projekt/ide/${ide.id}/svar`, { svar: 'Nej.' });
  assert.equal(nej.status, 403);

  await loggaIn('chefen');
  const svarat = await ok('POST', `/api/projekt/ide/${ide.id}/svar`, {
    svar: 'Tack – vi tar med det till nästa styrelsemöte.',
    status: 'granskad',
  });
  assert.equal(svarat.status, 'granskad');

  // Inlämnaren ser svaret under delen. Det är hela poängen med att svara.
  await loggaIn('medlem');
  const min = await ok('GET', `/api/projekt/del/${del.nyckel}`);
  const sedd = min.ideer.find((i) => i.id === ide.id);
  assert.ok(sedd, 'idén ska synas under sin del');
  assert.equal(sedd.egen, true);
  assert.match(sedd.anteckning, /nästa styrelsemöte/);

  // Men inte den som läser sidan utan konto.
  utloggad();
  const oppen = await ok('GET', `/api/projekt/del/${del.nyckel}`);
  const utifran = oppen.ideer.find((i) => i.id === ide.id);
  assert.ok(utifran, 'texten är öppen med flit');
  assert.equal(utifran.anteckning, undefined, 'svaret är inte det');
  assert.equal(utifran.skapad_av, undefined, 'och inte namnet heller');
  assert.equal(utifran.egen, false);
});
