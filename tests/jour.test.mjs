// Jouren: vem man ringer när något gått sönder, klockan två på natten.
//
// Testerna här håller fast tre regler som det är frestande att mjuka upp
// när någon vill att knappen "alltid ska ge ett svar":
//
//   Reserven är inte jour. Klubbens stående nummer får visas när schemat har
//   en lucka, men svaret ska säga att det ÄR en lucka. Den som ringer måste
//   veta om hen väcker någon som väntat sig samtalet.
//
//   Ett namn utan nummer är inget svar. Står någon i schemat utan telefon
//   sägs det rakt ut, och ronden pekas vidare till nästa i ordningen.
//
//   "Ring jour" är ingen rond. Säger man bara det ska ingen mätning och
//   inget utkast uppstå av det.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Databasen pekas om innan en enda serverfil laddas – importkedjan drar in
// db.mjs via moduler man inte tänker på.
const katalog = mkdtempSync(join(tmpdir(), 'hak-jour-'));
process.env.HAK_DB = join(katalog, 'jour.db');
process.env.HAK_PORT = '8477';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const { jourfraga, jourlage, krockar, luckor, minut, telefonlank } = await import('../server/jour.mjs');

// ---------------------------------------------------------------------------
// Tid och nummer
// ---------------------------------------------------------------------------

test('tider klipps till minut och jämförs som text', () => {
  assert.equal(minut('2026-12-14 18:00:00'), '2026-12-14 18:00');
  assert.equal(minut('2026-12-14T18:00'), '2026-12-14 18:00');
  assert.equal(minut('2026-12-14'), '2026-12-14 00:00');
  // Texten sorterar som tiden gör, över dygnsgränsen.
  assert.ok(minut('2026-12-14 23:00') < minut('2026-12-15 01:00'));
});

test('bara något som går att ringa blir en länk', () => {
  assert.equal(telefonlank('070-123 45 67'), '0701234567');
  assert.equal(telefonlank('+46 (0)60 11 22 33'), '+46060112233');
  assert.equal(telefonlank('ring Jonas'), null);
  assert.equal(telefonlank(''), null);
  assert.equal(telefonlank(null), null);
});

// ---------------------------------------------------------------------------
// Vem som har jour
// ---------------------------------------------------------------------------

const JONAS = {
  id: 1, fran: '2026-12-14 18:00', till: '2026-12-15 06:00',
  medlem_namn: 'Jonas Berg', medlem_telefon: '070-123 45 67', slag: 'ordinarie',
};
const EVA = {
  id: 3, fran: '2026-12-17 18:00', till: '2026-12-18 06:00',
  medlem_namn: 'Eva Lind', medlem_telefon: '070-999 88 77', slag: 'ordinarie',
};

test('den som har jour nu är den man ringer', () => {
  const l = jourlage({ pass: [JONAS, EVA], nu: new Date(2026, 11, 14, 22, 0) });
  assert.equal(l.ring.namn, 'Jonas Berg');
  assert.equal(l.ring.lank, '0701234567');
  assert.equal(l.ring.kalla, 'schema');
  assert.equal(l.lucka, false);
  assert.match(l.text, /Jonas Berg har jour till i morgon 06:00/);
});

test('ett pass som slutat är inte jour längre', () => {
  const l = jourlage({ pass: [JONAS, EVA], nu: new Date(2026, 11, 15, 12, 0) });
  assert.equal(l.ring, null);
  assert.equal(l.lucka, true);
  assert.equal(l.nasta.namn, 'Eva Lind');
  assert.match(l.text, /Ingen har jour just nu/);
});

test('reservnumret visas vid lucka – men aldrig som jour', () => {
  const l = jourlage({
    pass: [JONAS],
    nu: new Date(2026, 11, 16, 3, 0),
    reserv: { namn: 'Anläggningsansvarig', telefon: '070-555 00 11' },
  });
  assert.equal(l.ring.kalla, 'reservnummer');
  assert.equal(l.lucka, true);
  // Svaret måste säga att ingen är schemalagd. Ett nummer utan den
  // upplysningen får någon att tro att hen väcker rätt person.
  assert.match(l.text, /Ingen jour är schemalagd/);
  assert.match(l.text, /Reservnumret/);
});

test('reserven tar inte över när någon faktiskt har jour', () => {
  const l = jourlage({
    pass: [JONAS],
    nu: new Date(2026, 11, 14, 22, 0),
    reserv: { namn: 'Anläggningsansvarig', telefon: '070-555 00 11' },
  });
  assert.equal(l.ring.kalla, 'schema');
  assert.equal(l.reservnummer.nummer, '070-555 00 11');
});

test('ett namn utan nummer är inget svar', () => {
  const utan = { id: 7, fran: '2026-12-14 18:00', till: '2026-12-15 06:00', namn: 'Pelle', slag: 'ordinarie' };
  const l = jourlage({ pass: [utan, { ...JONAS, id: 8, slag: 'reserv' }], nu: new Date(2026, 11, 14, 22, 0) });
  // Pelle står kvar i listan – han ÄR schemalagd – men den som går att
  // ringa är reserven.
  assert.equal(l.jour.length, 2);
  assert.equal(l.jour[0].namn, 'Pelle');
  assert.equal(l.jour[0].ringbar, false);
  assert.equal(l.ring.namn, 'Jonas Berg');
  assert.deepEqual(l.utan_nummer.map((p) => p.namn), ['Pelle']);
});

test('passets eget nummer går före medlemmens', () => {
  const l = jourlage({
    pass: [{ ...JONAS, telefon: '070-000 11 22' }],
    nu: new Date(2026, 11, 14, 22, 0),
  });
  assert.equal(l.ring.lank, '0700001122');
});

test('ordinarie står före reserv', () => {
  const l = jourlage({
    pass: [{ ...JONAS, id: 2, slag: 'reserv', medlem_namn: 'Backup' }, JONAS],
    nu: new Date(2026, 11, 14, 22, 0),
  });
  assert.deepEqual(l.jour.map((p) => p.slag), ['ordinarie', 'reserv']);
  assert.equal(l.ring.slag, 'ordinarie');
});

test('utan både schema och reservnummer sägs det rakt ut', () => {
  const l = jourlage({ pass: [], nu: new Date(2026, 11, 14, 22, 0) });
  assert.equal(l.ring, null);
  assert.match(l.text, /inget reservnummer är inlagt/);
});

// ---------------------------------------------------------------------------
// Hålen i schemat
// ---------------------------------------------------------------------------

test('luckorna är tiderna ingen har jour', () => {
  const l = luckor([JONAS, EVA], '2026-12-14 00:00', '2026-12-18 00:00');
  assert.deepEqual(l.map((x) => [x.fran, x.till]), [
    ['2026-12-14 00:00', '2026-12-14 18:00'],
    ['2026-12-15 06:00', '2026-12-17 18:00'],
  ]);
  assert.equal(l[0].timmar, 18);
});

test('en reserv täcker inte en lucka', () => {
  // Reserven backar upp någon som finns. Räknades den som täckning hade ett
  // schema utan ordinarie sett komplett ut.
  const bara = [{ id: 9, fran: '2026-12-14 00:00', till: '2026-12-20 00:00', slag: 'reserv', namn: 'Backup', telefon: '0700000000' }];
  assert.equal(luckor(bara, '2026-12-14 00:00', '2026-12-15 00:00').length, 1);
});

test('sammanhängande pass ger inga luckor', () => {
  const kedja = [
    { id: 1, fran: '2026-12-14 00:00', till: '2026-12-15 00:00', slag: 'ordinarie' },
    { id: 2, fran: '2026-12-15 00:00', till: '2026-12-16 00:00', slag: 'ordinarie' },
  ];
  assert.deepEqual(luckor(kedja, '2026-12-14 00:00', '2026-12-16 00:00'), []);
});

test('två ordinarie samtidigt är en oklarhet, inte en trygghet', () => {
  const k = krockar([
    { id: 1, fran: '2026-12-14 18:00', till: '2026-12-15 06:00', slag: 'ordinarie' },
    { id: 2, fran: '2026-12-15 00:00', till: '2026-12-15 12:00', slag: 'ordinarie' },
  ]);
  assert.equal(k.length, 1);
  assert.equal(k[0].fran, '2026-12-15 00:00');
  assert.equal(k[0].till, '2026-12-15 06:00');
  // En reserv som ligger över ordinarie är med flit och ingen krock.
  assert.equal(krockar([JONAS, { ...JONAS, id: 5, slag: 'reserv' }]).length, 0);
});

// ---------------------------------------------------------------------------
// "Ring jour"
// ---------------------------------------------------------------------------

test('begäran om jouren känns igen', () => {
  for (const t of ['Ring jour', 'ring jouren tack', 'Vem har jour?', 'journummer', 'Koppla mig till jouren', 'jourhavande'])
    assert.equal(jourfraga(t).begard, true, t);
});

test('en rapport om ett samtal är ingen begäran', () => {
  // "Jag ringde jouren i natt" hör hemma i journalen, inte i knappen.
  for (const t of ['Jag ringde jouren i går', 'Kontaktade jouren om pumpen', 'Pratade med jouren, allt lugnt'])
    assert.equal(jourfraga(t).begard, false, t);
});

test('sades bara "ring jour" är det ingen rond', () => {
  assert.deepEqual(jourfraga('ring jour'), { begard: true, enbart: true });
  assert.deepEqual(jourfraga('Ring jouren!'), { begard: true, enbart: true });
  // Mitt i en rond gäller båda: ronden skrivs, och numret följer med.
  assert.deepEqual(
    jourfraga('Minus 5 grader, 85 procent fukt, kanon 4 läcker – ring jouren'),
    { begard: true, enbart: false }
  );
});

test('en vanlig rond rör inte jouren', () => {
  for (const t of ['Inga avvikelser', 'Minus sju grader och 36 bar på vattnet', ''])
    assert.equal(jourfraga(t).begard, false, t);
});

// ---------------------------------------------------------------------------
// Hela vägen genom servern
// ---------------------------------------------------------------------------

const BAS = 'http://127.0.0.1:8477';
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

/** Lokal tid som servern jämför i, ett antal timmar från nu. */
const om = (timmar) => {
  const d = new Date(Date.now() + timmar * 36e5);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  db.spara('medlem', {
    anvandarnamn: 'bea', namn: 'Bea Back', roll: 'backansvarig', telefon: '070-111 22 33',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('medlem', {
    anvandarnamn: 'nils', namn: 'Nils Utan', roll: 'medlem',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  await ok('POST', '/api/logga-in', { anvandarnamn: 'bea', losenord: 'hemligt' });
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

test('ett jourpass läggs in och syns i läget', async () => {
  const p = await ok('POST', '/api/jour', { fran: om(-1), till: om(11), medlem_id: 1 });
  assert.equal(p.medlem_namn, 'Bea Back');
  const nu = await ok('GET', '/api/jour/nu');
  assert.equal(nu.ring.namn, 'Bea Back');
  assert.equal(nu.ring.lank, '0701112233');
  assert.equal(nu.lucka, false);
});

test('ett pass utan nummer refuseras – jouren måste gå att ringa', async () => {
  const r = await anrop('POST', '/api/jour', { fran: om(24), till: om(36), medlem_id: 2 });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Nils Utan har inget telefonnummer/);

  const b = await anrop('POST', '/api/jour', { fran: om(24), till: om(36), namn: 'Liftservice' });
  assert.equal(b.status, 400);
  assert.match(b.kropp.fel, /Skriv ett telefonnummer till Liftservice/);

  // Med nummer går det, också för någon utanför klubben.
  const c = await ok('POST', '/api/jour', { fran: om(24), till: om(36), namn: 'Liftservice', telefon: '060-11 22 33' });
  assert.equal(c.namn, 'Liftservice');
});

test('ett pass som slutar innan det börjat refuseras', async () => {
  const r = await anrop('POST', '/api/jour', { fran: om(48), till: om(40), medlem_id: 1 });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /sluta efter/);
});

test('ett nummer som inte går att ringa refuseras', async () => {
  const r = await anrop('POST', '/api/jour', { fran: om(60), till: om(72), namn: 'Någon', telefon: 'ring mig' });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /ser inte ut som ett telefonnummer/);
});

test('schemat visar hålen och vad reserven täcker', async () => {
  const d = await ok('GET', '/api/jour');
  assert.ok(d.pass.length >= 2);
  // Mellan det pågående passet och Liftservice finns ett hål.
  assert.ok(d.luckor.length >= 1, JSON.stringify(d.luckor));
  assert.equal(d.reserv, null);

  await ok('PUT', '/api/jour/reserv', { namn: 'Anläggningsansvarig', telefon: '070-555 00 11' });
  const e = await ok('GET', '/api/jour');
  assert.equal(e.reserv.telefon, '070-555 00 11');
  // Reserven fyller inte hålet, den gör det ringbart.
  assert.ok(e.luckor.length >= 1);
});

test('rotationen lägger ut en hel vända', async () => {
  const r = await ok('POST', '/api/jour/rotation', {
    fran: om(200), timmar: 24, antal: 4, deltagare: [{ medlem_id: 1 }],
  });
  assert.equal(r.skapade, 4);
  // Passen ligger kant i kant, utan hål emellan.
  const tider = r.pass.map((p) => [p.fran, p.till]).sort();
  for (let i = 1; i < tider.length; i++) assert.equal(tider[i][0], tider[i - 1][1]);
});

test('rotationen vägrar lägga in någon som inte går att ringa', async () => {
  const r = await anrop('POST', '/api/jour/rotation', {
    fran: om(400), timmar: 24, antal: 2, deltagare: [{ medlem_id: 2 }],
  });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /telefonnummer/);
});

test('en medlem får se jouren men inte ändra den', async () => {
  const bea = kaka;
  await ok('POST', '/api/logga-in', { anvandarnamn: 'nils', losenord: 'hemligt' });
  const nu = await ok('GET', '/api/jour/nu');
  assert.ok(nu.ring, 'den som går pass ska se vem hen får väcka');
  const r = await anrop('POST', '/api/jour', { fran: om(500), till: om(512), medlem_id: 1 });
  assert.equal(r.status, 403);
  kaka = bea;
});

test('"ring jour" i ronden ger numret, inte en rond', async () => {
  const r = await ok('POST', '/api/snorond/tal', { text: 'Ring jour', kalla: 'test' });
  assert.equal(r.rond, null, 'ingen rond får uppstå av en begäran om jouren');
  assert.ok(r.jour.ring, 'numret ska komma fram');
  assert.equal(r.jour.ring.namn, 'Bea Back');
  // Och ingen driftpost eller mätning får ha skapats.
  assert.equal(db.en('SELECT count(*) AS n FROM matning').n, 0);
});

test('jour mitt i en rond ger både ronden och numret', async () => {
  const r = await ok('POST', '/api/snorond/tal', {
    text: 'Minus fem grader, 85 procent fukt. Kanonen vid lans fyra läcker – ring jouren.',
    kalla: 'test',
  });
  assert.ok(r.rond, 'ronden ska skrivas');
  assert.equal(r.rond.forslag.varden.lufttemp, -5);
  assert.ok(r.jour.ring, 'och jouren ska följa med svaret');
});

test('ett jourpass går att ta bort', async () => {
  const d = await ok('GET', '/api/jour');
  const p = d.pass.find((x) => x.namn === 'Liftservice');
  await ok('DELETE', `/api/jour/${p.id}`);
  const e = await ok('GET', '/api/jour');
  assert.ok(!e.pass.some((x) => x.id === p.id));
  assert.equal((await anrop('DELETE', `/api/jour/${p.id}`)).status, 404);
});
