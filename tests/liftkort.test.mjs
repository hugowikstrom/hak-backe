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
  giltighetFor, normaliseraKod, provaBlipp, sasongsslut, skaKlippa, garAtt,
} = await import('../server/liftkort.mjs');

// ---------------------------------------------------------------------------
// Koden
// ---------------------------------------------------------------------------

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
const loggaIn = (anvandarnamn) => {
  kaka = '';
  return ok('POST', '/api/logga-in', { anvandarnamn, losenord: 'hemligt' });
};

let DAGKORT;
let SASONG;
let KLIPP;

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
