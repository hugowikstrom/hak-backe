// Skipass, liftkort och svep.
//
// Testerna håller fast de regler som det är frestande att mjuka upp när
// någon står i liftkön och det blir rött:
//
//   Koden är kortet. Kameran, NFC:n och handen stavar samma kortnummer
//   olika, och tre stavningar av ett kort får inte bli tre kort.
//
//   Ett nej ska säga varför. "Okänt kort" betyder gå till kassan, "utan
//   liftkort" betyder köp ett, "spärrat" betyder hämta någon. Ett gemensamt
//   nej gör kontrollen till ett gräl.
//
//   Också det som inte gick igenom loggas. En kontroll som bara sparar de
//   godkända kan inte svara på frågan den gjordes för.
//
//   Ett svep är en kontroll, inte en spärr. Den som går förbi kontrollanten
//   två gånger har åkt en dag, inte två.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-lift-'));
process.env.HAK_DB = join(katalog, 'lift.db');
process.env.HAK_PORT = '8476';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const {
  giltighetFor, normaliseraKod, normaliseraNfc, provaBlipp, sasongsslut, skaKlippa,
  garAtt,
} = await import('../server/liftkort.mjs');

// ---------------------------------------------------------------------------
// Koden
// ---------------------------------------------------------------------------

test('Androids bakvända ISO 15693-UID vänds rätt', () => {
  // Hittat med ett riktigt kort mot en riktig telefon. Android ger ISO
  // 15693-kortens UID lägsta byten först, så kortet som liftluckan och
  // Skidatas export kallar E004010821CDD10D kom in som 0DD1CD21080104E0.
  // Lagras telefonens ordning hittas kortet inte av någon annan läsare och
  // kopplas en gång till – ett fysiskt kort, två skipass.
  assert.equal(normaliseraNfc('0DD1CD21080104E0'), 'E004010821CDD10D');
  assert.equal(normaliseraNfc('B5DD101E663C16E0'), 'E0163C661E10DDB5');
  // Redan rättvänt rörs inte.
  assert.equal(normaliseraNfc('E004010821CDD10D'), 'E004010821CDD10D');
  // Och ingenting annat rörs heller: fel längd, eller inget E0 på slutet.
  assert.equal(normaliseraNfc('04:A2:3B:19:77:C0'), '04A23B1977C0');
  assert.equal(normaliseraNfc('0123456789ABCDEF'), '0123456789ABCDEF');
  // Börjar OCH slutar på E0: hållet går inte att avgöra, så låt stå.
  assert.equal(normaliseraNfc('E0123456789ABCE0'), 'E0123456789ABCE0');
  assert.equal(normaliseraNfc(''), '');
  assert.equal(normaliseraNfc(null), '');
});

test('tre stavningar av ett kortnummer blir ett kort', () => {
  // Kameran tar med bindestrecken, NFC ger gement hex, handen sätter
  // mellanslag i grupper om fyra.
  const vantat = 'A1B2C3D4';
  for (const v of ['A1B2-C3D4', 'a1b2c3d4', 'A1B2 C3D4', ' a1b2-c3 d4 '])
    assert.equal(normaliseraKod(v), vantat, v);
});

test('en kod som inte är något blir tom, inte "undefined"', () => {
  for (const v of [null, undefined, '', '   ', '--/--']) assert.equal(normaliseraKod(v), '');
});

// ---------------------------------------------------------------------------
// Giltigheten
// ---------------------------------------------------------------------------

test('ett dagkort gäller dagen ut, inte till midnatt plus ett dygn', () => {
  const g = giltighetFor({ giltighet_slag: 'dag' }, '2027-01-15');
  assert.equal(g.giltig_fran, '2027-01-15 00:00');
  assert.equal(g.giltig_till, '2027-01-15 23:59');
});

test('ett sjudagarskort som köps på måndag gäller till och med söndag', () => {
  // Sju dagar, inte sju dygn efter köpet: den första dagen är en av dem.
  const g = giltighetFor({ giltighet_slag: 'period', giltighet_dagar: 7 }, '2027-01-11');
  assert.equal(g.giltig_till.slice(0, 10), '2027-01-17');
});

test('ett säsongskort köpt i december gäller hela vårvintern', () => {
  // Inte till nyår. Säsongen är klubbens, inte kalenderns.
  assert.equal(giltighetFor({ giltighet_slag: 'sasong' }, '2026-12-22').giltig_till.slice(0, 10), '2027-05-31');
  assert.equal(giltighetFor({ giltighet_slag: 'sasong' }, '2027-02-01').giltig_till.slice(0, 10), '2027-05-31');
  assert.equal(sasongsslut('2027-09-01'), '2028-05-31');
});

test('ett klippkort tar slut på klippen och inte på kalendern', () => {
  const g = giltighetFor({ giltighet_slag: 'klipp', klipp: 10 }, '2027-01-15');
  assert.equal(g.klipp_kvar, 10);
  assert.ok(g.giltig_till > '2027-12-01');
});

test('en artikel utan giltighet blir ett dagkort, inte en säsong', () => {
  // Det minst generösa rimliga valet: en felkonfigurerad artikel ska inte
  // råka dela ut en hel vinter.
  const g = giltighetFor({ namn: 'Något' }, '2027-01-15');
  assert.equal(g.slag, 'dag');
  assert.equal(g.giltig_till, '2027-01-15 23:59');
});

// ---------------------------------------------------------------------------
// Domen
// ---------------------------------------------------------------------------

const kort = (extra = {}) => ({
  id: 1, namn: 'Dagkort vuxen', slag: 'dag', status: 'giltigt',
  giltig_fran: '2027-01-15 00:00', giltig_till: '2027-01-15 23:59', klipp_kvar: null, ...extra,
});
const aktivt = { id: 7, kod: 'A1B2C3D4', status: 'aktivt' };
const TID = '2027-01-15 11:00';

test('ett nej säger varför, och de fem svaren är skilda åt', () => {
  assert.equal(provaBlipp({ skipass: null, tid: TID }).resultat, 'okant');
  assert.equal(provaBlipp({ skipass: { ...aktivt, status: 'sparrat' }, tid: TID }).resultat, 'sparrat');
  assert.equal(provaBlipp({ skipass: aktivt, liftkort: [], tid: TID }).resultat, 'utan_liftkort');
  assert.equal(provaBlipp({ skipass: aktivt, liftkort: [kort()], tid: TID }).resultat, 'giltigt');
  assert.equal(
    provaBlipp({ skipass: aktivt, liftkort: [kort({ giltig_till: '2027-01-14 23:59' })], tid: TID }).resultat,
    'utgangen'
  );
});

test('"gick ut i går" skiljs från "har aldrig haft"', () => {
  // Skillnaden avgör om personen ska till kassan eller bara förnya.
  const d = provaBlipp({ skipass: aktivt, liftkort: [kort({ giltig_till: '2027-01-14 23:59' })], tid: TID });
  assert.match(d.text, /2027-01-14/);
  assert.ok(!provaBlipp({ skipass: aktivt, liftkort: [], tid: TID }).text.includes('gick ut'));
});

test('ett förlorat kort säger att det är anmält förlorat', () => {
  // Inte bara "spärrat": den som står med kortet i handen ska förstå att
  // någon annan anmält det, inte att systemet strular.
  assert.match(provaBlipp({ skipass: { ...aktivt, status: 'forlorat' }, tid: TID }).text, /förlorat/);
});

test('det kort som tar slut först används först', () => {
  // Annars ligger dagkortet oanvänt bredvid säsongskortet.
  const d = provaBlipp({
    skipass: aktivt,
    liftkort: [kort({ id: 2, namn: 'Säsongskort', slag: 'sasong', giltig_till: '2027-05-31 23:59' }), kort()],
    tid: TID,
  });
  assert.equal(d.liftkort.id, 1);
});

test('ett klippkort utan klipp kvar är inte giltigt', () => {
  assert.equal(garAtt(kort({ slag: 'klipp', klipp_kvar: 0 }), TID), false);
  assert.equal(garAtt(kort({ slag: 'klipp', klipp_kvar: 1 }), TID), true);
});

test('ett spärrat liftkort på ett aktivt skipass går inte', () => {
  // Spärren kan gälla kortet eller giltigheten. Båda ska bita.
  assert.equal(provaBlipp({ skipass: aktivt, liftkort: [kort({ status: 'sparrat' })], tid: TID }).resultat, 'utan_liftkort');
});

test('samma kort två gånger i ett svep är fortfarande giltigt, men sägs ifrån', () => {
  const d = provaBlipp({ skipass: aktivt, liftkort: [kort()], tid: TID, tidigare: [{ id: 1 }] });
  assert.equal(d.ok, true);
  assert.equal(d.redan, true);
  assert.match(d.text, /redan blippad/);
});

test('klippet dras en gång per dygn, inte en gång per blipp', () => {
  const k = kort({ slag: 'klipp', klipp_kvar: 5, giltig_fran: '2027-01-01 00:00' });
  assert.equal(skaKlippa(k, TID, 0), true, 'dagens första blipp drar klippet');
  assert.equal(skaKlippa(k, TID, 1), false, 'andra blippet samma dag drar inget');
  assert.equal(skaKlippa(kort(), TID, 0), false, 'ett dagkort klipps inte');
});

// ---------------------------------------------------------------------------
// Hela vägen genom servern
// ---------------------------------------------------------------------------

const BAS = 'http://127.0.0.1:8476';
let server;
let db;
let kaka = '';
const riktigFetch = globalThis.fetch;

const anrop = async (metod, stig, kropp) => {
  const r = await riktigFetch(BAS + stig, {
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
/** Ett datum n dygn från i dag, i lokal tid – samma form som servern jämför i. */
/**
 * Lokal tid n minuter tillbaka, "YYYY-MM-DD HH:MM".
 *
 * Ett fast klockslag gör testet beroende av när på dygnet sviten körs:
 * rimligTid() klampar en framtida tid till nu.
 */
const forMinuterSedan = (n) => {
  const d = new Date(Date.now() - n * 60000);
  return `${d.toLocaleDateString('sv-SE')} ${d.toTimeString().slice(0, 5)}`;
};

const dag = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const loggaIn = (anvandarnamn) => {
  kaka = '';
  return ok('POST', '/api/logga-in', { anvandarnamn, losenord: 'hemligt' });
};

let DAGKORT;
let SASONG;
let KLIPP;
let nyKortkod;

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');

  db.spara('medlem', {
    anvandarnamn: 'kim', namn: 'Kim Kassa', roll: 'backansvarig',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  // Lia står vid liften. Vanlig medlem, men kompetens på stora backen –
  // hon ska kunna sveka, men inte sälja.
  db.spara('medlem', {
    anvandarnamn: 'lia', namn: 'Lia Lift', roll: 'medlem',
    losenordshash: hasha('hemligt'), kompetens: '["stora-backen"]',
  });
  db.spara('medlem', {
    anvandarnamn: 'nils', namn: 'Nils Utan', roll: 'medlem',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });

  DAGKORT = db.spara('artikel', {
    namn: 'Dagkort vuxen', kategori: 'liftkort', pris_ore: 27000, giltighet_slag: 'dag', ordning: 1,
  });
  SASONG = db.spara('artikel', {
    namn: 'Säsongskort', kategori: 'liftkort', pris_ore: 320000, giltighet_slag: 'sasong', ordning: 2,
  });
  KLIPP = db.spara('artikel', {
    namn: 'Klippkort 10', kategori: 'liftkort', pris_ore: 220000, giltighet_slag: 'klipp', klipp: 10, ordning: 3,
  });
  db.spara('artikel', { namn: 'Varmkorv', kategori: 'mat', pris_ore: 3000, ordning: 4 });

  // Kortkodsgeneratorn provas direkt: koden är biljettens hela säkerhet.
  ({ nyKortkod } = await import('../server/api/skipass.mjs'));
  await loggaIn('kim');
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

test('ett nytt kort registreras på sin kod, och samma kod igen ger samma kort', () => {
  // Skrivs koden av en andra gång vid luckan ska det inte bli ett nytt kort.
  return (async () => {
    const a = await ok('POST', '/api/skipass', { kod: 'WTP-1001-2002' });
    const b = await ok('POST', '/api/skipass', { kod: 'wtp 1001 2002' });
    assert.equal(a.kod, 'WTP10012002');
    assert.equal(b.id, a.id);
  })();
});

test('ett NFC-serienummer är en andra ingång till samma kort, inte ett nytt', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-2001' });
  await ok('PATCH', `/api/skipass/${p.id}`, { nfc_id: '04:A2:24:B1' });
  const via = await ok('GET', '/api/skipass/kod/04A224B1');
  assert.equal(via.id, p.id);
});

test('en kod som är för kort vägras', async () => {
  const r = await anrop('POST', '/api/skipass', { kod: 'A1' });
  assert.equal(r.status, 400);
});

test('ett sålt liftkort blir både en order i bokföringen och en giltighet i backen', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-3001', innehavare: 'Gäst Gästsson' });
  const { liftkort, order } = await ok('POST', `/api/skipass/${p.id}/liftkort`, {
    artikel_id: DAGKORT, betalsatt: 'swish',
  });
  assert.equal(liftkort.namn, 'Dagkort vuxen');
  assert.equal(liftkort.slag, 'dag');
  assert.equal(order.belopp_ore, 27000);
  assert.equal(order.status, 'betald');
  // Giltigheten pekar på ordern, så att en blipp går att spåra till affären.
  assert.equal(liftkort.order_id, order.id);
});

test('en korv går inte att sälja som liftkort', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-3002' });
  const korv = db.en("SELECT id FROM artikel WHERE kategori='mat'").id;
  const r = await anrop('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: korv });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel || r.kropp.meddelande || '', /inte ett liftkort/i);
});

test('ett spärrat kort går inte att sälja på', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-3003' });
  await ok('PATCH', `/api/skipass/${p.id}`, { status: 'sparrat' });
  const r = await anrop('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT });
  assert.equal(r.status, 409);
});

test('blippet på ett kort med dagkort går igenom och loggas', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-4001' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'kontant' });
  const d = await ok('POST', '/api/blipp', { kod: 'wtp-4001', metod: 'kamera' });
  assert.equal(d.ok, true);
  assert.equal(d.resultat, 'giltigt');
  assert.equal(d.skipass.kod, 'WTP4001');
  assert.equal(db.en('SELECT count(*) AS n FROM blipp WHERE skipass_id=?', p.id).n, 1);
});

test('också det som inte gick igenom loggas, med koden i klartext', async () => {
  // Annars går en okänd blipp inte att följa upp, och kontrollen kan inte
  // svara på hur många som åkte utan liftkort.
  const d = await ok('POST', '/api/blipp', { kod: 'HITTEPA-9999' });
  assert.equal(d.resultat, 'okant');
  assert.equal(d.ok, false);
  const rad = db.en("SELECT * FROM blipp WHERE kod='HITTEPA9999'");
  assert.ok(rad, 'blippen ska finnas kvar även utan kort');
  assert.equal(rad.skipass_id, null);
});

test('ett kort utan liftkort säger just det, och inte "okänt"', async () => {
  await ok('POST', '/api/skipass', { kod: 'WTP-4002' });
  const d = await ok('POST', '/api/blipp', { kod: 'WTP-4002' });
  assert.equal(d.resultat, 'utan_liftkort');
});

test('ett svep räknar personer, inte blippar', async () => {
  const svep = await ok('POST', '/api/svep', { plats: 'Liftkön' });
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-5001' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'kontant' });

  const en_ = await ok('POST', '/api/blipp', { kod: 'WTP-5001', svep_id: svep.id });
  const tva = await ok('POST', '/api/blipp', { kod: 'WTP-5001', svep_id: svep.id });
  assert.equal(tva.redan, true, 'andra blippet ska säga ifrån');
  assert.equal(tva.ok, true, 'men det är fortfarande ett giltigt kort');
  assert.equal(en_.redan, false);

  await ok('POST', '/api/blipp', { kod: 'SMITARE-1', svep_id: svep.id });
  const lage = await ok('GET', `/api/svep/${svep.id}`);
  assert.equal(lage.kontrollerade, 2, 'två personer, tre blippar');
  assert.equal(lage.summa.giltigt, 1);
  assert.equal(lage.summa.okant, 1);
  assert.equal(lage.utan, 1);
  assert.equal(lage.andel_utan, 50);
});

test('ett pågående svep återanvänds i stället för att starta ett nytt', async () => {
  // Telefonen tappar nätet, appen laddas om. Två halva svep går inte att
  // läsa ihop efteråt.
  const a = await ok('POST', '/api/svep', { plats: 'Toppen' });
  const b = await ok('POST', '/api/svep', { plats: 'Toppen' });
  assert.equal(b.id, a.id);
  await ok('PATCH', `/api/svep/${a.id}`, { avsluta: true });
  const c = await ok('POST', '/api/svep', { plats: 'Toppen' });
  assert.notEqual(c.id, a.id, 'efter avslutat svep startar nästa');
});

test('ett klippkort klipps en gång per dag, hur många gånger det än blippas', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-6001' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: KLIPP, betalsatt: 'kontant' });
  for (let i = 0; i < 3; i++) await ok('POST', '/api/blipp', { kod: 'WTP-6001' });
  const k = db.en('SELECT * FROM liftkort WHERE skipass_id=?', p.id);
  assert.equal(k.klipp_kvar, 9, 'tre blippar samma dag är en åkdag');
});

test('sista klippet räcker dagen ut', async () => {
  // Ett klipp köper en ÅKDAG, inte en kontroll. Förr underkändes kortet
  // redan i giltighetskontrollen så fort dagens första blipp dragit det
  // sista klippet – kunden hade betalat 220 kr för dagen och blev vänd i
  // kön vid nästa lift, på sin egen sista betalda dag.
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-6101' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: KLIPP, betalsatt: 'kontant' });
  const kortet = db.en('SELECT * FROM liftkort WHERE skipass_id=?', p.id);
  db.kor('UPDATE liftkort SET klipp_kvar=1 WHERE id=?', kortet.id);

  const forst = await ok('POST', '/api/blipp', { kod: 'WTP-6101' });
  assert.equal(forst.resultat, 'giltigt');
  assert.equal(db.en('SELECT * FROM liftkort WHERE id=?', kortet.id).klipp_kvar, 0, 'sista klippet dras');

  const sedan = await ok('POST', '/api/blipp', { kod: 'WTP-6101' });
  assert.equal(sedan.resultat, 'giltigt', 'dagen är betald, kortet gäller dagen ut');
  assert.equal(db.en('SELECT * FROM liftkort WHERE id=?', kortet.id).klipp_kvar, 0, 'men inget mer dras');
});

test('ett flyttat klippkort kostar inte två klipp samma dag', async () => {
  // Klippen räknades per skipass. Flyttades kortet till ett nytt skipass
  // mitt på dagen hittade räkningen inga blippar på det nya kortet, och
  // dagen kostade ett klipp till.
  const gammalt = await ok('POST', '/api/skipass', { kod: 'WTP-6201' });
  await ok('POST', `/api/skipass/${gammalt.id}/liftkort`, { artikel_id: KLIPP, betalsatt: 'kontant' });
  const kortet = db.en('SELECT * FROM liftkort WHERE skipass_id=?', gammalt.id);

  await ok('POST', '/api/blipp', { kod: 'WTP-6201' });
  assert.equal(db.en('SELECT * FROM liftkort WHERE id=?', kortet.id).klipp_kvar, 9);

  // Kortet tappas i backen och ersätts i kassan.
  await ok('POST', `/api/skipass/${gammalt.id}/flytta`, { till_kod: 'WTP-6202' });
  const blipp = await ok('POST', '/api/blipp', { kod: 'WTP-6202' });
  assert.equal(blipp.resultat, 'giltigt');
  assert.equal(
    db.en('SELECT * FROM liftkort WHERE id=?', kortet.id).klipp_kvar, 9,
    'samma åkdag kostar ett klipp, hur många kort den än blippas på'
  );
});

test('ett säsongskort gäller i morgon också', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-7001' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: SASONG, betalsatt: 'swish' });
  const k = db.en('SELECT * FROM liftkort WHERE skipass_id=?', p.id);
  assert.ok(k.giltig_till.slice(0, 10).endsWith('-05-31'), k.giltig_till);
});

test('ett liftkort tas inte bort, det spärras', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'WTP-8001' });
  const { liftkort } = await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });
  await ok('PATCH', `/api/liftkort/${liftkort.id}`, { status: 'aterkopt' });
  const d = await ok('POST', '/api/blipp', { kod: 'WTP-8001' });
  assert.equal(d.ok, false);
  // Raden står kvar: den är underlag till en order i bokföringen.
  assert.ok(db.en('SELECT id FROM liftkort WHERE id=?', liftkort.id));
});

// ---------------------------------------------------------------------------
// Vem som får göra vad
// ---------------------------------------------------------------------------

test('den som står vid liften får blippa men inte sälja', async () => {
  await loggaIn('lia');
  const d = await ok('POST', '/api/blipp', { kod: 'WTP-4001' });
  assert.equal(d.ok, true);
  const p = db.en("SELECT id FROM skipass WHERE kod='WTP4001'");
  const r = await anrop('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT });
  assert.equal(r.status, 403, 'försäljning är pengar och kräver kassa');
  await loggaIn('kim');
});

test('en medlem utan uppgift i backen får varken blippa eller läsa korten', async () => {
  await loggaIn('nils');
  assert.equal((await anrop('POST', '/api/blipp', { kod: 'WTP-4001' })).status, 403);
  assert.equal((await anrop('GET', '/api/skipass')).status, 403);
  await loggaIn('kim');
});

test('en sökning på ett namn med å, ä eller ö visar inte alla kort', async () => {
  // Normaliseringen plockar bort de bokstäverna ur kortnumret. Gick
  // tomhetsprövningen på den normaliserade koden blev "Öhman" en tom
  // sökning, och listan visade varenda kort i klubben.
  await ok('POST', '/api/skipass', { kod: 'NAMN-0001', innehavare: 'Öhman Örjan' });
  await ok('POST', '/api/skipass', { kod: 'NAMN-0002', innehavare: 'Nilsson Nils' });
  const traffar = await ok('GET', '/api/skipass?q=%C3%96hman');
  assert.equal(traffar.length, 1, JSON.stringify(traffar.map((t) => t.kod)));
  assert.equal(traffar[0].kod, 'NAMN0001');
  // Och kortnumret går fortfarande att söka på i vilken stavning som helst.
  assert.equal((await ok('GET', '/api/skipass?q=namn-0002'))[0].kod, 'NAMN0002');
});

// ---------------------------------------------------------------------------
// Svep utan täckning
// ---------------------------------------------------------------------------

test('kortläget bär med sig det telefonen behöver – och inget mer', async () => {
  const giltigt = await ok('POST', '/api/skipass', { kod: 'OFF-0001' });
  await ok('POST', `/api/skipass/${giltigt.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });
  const sparrat = await ok('POST', '/api/skipass', { kod: 'OFF-0002' });
  await ok('PATCH', `/api/skipass/${sparrat.id}`, { status: 'sparrat' });
  await ok('POST', '/api/skipass', { kod: 'OFF-0003' }); // aktivt, utan liftkort

  const lage = await ok('GET', '/api/liftkort/kortlage');
  const koder = lage.kort.map((k) => k.kod);
  assert.ok(koder.includes('OFF0001'), 'kort med giltigt liftkort följer med');
  assert.ok(koder.includes('OFF0002'), 'spärrade kort MÅSTE följa med för att kunna fångas');
  assert.ok(!koder.includes('OFF0003'), 'ett aktivt kort utan liftkort behövs inte – det döms ändå som okänt');
  // Liftkorten följer med, för annars går giltigheten inte att pröva.
  assert.equal(lage.kort.find((k) => k.kod === 'OFF0001').liftkort.length, 1);
});

test('telefonen och servern dömer likadant, för de delar regler', async () => {
  // Samma funktion, importerad ur delad kod. Glider kopiorna isär säger
  // telefonen grönt och kvittot rött.
  const lage = await ok('GET', '/api/liftkort/kortlage');
  const tid = `${dag(0)} 12:00`;
  for (const kod of ['OFF0001', 'OFF0002']) {
    const pass = lage.kort.find((k) => k.kod === kod);
    const lokal = provaBlipp({ skipass: pass, liftkort: pass.liftkort, tid });
    const server = await ok('POST', '/api/blipp', { kod });
    assert.equal(lokal.resultat, server.resultat, kod);
  }
});

test('en köad blipp bär tiden den gjordes, inte tiden den kom fram', async () => {
  // Annars hamnar hela förmiddagens kontroll på klockan när täckningen kom
  // tillbaka, och svepet går inte att läsa.
  const svep = await ok('POST', '/api/svep', { plats: 'Offline' });
  const tid = forMinuterSedan(45);
  await ok('POST', '/api/blipp/ko', {
    blippar: [{ lokal_id: 'k-tid-1', kod: 'OFF-0001', svep_id: svep.id, tid, resultat: 'giltigt', metod: 'kamera' }],
  });
  const rad = db.en("SELECT * FROM blipp WHERE lokal_id='k-tid-1'");
  assert.equal(rad.tid.slice(0, 16), tid);
  assert.equal(rad.kalla, 'offline');
});

test('en omsändning blir inte en andra person i kontrollen', async () => {
  const svep = await ok('POST', '/api/svep', { plats: 'Omsänd' });
  const blipp = { lokal_id: 'k-dubbel-1', kod: 'OFF-0001', svep_id: svep.id, tid: `${dag(0)} 08:00`, resultat: 'giltigt' };
  const ett = await ok('POST', '/api/blipp/ko', { blippar: [blipp] });
  const tva = await ok('POST', '/api/blipp/ko', { blippar: [blipp] });
  assert.equal(ett.kvitton[0].redan_mottagen, false);
  assert.equal(tva.kvitton[0].redan_mottagen, true, 'andra gången ska kvitteras utan att skrivas igen');
  assert.equal(tva.kvitton[0].blipp_id, ett.kvitton[0].blipp_id);
  assert.equal(db.en("SELECT count(*) AS n FROM blipp WHERE lokal_id='k-dubbel-1'").n, 1);
});

test('servern skriver inte om vad kontrollanten såg', async () => {
  // Kortet spärras efter svepet. Servern dömer "spärrat" nu, men
  // kontrollanten vinkade in personen på ett grönt besked – och det är
  // vad som hände.
  const p = await ok('POST', '/api/skipass', { kod: 'OFF-0010' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });
  await ok('PATCH', `/api/skipass/${p.id}`, { status: 'sparrat' });

  await ok('POST', '/api/blipp/ko', {
    blippar: [{ lokal_id: 'k-avvik-1', kod: 'OFF-0010', tid: `${dag(0)} 09:00`, resultat: 'giltigt' }],
  });
  const rad = db.en("SELECT * FROM blipp WHERE lokal_id='k-avvik-1'");
  assert.equal(rad.resultat, 'sparrat', 'serverns dom gäller i efterhand');
  assert.equal(rad.lokalt_resultat, 'giltigt', 'men telefonens besked står kvar');
});

test('telefonens besked sparas bara när det avviker', async () => {
  // Står det på varje rad blir kolumnen brus i stället för en signal.
  await ok('POST', '/api/blipp/ko', {
    blippar: [{ lokal_id: 'k-lika-1', kod: 'OFF-0001', tid: `${dag(0)} 09:30`, resultat: 'giltigt' }],
  });
  assert.equal(db.en("SELECT lokalt_resultat FROM blipp WHERE lokal_id='k-lika-1'").lokalt_resultat, null);
});

test('en felställd telefonklocka skriver inte in blippar i nästa säsong', async () => {
  const framtid = `${dag(400)} 12:00`;
  await ok('POST', '/api/blipp/ko', {
    blippar: [{ lokal_id: 'k-klocka-1', kod: 'OFF-0001', tid: framtid, resultat: 'giltigt' }],
  });
  const rad = db.en("SELECT tid FROM blipp WHERE lokal_id='k-klocka-1'");
  assert.ok(rad.tid.slice(0, 10) <= dag(0), `tiden ska dras tillbaka till nu, blev ${rad.tid}`);

  // Och en klocka som står ett år fel åt andra hållet är inte en kontroll
  // någon gjort, utan en trasig klocka.
  await ok('POST', '/api/blipp/ko', {
    blippar: [{ lokal_id: 'k-klocka-2', kod: 'OFF-0001', tid: `${dag(-400)} 12:00`, resultat: 'giltigt' }],
  });
  assert.equal(db.en("SELECT tid FROM blipp WHERE lokal_id='k-klocka-2'").tid.slice(0, 10), dag(0));
});

test('en blipp utan lokal_id vägras', async () => {
  // Utan det går omsändningar inte att skilja från nya personer.
  const r = await anrop('POST', '/api/blipp/ko', { blippar: [{ kod: 'OFF-0001', tid: `${dag(0)} 10:00` }] });
  assert.equal(r.status, 400);
});

test('ett känt kort utan liftkort döms inte som okänt i telefonen', async () => {
  // Skillnaden avgör vad kontrollanten säger: "köp ett dagkort" eller
  // "kortet finns inte, gå till kassan". Fel besked skickar någon som
  // betalat medlemsavgift till fel ställe.
  await ok('POST', '/api/skipass', { kod: 'KAND-0001' });
  const lage = await ok('GET', '/api/liftkort/kortlage');

  assert.ok(!lage.kort.some((k) => k.kod === 'KAND0001'), 'kortet bär inget liftkort och behöver ingen full rad');
  assert.ok(lage.kanda.includes('KAND0001'), 'men koden måste följa med');

  // Så här dömer telefonen, med samma regler som servern.
  const synthetiskt = { status: 'aktivt', liftkort: [] };
  assert.equal(provaBlipp({ skipass: synthetiskt, tid: `${dag(0)} 12:00` }).resultat, 'utan_liftkort');
  assert.equal(provaBlipp({ skipass: null, tid: `${dag(0)} 12:00` }).resultat, 'okant');

  // Och servern säger samma sak.
  assert.equal((await ok('POST', '/api/blipp', { kod: 'KAND-0001' })).resultat, 'utan_liftkort');
});

test('kortläget bär inga namn på kort utan liftkort', async () => {
  // En telefon som kan tappas i en lift ska inte bära hela medlemsregistret.
  const lage = await ok('GET', '/api/liftkort/kortlage');
  assert.ok(lage.kanda.every((k) => typeof k === 'string'), 'bara koder, inga objekt med namn');
});

// ---------------------------------------------------------------------------
// Gästen köper själv
// ---------------------------------------------------------------------------

test('/api/liftkort/kortlage krockar inte med /api/liftkort/prova/:kod', async () => {
  // Olika antal segment, men värt en spärr: ruttabellen tar första
  // träffen, och ett kortläge som läses som en kortkod svarar 404.
  const lage = await ok('GET', '/api/liftkort/kortlage');
  assert.ok(Array.isArray(lage.kort), 'kortläget ska vara ett kortläge');
});

test('gästen köper ett dagkort och får en kod som är biljetten', async () => {
  const publik = await ok('GET', '/api/liftkort/publik');
  assert.ok(publik.artiklar.length, 'det ska finnas något att köpa');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id });
  assert.match(kop.kod, /^HAK[0-9A-HJKMNP-TV-Z]{10}$/, kop.kod);
  assert.ok(kop.order.nummer);

  // Och kortet går att blippa direkt.
  const d = await ok('POST', '/api/blipp', { kod: kop.kod });
  assert.equal(d.ok, true);
  assert.equal(d.resultat, 'giltigt');
});

test('gästköpta kort bär uppgiven betalning, och kontrollen ser det', async () => {
  // Swish-betalningen är självrapporterad. För en korv ser någon i luckan
  // att pengarna kom; för ett liftkort i en obemannad lift ser ingen något.
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id });
  const k = db.en('SELECT * FROM liftkort WHERE skipass_id=(SELECT id FROM skipass WHERE kod=?)', kop.kod);
  assert.equal(k.betalning, 'uppgiven');

  const d = await ok('POST', '/api/blipp', { kod: kop.kod });
  assert.equal(d.ok, true, 'kortet gäller – de allra flesta har betalat');
  assert.match(d.text, /kvitto/i, `beskedet ska be om kvittot: ${d.text}`);

  // Kassan kvitterar när pengarna syns, och då är reservationen borta.
  await ok('PATCH', `/api/liftkort/${k.id}`, { betalning: 'bekraftad' });
  assert.ok(!/kvitto/i.test((await ok('POST', '/api/blipp', { kod: kop.kod })).text));
});

test('telefonen ser den okvitterade betalningen offline också', async () => {
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id });
  const lage = await ok('GET', '/api/liftkort/kortlage');
  const pass = lage.kort.find((p) => p.kod === kop.kod);
  assert.ok(pass, 'det gästköpta kortet måste följa med i kortläget');
  assert.equal(pass.liftkort[0].betalning, 'uppgiven', 'betalningen måste följa med, annars kan appen inte visa den');
  const dom = provaBlipp({ skipass: pass, liftkort: pass.liftkort, tid: `${dag(0)} 12:00` });
  assert.equal(dom.obekraftad, true);
});

test('säsongskort går inte att köpa som gäst', async () => {
  // Ett åtagande över tid hör till kassan, där någon kan svara på frågor.
  const publik = await ok('GET', '/api/liftkort/publik');
  assert.ok(!publik.artiklar.some((a) => /säsong|klipp/i.test(a.namn)), 'de ska inte ens erbjudas');
  const r = await anrop('POST', '/api/liftkort/kop', { artikel_id: SASONG });
  assert.equal(r.status, 400);
});

test('en korv går inte att köpa som liftkort heller den här vägen', async () => {
  const korv = db.en("SELECT id FROM artikel WHERE kategori='mat'").id;
  assert.equal((await anrop('POST', '/api/liftkort/kop', { artikel_id: korv })).status, 400);
});

const kvitto = (kop) => `/api/liftkort/kvitto/${kop.order.nummer}?kod=${kop.order.kod}`;

test('gästens kvitto visar bara hens eget kort', async () => {
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id });
  const kort = await ok('GET', kvitto(kop));
  assert.equal(kort.kod, kop.kod);
  assert.equal(kort.liftkort.length, 1);
  // Ingenting om kortets innehavare eller någon medlem.
  assert.ok(!('medlem_id' in kort) && !('innehavare' in kort) && !('namn' in kort), Object.keys(kort).join(','));
});

test('koden går inte att gissa sig till', async () => {
  // Koden ÄR biljetten. Ett löpnummer hade gett gratis liftkort åt den
  // som räknar uppåt.
  const koder = new Set();
  for (let i = 0; i < 20; i++) koder.add(nyKortkod());
  assert.equal(koder.size, 20, 'alla koder ska vara olika');
  assert.ok([...koder].every((k) => !/[ILOU]/.test(k.slice(3))), 'I, L, O och U ska inte finnas – de läses fel');
});

test('utan Swish-nummer ber sidan inte gästen swisha till ingen', async () => {
  // En uppmaning att swisha till ingenting är värre än ingen uppmaning:
  // gästen står och letar efter ett nummer som inte finns medan
  // kontrollen närmar sig.
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id });
  const kort = await ok('GET', kvitto(kop));
  assert.ok('swish' in kort, 'kortet måste säga om Swish finns, annars kan klienten inte välja text');
  // I testmiljön finns inget nummer satt, och då ska fältet vara tomt.
  assert.equal(kort.swish, publik.swish);
});

// ---------------------------------------------------------------------------
// Mitt eget kort
// ---------------------------------------------------------------------------

test('medlemmen ser sina egna kort utan att ha någon behörighet', async () => {
  const nils = db.en("SELECT id FROM medlem WHERE anvandarnamn='nils'").id;
  const p = await ok('POST', '/api/skipass', { kod: 'MITT-0001', medlem_id: nils });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: SASONG, betalsatt: 'swish' });

  await loggaIn('nils');
  const mina = await ok('GET', '/api/mitt/liftkort');
  assert.equal(mina.length, 1);
  assert.equal(mina[0].kod, 'MITT0001');
  assert.equal(mina[0].liftkort[0].namn, 'Säsongskort');
  await loggaIn('kim');
});

test('medlemmen ser INTE någon annans kort', async () => {
  // Ett misstag i filtret här läcker hela klubbens kort till vem som helst.
  await ok('POST', '/api/skipass', { kod: 'ANNANS-0001', innehavare: 'Någon Annan' });
  await loggaIn('nils');
  const mina = await ok('GET', '/api/mitt/liftkort');
  assert.ok(!mina.some((k) => k.kod === 'ANNANS0001'), mina.map((k) => k.kod).join(','));
  await loggaIn('kim');
});

test('ett tappat säsongskort flyttas till ett nytt kort', async () => {
  // Flera tusen kronor ska inte gå förlorade för att plastbiten ligger i
  // en snödriva.
  const gammalt = await ok('POST', '/api/skipass', { kod: 'TAPPAT-01', innehavare: 'Tappar Tappsson' });
  await ok('POST', `/api/skipass/${gammalt.id}/liftkort`, { artikel_id: SASONG, betalsatt: 'swish' });

  const r = await ok('POST', `/api/skipass/${gammalt.id}/flytta`, { till_kod: 'NYTT-01' });
  assert.equal(r.flyttade, 1);
  assert.equal(r.till.liftkort.length, 1);
  assert.equal(r.till.namn, 'Tappar Tappsson', 'innehavaren följer med');

  // Det nya kortet går, det gamla gör det inte.
  assert.equal((await ok('POST', '/api/blipp', { kod: 'NYTT-01' })).resultat, 'giltigt');
  assert.equal((await ok('POST', '/api/blipp', { kod: 'TAPPAT-01' })).resultat, 'sparrat');
});

test('giltigheten finns aldrig på två kort samtidigt', async () => {
  // Annars åker den som hittar det gamla kortet gratis.
  const g = await ok('POST', '/api/skipass', { kod: 'TAPPAT-02' });
  await ok('POST', `/api/skipass/${g.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });
  await ok('POST', `/api/skipass/${g.id}/flytta`, { till_kod: 'NYTT-02' });
  assert.equal(db.en('SELECT count(*) AS n FROM liftkort WHERE skipass_id=?', g.id).n, 0);
  assert.equal(db.en("SELECT status FROM skipass WHERE kod='TAPPAT02'").status, 'forlorat');
});

test('ett kort utan giltiga liftkort går inte att flytta', async () => {
  const tomt = await ok('POST', '/api/skipass', { kod: 'TOMFLYTT-1' });
  assert.equal((await anrop('POST', `/api/skipass/${tomt.id}/flytta`, { till_kod: 'NYTT-03' })).status, 400);
});

test('en liftvärd får inte flytta betalt värde', async () => {
  // Att flytta ett säsongskort är att flytta flera tusen kronor. Det hör
  // till kassan, och det ska gå att följa vem som gjorde det.
  const g = await ok('POST', '/api/skipass', { kod: 'TAPPAT-03' });
  await ok('POST', `/api/skipass/${g.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });
  await loggaIn('lia');
  assert.equal((await anrop('POST', `/api/skipass/${g.id}/flytta`, { till_kod: 'NYTT-04' })).status, 403);
  await loggaIn('kim');
});

// ---------------------------------------------------------------------------
// Rapporten
// ---------------------------------------------------------------------------

test('rapporten räknar läckaget på det som faktiskt kontrollerats', async () => {
  // Spätt över hela säsongen hade andelen sett lugn ut för att ingen svepte.
  const r = await ok('GET', `/api/liftkort/rapport?fran=${dag(-30)}&till=${dag(0)}`);
  assert.ok(r.kontroll.kontrollerade > 0, 'det har svepts i testet');
  const vantad = Math.round((r.kontroll.utan / r.kontroll.kontrollerade) * 100);
  assert.equal(r.kontroll.andel_utan, vantad);
});

test('en period utan svep ger ingen andel, inte noll procent', async () => {
  // Noll procent läser som "inget läckage". Ingen kontroll är inte samma
  // sak som ingen smitning.
  const r = await ok('GET', `/api/liftkort/rapport?fran=${dag(-400)}&till=${dag(-390)}`);
  assert.equal(r.kontroll.svep, 0);
  assert.equal(r.kontroll.andel_utan, null);
});

test('rapporten visar vad som sålts och vad som inte kvitterats', async () => {
  const r = await ok('GET', `/api/liftkort/rapport?fran=${dag(-30)}&till=${dag(0)}`);
  assert.ok(r.sammanlagt.antal > 0);
  assert.ok(r.sammanlagt.belopp_ore > 0);
  assert.ok(r.sammanlagt.okvitterade > 0, 'gästköpen i testet är okvitterade');
  // Återköpta kort ska inte räknas som intäkt.
  const summa = r.salt.reduce((a, x) => a + x.antal, 0);
  assert.equal(summa, r.sammanlagt.antal);
});

test('rapporten lyfter fram blippar där telefonen sa något annat än servern', async () => {
  // Det är de gånger kontrollen och verkligheten gled isär, och de ska
  // gå att läsa en och en.
  const r = await ok('GET', `/api/liftkort/rapport?fran=${dag(-30)}&till=${dag(0)}`);
  const avvik = r.avvikande.find((a) => a.kod === 'OFF0010');
  assert.ok(avvik, 'den kända avvikelsen ska finnas med');
  assert.equal(avvik.resultat, 'sparrat');
  assert.equal(avvik.lokalt_resultat, 'giltigt');
});

test('ett bakvänt datumspann vägras i stället för att ge tomt', async () => {
  assert.equal((await anrop('GET', `/api/liftkort/rapport?fran=${dag(0)}&till=${dag(-5)}`)).status, 400);
});

// ---------------------------------------------------------------------------
// Gästen laddar sitt eget Skidata-kort
// ---------------------------------------------------------------------------

test('gästen laddar dagkortet på kortet hen redan har', async () => {
  // Hela poängen: slippa dela ut en plastbit till den som redan bär på
  // ett kort som duger.
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', {
    artikel_id: publik.artiklar[0].id,
    kod: '0123 4567 8901',
  });
  assert.equal(kop.kod, '0123456789 01'.replace(/\s/g, ''));
  assert.equal(kop.eget_kort, true);
  // Och kortet går att blippa direkt.
  assert.equal((await ok('POST', '/api/blipp', { kod: '0123-4567-8901' })).resultat, 'giltigt');
});

test('ett andra köp landar på samma kort och skapar inget nytt', async () => {
  const publik = await ok('GET', '/api/liftkort/publik');
  await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'SKIDATA777' });
  await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'SKIDATA777' });
  assert.equal(db.en("SELECT count(*) AS n FROM skipass WHERE kod='SKIDATA777'").n, 1);
  assert.equal(db.en("SELECT count(*) AS n FROM liftkort WHERE skipass_id=(SELECT id FROM skipass WHERE kod='SKIDATA777')").n, 2);
});

test('ett för kort nummer vägras', async () => {
  // En felskrivning som råkar träffa ett befintligt kort betyder att
  // kunden betalar och någon annan åker.
  const publik = await ok('GET', '/api/liftkort/publik');
  assert.equal(
    (await anrop('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'AB12' })).status,
    400
  );
});

test('klubbens eget prefix går inte att skriva in', async () => {
  // Annars kan den som skriver "HAK…" på måfå ladda sitt köp på ett kort
  // klubben delat ut – eller värre, på ett som redan är sålt.
  const publik = await ok('GET', '/api/liftkort/publik');
  const r = await anrop('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'HAKABC1234' });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /HAK/);
});

test('ett spärrat kort går inte att ladda', async () => {
  const p = await ok('POST', '/api/skipass', { kod: 'SPARRAT999' });
  await ok('PATCH', `/api/skipass/${p.id}`, { status: 'sparrat' });
  const publik = await ok('GET', '/api/liftkort/publik');
  const r = await anrop('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'SPARRAT999' });
  assert.equal(r.status, 409);
  assert.equal((await ok('GET', '/api/liftkort/prova/SPARRAT999')).gar_att_ladda, false);
});

test('provningen berättar inte vems kortet är', async () => {
  // Numret står tryckt på kortet och kan läsas över en axel i liftkön.
  const nils = db.en("SELECT id FROM medlem WHERE anvandarnamn='nils'").id;
  await ok('POST', '/api/skipass', { kod: 'HEMLIGT123', medlem_id: nils, innehavare: 'Nils Nilsson' });
  const l = await ok('GET', '/api/liftkort/prova/HEMLIGT123');
  assert.equal(l.kant, true);
  assert.ok(!('innehavare' in l) && !('medlem_id' in l) && !('namn' in l), Object.keys(l).join(','));
});

test('provningen säger om kortet redan har ett giltigt liftkort i dag', async () => {
  // Så att ingen råkar köpa två.
  const publik = await ok('GET', '/api/liftkort/publik');
  assert.equal((await ok('GET', '/api/liftkort/prova/DUBBELT9999')).har_giltigt, false);
  await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'DUBBELT9999' });
  assert.equal((await ok('GET', '/api/liftkort/prova/DUBBELT9999')).har_giltigt, true);
});

test('kvittot nycklas på ordern, inte på kortnumret', async () => {
  // Annars kan vem som helst som sett kortet i liftkön läsa vad som
  // ligger på det.
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'OVERAXELN1' });
  assert.equal((await anrop('GET', `/api/liftkort/kvitto/${kop.order.nummer}?kod=fel`)).status, 404);
  assert.equal((await anrop('GET', `/api/liftkort/kvitto/${kop.order.nummer}`)).status, 404);
  assert.equal((await ok('GET', kvitto(kop))).kod, 'OVERAXELN1');
});

test('kvittot visar kortnumret som laddats', async () => {
  const publik = await ok('GET', '/api/liftkort/publik');
  const kop = await ok('POST', '/api/liftkort/kop', { artikel_id: publik.artiklar[0].id, kod: 'VISAMIG123' });
  const k = await ok('GET', kvitto(kop));
  assert.equal(k.kod, 'VISAMIG123');
  assert.equal(k.liftkort[0].betalning, 'uppgiven');
});

// ---------------------------------------------------------------------------
// NFC-kopplingen
// ---------------------------------------------------------------------------

test('kontrollanten kopplar ett chip till ett kort och kan sedan blippa med NFC', async () => {
  // Ett Skidata-kort bär inget vi skrivit. Chippets UID är ett nummer
  // tillverkaren satt, utan samband med det tryckta kortnumret – först
  // kopplingen gör NFC användbart alls.
  await loggaIn('lia');
  const p = await ok('POST', '/api/skipass', { kod: 'NFCKORT-01' });
  await loggaIn('kim');
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });

  await loggaIn('lia');
  const kopplat = await ok('POST', '/api/skipass/nfc', { kod: 'NFCKORT-01', nfc_id: '04:A2:3B:19:77:C0' });
  assert.equal(kopplat.nfc_id, '04A23B1977C0');

  const d = await ok('POST', '/api/blipp', { kod: '04 a2 3b 19 77 c0', metod: 'nfc' });
  assert.equal(d.resultat, 'giltigt');
  await loggaIn('kim');
});

test('samma kort hittas vilket håll läsaren än ger UID:t', async () => {
  // Kontrollantens telefon kopplar kortet med Androids bakvända ordning.
  // Senare söker kassan på numret så som det står i Skidatas export, eller
  // blippar det med en USB-läsare. Det måste vara samma kort, annars blir
  // ett fysiskt kort två skipass och mikroadministrationen är tillbaka.
  const p = await ok('POST', '/api/skipass', { kod: 'ISOKORT-01' });
  await ok('POST', `/api/skipass/${p.id}/liftkort`, { artikel_id: DAGKORT, betalsatt: 'swish' });

  const kopplat = await ok('POST', '/api/skipass/nfc', {
    kod: 'ISOKORT-01', nfc_id: '0DD1CD21080104E0',
  });
  assert.equal(kopplat.nfc_id, 'E004010821CDD10D');

  // Blippat med telefonens ordning.
  assert.equal((await ok('POST', '/api/blipp', {
    kod: '0DD1CD21080104E0', metod: 'nfc',
  })).resultat, 'giltigt');

  // Och med den ordning alla andra läsare ger.
  assert.equal((await ok('POST', '/api/blipp', {
    kod: 'E0 04 01 08 21 CD D1 0D', metod: 'nfc',
  })).resultat, 'giltigt');
});

test('ett chip hör till ett kort och inget annat', async () => {
  // Två kort på samma UID gör varje blippning tvetydig, och kontrollen
  // kan inte svara på sin enda fråga.
  await ok('POST', '/api/skipass', { kod: 'NFCKORT-02' });
  await ok('POST', '/api/skipass', { kod: 'NFCKORT-03' });
  await ok('POST', '/api/skipass/nfc', { kod: 'NFCKORT-02', nfc_id: 'DEADBEEF01' });
  const r = await anrop('POST', '/api/skipass/nfc', { kod: 'NFCKORT-03', nfc_id: 'DEADBEEF01' });
  assert.equal(r.status, 409);
  assert.match(r.kropp.fel, /NFCKORT02/);
});

test('ett byte av chip syns i anteckningen', async () => {
  // Kortet kan ha fått nytt chip – eller så har någon kopplat fel.
  await ok('POST', '/api/skipass', { kod: 'NFCKORT-04' });
  await ok('POST', '/api/skipass/nfc', { kod: 'NFCKORT-04', nfc_id: 'AAAA111111' });
  const p = await ok('POST', '/api/skipass/nfc', { kod: 'NFCKORT-04', nfc_id: 'BBBB222222' });
  assert.equal(p.nfc_id, 'BBBB222222');
  assert.match(p.anteckning, /NFC bytt från AAAA111111/);
});

test('ett okänt kortnummer går inte att koppla till', async () => {
  const r = await anrop('POST', '/api/skipass/nfc', { kod: 'FINNSINTE9', nfc_id: 'CCCC333333' });
  assert.equal(r.status, 404);
});

test('en vanlig medlem kopplar inga chip', async () => {
  await loggaIn('nils');
  assert.equal((await anrop('POST', '/api/skipass/nfc', { kod: 'NFCKORT-02', nfc_id: 'EEEE444444' })).status, 403);
  await loggaIn('kim');
});

// --- Pengarna ska finnas i böckerna --------------------------------------
//
// Tre hål som alla hade samma form: pengar bytte ägare utan att någon
// verifikation skrevs. De upptäcktes av en parallell granskning av
// ekonomin, och de ser oskyldiga ut i koden - ingen av dem kastar fel,
// ingen av dem syns i gränssnittet. De syns först när kassören stämmer
// av och saknar trettiotusen.

/** Liftkortet som ligger på ett skipass med den här koden. */
const kortetPa = (kod) => db.en(
  `SELECT k.* FROM liftkort k JOIN skipass s ON s.id=k.skipass_id
    WHERE s.kod=? ORDER BY k.id DESC LIMIT 1`, kod);

const verifikationForOrder = (order_id) =>
  db.en("SELECT * FROM verifikation WHERE referens_slag='order' AND referens_id=?", order_id);

const radbelopp = (v, konto) =>
  db.alla('SELECT * FROM verifikationsrad WHERE verifikation_id=?', v.id)
    .filter((r) => String(r.konto) === String(konto))
    .reduce((s, r) => s + (r.debet_ore || 0) - (r.kredit_ore || 0), 0);

test('ett sålt liftkort hamnar i bokföringen', async () => {
  // Hålet: saljLiftkort() skapade ordern med status betald men anropade
  // aldrig bokforOrder(). Hundra dagkort gav noll kronor i bokförd intäkt.
  const pass = await ok('POST', '/api/skipass', { kod: 'BOK-0001' });
  const { order } = await ok('POST', `/api/skipass/${pass.id}/liftkort`, {
    artikel_id: DAGKORT, betalsatt: 'swish',
  });
  const v = verifikationForOrder(order.id);
  assert.ok(v, 'försäljningen ska ha en verifikation');
  // 270 kr in på betalkontot, 270 kr ut som intäkt.
  assert.equal(order.belopp_ore, 27000);
  const summa = db.alla('SELECT * FROM verifikationsrad WHERE verifikation_id=?', v.id)
    .reduce((s, r) => s + (r.debet_ore || 0), 0);
  assert.equal(summa, 27000);
});

test('en gästs uppgivna betalning bokförs inte förrän kassan sett pengarna', async () => {
  // Det omvända hålet vore lika illa: att bokföra en Swish ingen sett.
  // Gästrutten lämnar med flit ut så lite som möjligt till en anropare
  // utan inloggning: ingen order-id, inget liftkort. Provet slår upp dem.
  const kop = await ok('POST', '/api/liftkort/kop', {
    artikel_id: DAGKORT, mobil: '0701234567',
  }, { utanInloggning: true });
  const k = kortetPa(kop.kod);
  assert.equal(k.betalning, 'uppgiven');
  assert.equal(verifikationForOrder(k.order_id), null,
    'en uppgiven betalning är inte sedd och ska inte bokföras');

  // Kassan kvitterar: nu finns pengarna, och nu ska de in i böckerna.
  await ok('PATCH', `/api/liftkort/${k.id}`, { betalning: 'bekraftad' });
  assert.ok(verifikationForOrder(k.order_id), 'kvitteringen ska bokföra ordern');
  const order = db.en('SELECT * FROM kundorder WHERE id=?', k.order_id);
  assert.equal(order.status, 'betald');
  assert.ok(order.betald_tid, 'en betald order ska bära sin tid');
});

test('kvittering två gånger bokför inte två gånger', async () => {
  const kop = await ok('POST', '/api/liftkort/kop', {
    artikel_id: DAGKORT, mobil: '0701234568',
  }, { utanInloggning: true });
  const k = kortetPa(kop.kod);
  await ok('PATCH', `/api/liftkort/${k.id}`, { betalning: 'bekraftad' });
  await ok('PATCH', `/api/liftkort/${k.id}`, { betalning: 'bekraftad' });
  const antal = db.alla(
    "SELECT * FROM verifikation WHERE referens_slag='order' AND referens_id=?", k.order_id);
  assert.equal(antal.length, 1, 'en order, en verifikation');
});

test('ett återköp backar försäljningen i bokföringen', async () => {
  // Hålet: återköpet var en statusändring. Rapporten räknade bort kortet,
  // men intäkten låg kvar bokförd. Femhundra kronor för hög intäkt per
  // återköp, och ingenting som avslöjade det.
  const pass = await ok('POST', '/api/skipass', { kod: 'BOK-0002' });
  const { liftkort, order } = await ok('POST', `/api/skipass/${pass.id}/liftkort`, {
    artikel_id: DAGKORT, betalsatt: 'kort',
  });
  const v = verifikationForOrder(order.id);
  assert.ok(v);

  await ok('PATCH', `/api/liftkort/${liftkort.id}`, { status: 'aterkopt' });
  const rattelse = db.en('SELECT * FROM verifikation WHERE rattar_id=?', v.id);
  assert.ok(rattelse, 'återköpet ska skriva en motverifikation');

  // Nettot på intäktskontot ska vara noll efter återköpet.
  const konto = db.en('SELECT konto FROM verifikationsrad WHERE verifikation_id=? AND kredit_ore>0', v.id).konto;
  assert.equal(radbelopp(v, konto) + radbelopp(rattelse, konto), 0,
    'intäkten ska vara helt backad');
});

test('ett återköp två gånger backar bara en gång', async () => {
  const pass = await ok('POST', '/api/skipass', { kod: 'BOK-0003' });
  const { liftkort, order } = await ok('POST', `/api/skipass/${pass.id}/liftkort`, {
    artikel_id: DAGKORT, betalsatt: 'kontant',
  });
  const v = verifikationForOrder(order.id);
  await ok('PATCH', `/api/liftkort/${liftkort.id}`, { status: 'aterkopt' });
  await ok('PATCH', `/api/liftkort/${liftkort.id}`, { status: 'aterkopt' });
  assert.equal(db.alla('SELECT * FROM verifikation WHERE rattar_id=?', v.id).length, 1);
});
