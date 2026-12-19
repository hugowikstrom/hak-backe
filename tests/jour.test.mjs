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

const { jourfraga, jourlage, krockar, luckor, minut, standardperiod, tackning, telefonlank } = await import('../server/jour.mjs');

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
  // Bea äger schemat i kraft av sin roll. Jouren är anläggningsansvarigs
  // bord – backansvarig räcker inte, och det provas längre ner.
  db.spara('medlem', {
    anvandarnamn: 'bea', namn: 'Bea Back', roll: 'anlaggningsansvarig', telefon: '070-111 22 33',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('medlem', {
    anvandarnamn: 'nils', namn: 'Nils Utan', roll: 'medlem',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  // Bosse är backansvarig och ska nekas. Jorun är vanlig medlem men har
  // fått uppdraget – hon ska släppas in.
  db.spara('medlem', {
    anvandarnamn: 'bosse', namn: 'Bosse Backe', roll: 'backansvarig', telefon: '070-222 33 44',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  const jorun = db.spara('medlem', {
    anvandarnamn: 'jorun', namn: 'Jorun Jour', roll: 'medlem', telefon: '070-333 44 55',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('uppdrag', { medlem_id: jorun, slag: 'jouransvarig' });
  await ok('POST', '/api/logga-in', { anvandarnamn: 'bea', losenord: 'hemligt' });
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Schemat läggs i bemanningen
// ---------------------------------------------------------------------------
//
// Jouren är en position i rutnätet. Att lägga jouren är att boka någon på
// ett jourpass, med bemanningens egna rutter – det finns inga egna
// skrivrutter för jour längre, och det är hela poängen: ett schema, en vy.

/** Jourpositionens id, som bemanningen känner den. */
const jourpos = async () => (await ok('GET', '/api/jour')).position.id;

/** Ett jourdygn i rutnätet, med eller utan någon bokad på sig. */
const laggJour = async (datum, start, slut, medlem_id = null) => {
  const r = await ok('POST', '/api/bemanning/pass', {
    datum, start, slut, position_id: await jourpos(),
  });
  const id = r.ids[0];
  if (medlem_id) await ok('POST', `/api/bemanning/pass/${id}/boka`, { medlem_id });
  return id;
};

const dag = (dagar) => {
  const d = new Date(Date.now() + dagar * 864e5);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

test('jourpositionen finns i bemanningen från start', async () => {
  const d = await ok('GET', '/api/jour');
  assert.equal(d.position.nyckel, 'jour');
  // Rollkravet är det som hindrar att någon bokar sig på en natt hen inte
  // kan ta. Rutnätet döljer knappen, och bokningen vägrar.
  assert.equal(d.position.kravs_roll, 'backansvarig');
});

test('ett bokat jourdygn är den man ringer', async () => {
  // Passet börjar i går 08:00 och slutar i dag 08:00 om klockan är före
  // åtta, annars i dag–i morgon. Vi lägger det så att det pågår nu.
  const nuTimme = new Date().getHours();
  const start = `${String(Math.max(0, nuTimme - 1)).padStart(2, '0')}:00`;
  await laggJour(dag(0), start, start, 1);

  const nu = await ok('GET', '/api/jour/nu');
  assert.equal(nu.ring.namn, 'Bea Back');
  assert.equal(nu.ring.lank, '0701112233');
  assert.equal(nu.ring.kalla, 'schema');
  assert.equal(nu.lucka, false);
});

test('ett jourdygn går över midnatt och läses tillbaka som ett dygn', async () => {
  await laggJour(dag(3), '08:00', '08:00', 1);
  const d = await ok('GET', '/api/jour');
  const p = d.pass.find((x) => x.fran === `${dag(3)} 08:00`);
  assert.ok(p, JSON.stringify(d.pass.map((x) => x.fran)));
  // Slutet ligger på nästa dygn, för 08:00–08:00 är tjugofyra timmar.
  assert.equal(p.till, `${dag(4)} 08:00`);
});

test('ett obokat jourdygn är ett hål, inte en bemannad natt', async () => {
  const id = await laggJour(dag(6), '08:00', '08:00');
  const d = await ok('GET', '/api/jour');
  assert.ok(d.obemannade.some((p) => p.id === id), 'passet ska räknas som obemannat');
  // Och hålet ska synas. Hade passet räknats som bemannat bara för att
  // rutan finns hade schemat tigit om precis det man vill bli varnad för.
  assert.ok(
    d.luckor.some((l) => l.fran <= `${dag(6)} 08:00` && l.till > `${dag(6)} 08:00`),
    JSON.stringify(d.luckor)
  );
});

test('olika personer kan ta olika dygn', async () => {
  // Det här var hela anledningen till flytten: schemat ska gå att lägga på
  // flera, inte bara bäras av en.
  const bosse = db.en("SELECT id FROM medlem WHERE anvandarnamn='bosse'").id;
  await laggJour(dag(10), '08:00', '08:00', 1);
  await laggJour(dag(11), '08:00', '08:00', bosse);

  const d = await ok('GET', '/api/jour');
  const namn = d.pass
    .filter((p) => p.fran.startsWith(dag(10)) || p.fran.startsWith(dag(11)))
    .map((p) => p.medlem_namn);
  assert.deepEqual(namn, ['Bea Back', 'Bosse Backe']);
});

test('den som inte uppfyller rollkravet går inte att boka på jour', async () => {
  const id = await laggJour(dag(13), '08:00', '08:00');
  const nils = db.en("SELECT id FROM medlem WHERE anvandarnamn='nils'").id;
  const r = await anrop('POST', `/api/bemanning/pass/${id}/boka`, { medlem_id: nils });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /kräver rollen backansvarig/);
});

test('en bokad utan telefonnummer syns som schemalagd men inte ringbar', async () => {
  // Rollkravet släpper igenom, numret saknas ändå. Då ska det sägas rakt
  // ut – ett namn utan nummer är inget svar klockan två på natten.
  const utan = db.spara('medlem', {
    anvandarnamn: 'ulla', namn: 'Ulla Utan', roll: 'backansvarig', losenordshash: 'x', kompetens: '[]',
  });
  const nuTimme = new Date().getHours();
  await laggJour(dag(20), `${String(nuTimme).padStart(2, '0')}:00`, '08:00', utan);
  const d = await ok('GET', '/api/jour');
  const p = d.pass.find((x) => x.medlem_id === utan);
  assert.equal(p.medlem_telefon, null);
  db.kor('DELETE FROM medlem WHERE id=?', utan);
});

test('schemat visar hålen och vad reserven täcker', async () => {
  const d = await ok('GET', '/api/jour');
  assert.ok(d.pass.length >= 2);
  assert.ok(d.luckor.length >= 1, JSON.stringify(d.luckor));
  assert.equal(d.reserv, null);

  await ok('PUT', '/api/jour/reserv', { namn: 'Anläggningsansvarig', telefon: '070-555 00 11' });
  const e = await ok('GET', '/api/jour');
  assert.equal(e.reserv.telefon, '070-555 00 11');
  // Reserven fyller inte hålet, den gör det ringbart.
  assert.ok(e.luckor.length >= 1);
});

test('ett reservnummer som inte går att ringa refuseras', async () => {
  const r = await anrop('PUT', '/api/jour/reserv', { namn: 'Någon', telefon: 'ring mig' });
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /ser inte ut som ett telefonnummer/);
  await ok('PUT', '/api/jour/reserv', { namn: 'Anläggningsansvarig', telefon: '070-555 00 11' });
});

test('en medlem får se jouren men inte lägga den', async () => {
  const bea = kaka;
  await ok('POST', '/api/logga-in', { anvandarnamn: 'nils', losenord: 'hemligt' });
  const nu = await ok('GET', '/api/jour/nu');
  assert.ok(nu.ring, 'den som går pass ska se vem hen får väcka');
  const r = await anrop('POST', '/api/bemanning/pass', {
    datum: dag(30), start: '08:00', slut: '08:00', position_id: 1,
  });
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

test('ett jourdygn går att ta bort när ingen står på det', async () => {
  const id = await laggJour(dag(25), '08:00', '08:00');
  await ok('DELETE', `/api/bemanning/pass/${id}`);
  const d = await ok('GET', '/api/jour');
  assert.ok(!d.pass.some((p) => p.id === id));
});

test('autoplaneringen rör inte jouren', async () => {
  // Ett jourdygn är 24 timmar mot en säsongskvot på 20. Toge
  // autoplaneringen med det skulle den som fick dygnet vara utkvoterad
  // från allt annat i backen.
  await laggJour(dag(15), '08:00', '08:00');
  const r = await ok('POST', '/api/bemanning/autoplan', { fran: dag(14), till: dag(16) });
  const jour = await jourpos();
  assert.ok(
    !r.tilldelningar.some((t) => t.position_id === jour),
    JSON.stringify(r.tilldelningar)
  );
});

// ---------------------------------------------------------------------------
// Täckningen: när jouren ska finnas
// ---------------------------------------------------------------------------

const REGEL = { produktion_fran: '2026-12-20', produktion_till: '2026-12-22', dagtid: '08:00-20:00' };

test('täckningen är dygnet runt under produktionen och dagtid däremellan', () => {
  const t = tackning(REGEL, '2026-12-19 00:00', '2026-12-24 00:00');
  assert.deepEqual(t, [
    // Dagen före: bara dagtid.
    { fran: '2026-12-19 08:00', till: '2026-12-19 20:00' },
    // Produktionsdygnen slås ihop till en obruten sträcka – det är vad
    // "dygnet runt" betyder, och tre rader hade sagt något annat.
    { fran: '2026-12-20 00:00', till: '2026-12-23 00:00' },
    // Dagen efter: dagtid igen.
    { fran: '2026-12-23 08:00', till: '2026-12-23 20:00' },
  ]);
});

test('täckningen klipps mot fönstret man frågar om', () => {
  const t = tackning(REGEL, '2026-12-21 12:00', '2026-12-21 18:00');
  assert.deepEqual(t, [{ fran: '2026-12-21 12:00', till: '2026-12-21 18:00' }]);
  assert.deepEqual(tackning(REGEL, '2026-12-24 21:00', '2026-12-25 02:00'), []);
});

test('utan regel finns ingen täckning att mäta mot', () => {
  assert.deepEqual(tackning(null, '2026-12-19 00:00', '2026-12-24 00:00'), []);
  assert.deepEqual(tackning({ dagtid: 'strunt' }, '2026-12-19 00:00', '2026-12-24 00:00'), []);
  assert.deepEqual(tackning(REGEL, '2026-12-24 00:00', '2026-12-19 00:00'), []);
});

test('en natt i mars är inget hål – ett tappat produktionsdygn är det', () => {
  // Jour hela produktionsperioden utom ett dygn, och inget alls utanför.
  const pass = [
    { fran: '2026-12-20 00:00', till: '2026-12-21 08:00', slag: 'ordinarie' },
    { fran: '2026-12-22 08:00', till: '2026-12-23 00:00', slag: 'ordinarie' },
  ];
  const hal = luckor(pass, '2026-12-19 00:00', '2026-12-24 00:00', REGEL);

  // Nätterna 19 och 23 december ligger utanför produktionsperioden och ska
  // inte larma. Dygnet 21–22 december ska.
  assert.ok(
    hal.some((l) => l.fran === '2026-12-21 08:00' && l.till === '2026-12-22 08:00'),
    JSON.stringify(hal)
  );
  assert.ok(!hal.some((l) => l.fran.startsWith('2026-12-19 20:00')), JSON.stringify(hal));
  assert.ok(!hal.some((l) => l.till === '2026-12-20 00:00'), JSON.stringify(hal));

  // Dagtiden 19 och 23 december är däremot täckning som saknar jour.
  assert.ok(hal.some((l) => l.fran === '2026-12-19 08:00'), JSON.stringify(hal));
  assert.ok(hal.some((l) => l.fran === '2026-12-23 08:00'), JSON.stringify(hal));
});

test('utan regel räknas hålen som förut', () => {
  const pass = [{ fran: '2026-12-20 00:00', till: '2026-12-21 00:00', slag: 'ordinarie' }];
  const hal = luckor(pass, '2026-12-19 00:00', '2026-12-22 00:00');
  assert.equal(hal.length, 2);
  assert.equal(hal[0].fran, '2026-12-19 00:00');
  assert.equal(hal[1].slutet, true);
});

// ---------------------------------------------------------------------------
// Vem som får lägga schemat
// ---------------------------------------------------------------------------

test('täckningsregeln sparas och läses tillbaka', async () => {
  const r = await ok('PUT', '/api/jour/tackning', {
    produktion_fran: '2026-11-15', produktion_till: '2027-01-31', dagtid: '08:00-20:00',
  });
  assert.deepEqual(r, { produktion_fran: '2026-11-15', produktion_till: '2027-01-31', dagtid: '08:00-20:00' });
  const schema = await ok('GET', '/api/jour');
  assert.equal(schema.regel.produktion_fran, '2026-11-15');
  assert.ok(schema.tackning.length, 'schemat ska säga vad som ska täckas');
});

test('en trasig täckningsregel refuseras med ett begripligt besked', async () => {
  const fel = await anrop('PUT', '/api/jour/tackning', { produktion_fran: 'i vintras' });
  assert.equal(fel.status, 400);
  assert.match(fel.kropp.fel, /ÅÅÅÅ-MM-DD/);
  const bakvant = await anrop('PUT', '/api/jour/tackning', {
    produktion_fran: '2027-01-31', produktion_till: '2026-11-15',
  });
  assert.equal(bakvant.status, 400);
  const tid = await anrop('PUT', '/api/jour/tackning', { dagtid: '8-20' });
  assert.equal(tid.status, 400);
  assert.match(tid.kropp.fel, /HH:MM-HH:MM/);
});

test('backansvarig lägger jourdygn men äger inte täckningen', async () => {
  await ok('POST', '/api/logga-in', { anvandarnamn: 'bosse', losenord: 'hemligt' });
  // Läsningen är öppen: den som står i backen klockan två ska se vem hen
  // får väcka.
  assert.ok((await ok('GET', '/api/jour/nu')).text);

  // Sedan jouren flyttade in i bemanningen är dygnen backansvarigs bord,
  // som allt annat i rutnätet. Att boka någon på ett jourdygn är samma
  // slags handling som att boka någon på ett nattpass.
  const id = await laggJour(dag(40), '08:00', '08:00', 1);
  assert.ok(id);

  // Men täckningsregeln – vad jouren över huvud taget ska täcka – är
  // fortfarande anläggningsansvarigs, och den ändrar hen inte.
  assert.equal((await anrop('PUT', '/api/jour/tackning', { dagtid: '08:00-20:00' })).status, 403);
  assert.equal((await anrop('PUT', '/api/jour/reserv', { telefon: '070-000 00 00' })).status, 403);
});

test('en medlem med uppdraget jouransvarig lägger jourdygn, men inget annat', async () => {
  // Hela poängen med uppdraget: ansvaret ska gå att lämna över utan att
  // göra någon till anläggningsansvarig för allt annat. Sedan jouren
  // flyttade in i bemanningen betyder det att hen får röra jourraden i
  // rutnätet – och bara den.
  await ok('POST', '/api/logga-in', { anvandarnamn: 'jorun', losenord: 'hemligt' });
  const id = await laggJour(dag(45), '08:00', '08:00');
  assert.ok(id);
  await ok('DELETE', `/api/bemanning/pass/${id}`);

  // En annan position i backen hör inte till jouruppdraget, hur mycket hen
  // än äger jourraden.
  const annan = db.en("SELECT id FROM position WHERE nyckel='stora-backen'")?.id
    ?? db.spara('position', { nyckel: 'stora-backen', namn: 'Stora backen', ordning: 1 });
  const nekad = await anrop('POST', '/api/bemanning/pass', {
    datum: dag(45), start: '09:00', slut: '17:00', position_id: annan,
  });
  assert.equal(nekad.status, 403);

  // Täckningsregeln däremot är jourens egen, och den äger hen.
  await ok('PUT', '/api/jour/tackning', { dagtid: '08:00-20:00' });
  await ok('POST', '/api/logga-in', { anvandarnamn: 'bea', losenord: 'hemligt' });
});

// ---------------------------------------------------------------------------
// Schemat som läggs ut
// ---------------------------------------------------------------------------

const { schemalagg } = await import('../server/api/jour.mjs');

test('schemat är ett pass per dygn med överlämning 08:00', () => {
  const regel = { produktion_fran: '2026-12-15', produktion_till: '2026-12-20', dagtid: '08:00-20:00' };
  const pass = schemalagg(regel, '2026-12-17 14:30', 1);

  // Första passet börjar nu och slutar vid överlämningen – inte vid det
  // klockslag schemat råkade läggas ut. Ett byte 14:30 varje dygn är ett
  // byte någon missar.
  assert.deepEqual(pass[0], { fran: '2026-12-17 14:30', till: '2026-12-18 08:00' });
  assert.deepEqual(pass[1], { fran: '2026-12-18 08:00', till: '2026-12-19 08:00' });

  // Under produktionen löper passen dygnet runt, utan hål emellan.
  const prod = pass.filter((p) => p.fran < '2026-12-21 00:00');
  for (let i = 1; i < prod.length; i++) assert.equal(prod[i].fran, prod[i - 1].till);

  // Efter produktionsperioden: dagtid, och nätterna står tomma med flit.
  const efter = pass.find((p) => p.fran.startsWith('2026-12-22'));
  assert.deepEqual(efter, { fran: '2026-12-22 08:00', till: '2026-12-22 20:00' });

  // Inget pass är längre än ett dygn – varje dygn ska gå att lämna över
  // till någon annan med en ändring.
  for (const p of pass) assert.ok(p.till <= `${p.fran.slice(0, 10)} 23:59` || p.till <= nastaDygn(p.fran));
});

const nastaDygn = (tid) => {
  const d = new Date(`${tid.slice(0, 10)}T12:00:00`);
  d.setDate(d.getDate() + 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${tid.slice(11, 16)}`;
};

test('ett schema bakåt i tiden läggs inte ut', () => {
  const regel = { produktion_fran: '2020-01-01', produktion_till: '2020-01-31', dagtid: '08:00-20:00' };
  assert.deepEqual(schemalagg(regel, '2026-12-17 14:30', 4), []);
});

// ---------------------------------------------------------------------------
// Utgångspunkten för produktionsperioden
// ---------------------------------------------------------------------------

test('standardperioden följer vintern man står i', () => {
  // December hör till vintern som börjar samma år.
  assert.deepEqual(standardperiod(new Date('2026-12-19T07:45:00')), {
    produktion_fran: '2026-11-15', produktion_till: '2027-01-31', dagtid: '08:00-20:00',
  });

  // Januari hör till vintern som började året innan – annars hade schemat
  // lagts ut för en säsong som inte börjat, mitt under den som pågår.
  assert.deepEqual(standardperiod(new Date('2027-01-20T07:45:00')), {
    produktion_fran: '2026-11-15', produktion_till: '2027-01-31', dagtid: '08:00-20:00',
  });

  // Maj och framåt räknas till vintern som kommer.
  assert.equal(standardperiod(new Date('2027-06-01T12:00:00')).produktion_fran, '2027-11-15');

  // Och den åldras inte: ett år senare pekar den på året efter.
  assert.equal(standardperiod(new Date('2030-12-01T12:00:00')).produktion_till, '2031-01-31');
});

test('schemat läggs ut i lokal tid, inte i UTC', () => {
  // toISOString() ligger en timme fel i svensk vintertid. Ett pass som
  // börjar 06:45 när klockan är 07:45 ser ut som ett pass någon redan
  // missat, och strax efter midnatt hamnar hela dygnet på fel datum.
  const stund = new Date('2026-12-19T07:45:00');
  const lokalt = `${stund.getFullYear()}-12-19 07:45`;
  const pass = schemalagg(
    { produktion_fran: '2026-12-15', produktion_till: '2026-12-25', dagtid: '08:00-20:00' },
    lokalt,
    1
  );
  assert.equal(pass[0].fran, '2026-12-19 07:45');
  assert.notEqual(pass[0].fran.slice(11), stund.toISOString().slice(11, 16));
});

// ---------------------------------------------------------------------------
// Flytten in i bemanningen
// ---------------------------------------------------------------------------
//
// Jourschemat låg förut i en egen tabell. Flytten körs en gång vid
// uppstart och får varken tappa ett dygn eller lägga samma dygn två
// gånger – den körs ju vid varje omstart.

const { sakerstallJour } = await import('../server/api/jour.mjs');

test('ett gammalt jourschema flyttas in i rutnätet med sin bokning', async () => {
  const pos = await jourpos();
  const bea = 1;
  // Simulera ett schema från före flytten, och nollställ flyttflaggan så
  // att migreringen kör igen.
  db.kor("DELETE FROM installning WHERE nyckel='jour_flyttad_till_bemanning'");
  db.spara('jourpass', {
    fran: `${dag(60)} 08:00`, till: `${dag(61)} 08:00`,
    medlem_id: bea, slag: 'ordinarie', anteckning: 'Från det gamla schemat',
  });

  sakerstallJour();

  const p = db.en('SELECT * FROM pass WHERE datum=? AND position_id=?', dag(60), pos);
  assert.ok(p, 'dygnet ska finnas som bemanningspass');
  assert.equal(p.start, '08:00');
  assert.equal(p.slut, '08:00');
  assert.equal(p.anteckning, 'Från det gamla schemat');
  const b = db.en('SELECT * FROM bokning WHERE pass_id=?', p.id);
  assert.equal(b.medlem_id, bea);
  // Tilldelad och inte bokad: det var systemet som satte personen.
  assert.equal(b.status, 'tilldelad');
  assert.equal(b.kalla, 'admin');
});

test('flytten körs inte två gånger', async () => {
  const pos = await jourpos();
  const fore = db.en('SELECT count(*) AS n FROM pass WHERE position_id=?', pos).n;
  sakerstallJour();
  sakerstallJour();
  assert.equal(db.en('SELECT count(*) AS n FROM pass WHERE position_id=?', pos).n, fore);
  // Och inga dubbla bokningar på samma dygn.
  const dubbla = db.en(
    `SELECT count(*) AS n FROM (
       SELECT pass_id, medlem_id, count(*) AS c FROM bokning GROUP BY pass_id, medlem_id HAVING c > 1)`
  ).n;
  assert.equal(dubbla, 0);
});

test('ett gammalt pass på ett löst namn flyttas som obemannat, med namnet kvar', async () => {
  const pos = await jourpos();
  db.kor("DELETE FROM installning WHERE nyckel='jour_flyttad_till_bemanning'");
  db.spara('jourpass', {
    fran: `${dag(70)} 08:00`, till: `${dag(71)} 08:00`,
    namn: 'Liftservice AB', telefon: '060-11 22 33', slag: 'ordinarie',
  });

  sakerstallJour();

  const p = db.en('SELECT * FROM pass WHERE datum=? AND position_id=?', dag(70), pos);
  assert.ok(p, 'dygnet ska finnas även utan någon bokad');
  // Kontakten får inte försvinna tyst bara för att den inte går att boka.
  assert.match(p.anteckning, /Liftservice AB/);
  assert.match(p.anteckning, /060-11 22 33/);
  assert.equal(db.en('SELECT count(*) AS n FROM bokning WHERE pass_id=?', p.id).n, 0);
});

test('jourdygn räknas inte in i bemanningskvoten', async () => {
  // Ett jourdygn är 24 timmar mot en säsongskvot på 20. Räknades det som
  // bemanning hade den som tagit en vecka sett ut att ha gjort åtta
  // säsongers arbete, och varje dygn hade bokförts som ett nattpass.
  const fore = (await ok('GET', '/api/bemanning/lage?alla=1')).find((l) => l.medlem_id === 1);
  await laggJour(dag(80), '08:00', '08:00', 1);
  await laggJour(dag(81), '08:00', '08:00', 1);
  const efter = (await ok('GET', '/api/bemanning/lage?alla=1')).find((l) => l.medlem_id === 1);

  assert.equal(efter.timmar, fore.timmar, 'kvoten ska stå still');
  assert.equal(efter.natt, fore.natt, 'ett jourdygn är inte ett nattpass');
  // Men dygnen ska synas, inte försvinna.
  assert.equal(efter.jourdygn, fore.jourdygn + 2);
});

test('flytten skriver om anteckningen som pekade på en borttagen knapp', async () => {
  const pos = await jourpos();
  db.kor("DELETE FROM installning WHERE nyckel='jour_flyttad_till_bemanning'");
  db.spara('jourpass', {
    fran: `${dag(90)} 08:00`, till: `${dag(91)} 08:00`, medlem_id: 1, slag: 'ordinarie',
    anteckning: 'Lagt av systemet vid uppstart. Hela perioden går på en person tills rotationen är satt – lämna över dygn med Ändra.',
  });
  sakerstallJour();
  const p = db.en('SELECT * FROM pass WHERE datum=? AND position_id=?', dag(90), pos);
  assert.match(p.anteckning, /lägg om dygn i bemanningen/);
  assert.ok(!/Ändra/.test(p.anteckning), p.anteckning);
});
