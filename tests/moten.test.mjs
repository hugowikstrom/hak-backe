// Möten: kallelse, dagordning, protokoll, justering och beslutsuppföljning.
//
// Det som provas är de gränser som gör ett protokoll till ett protokoll.
// Ett dokument som går att skriva om i efterhand är ingen handling, och en
// beslutslista som bara sekreteraren kan bocka av slutar stämma i februari.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { idag, plusDagar } from '../server/tid.mjs';

const katalog = mkdtempSync(join(tmpdir(), 'hak-moten-'));
process.env.HAK_DB = join(katalog, 'test.db');
process.env.HAK_PORT = '8483';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const BAS = 'http://127.0.0.1:8483';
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

// Lokal tid, som servern. En UTC-dag strax efter midnatt gjorde att en
// kallelse som låg precis på fristen hamnade en dag fel.
const dagar = (n) => plusDagar(idag(), n);

let admin;
let sekr;
let ordf;
let vera;
const ID = {};

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  const { spara } = db;

  const medlem = (anvandarnamn, namn, roll = 'medlem') =>
    spara('medlem', {
      anvandarnamn, namn, roll, epost: `${anvandarnamn}@test`,
      losenordshash: hasha('hemligt'), kompetens: '[]',
    });

  ID.admin = medlem('admin', 'Admin Adminsson', 'admin');
  ID.annika = medlem('annika', 'Annika Ordförande');
  ID.sigrid = medlem('sigrid', 'Sigrid Sekreterare');
  ID.karin = medlem('karin', 'Karin Kassör');
  ID.lennart = medlem('lennart', 'Lennart Ledamot');
  ID.sune = medlem('sune', 'Sune Suppleant');
  ID.vera = medlem('vera', 'Vera Vanlig');

  spara('uppdrag', { medlem_id: ID.annika, slag: 'ordforande', fran: dagar(-300) });
  spara('uppdrag', { medlem_id: ID.sigrid, slag: 'sekreterare', fran: dagar(-300) });
  spara('uppdrag', { medlem_id: ID.karin, slag: 'kassor', fran: dagar(-300) });
  spara('uppdrag', { medlem_id: ID.lennart, slag: 'ledamot', fran: dagar(-300) });
  spara('uppdrag', { medlem_id: ID.sune, slag: 'suppleant', fran: dagar(-300) });

  admin = skapaKlient();
  sekr = skapaKlient();
  ordf = skapaKlient();
  vera = skapaKlient();
  await admin.loggaIn('admin');
  await sekr.loggaIn('sigrid');
  await ordf.loggaIn('annika');
  await vera.loggaIn('vera');
});

after(() => {
  server?.close();
  db?.stang?.();
  rmSync(katalog, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Vem som får göra vad
// ---------------------------------------------------------------------------

test('sekreteraren och ordföranden för protokoll, en vanlig medlem gör det inte', async () => {
  const s = await sekr.ok('GET', '/api/moten');
  assert.equal(s.far_skriva, true);
  const o = await ordf.ok('GET', '/api/moten');
  assert.equal(o.far_skriva, true);
  const v = await vera.ok('GET', '/api/moten');
  assert.equal(v.far_skriva, false);
  assert.equal(v.far_se_utkast, false);

  const r = await vera.anrop('POST', '/api/moten', { datum: dagar(14) });
  assert.equal(r.status, 403, 'en vanlig medlem lägger inte upp styrelsemöten');
});

// ---------------------------------------------------------------------------
// Dagordningen
// ---------------------------------------------------------------------------

test('ett nytt styrelsemöte får den dagordning varje styrelsemöte börjar med', async () => {
  const m = await sekr.ok('POST', '/api/moten', {
    datum: dagar(14), start: '18:30', plats: 'Klubbstugan', ordforande_id: ID.annika,
  });
  ID.mote = m.id;
  assert.equal(m.slag, 'styrelse');
  assert.equal(m.sekreterare_id, ID.sigrid, 'den som lägger upp mötet skriver det');
  const rubriker = m.punkter.map((p) => p.rubrik);
  assert.ok(rubriker.includes('Val av justerare'), `fick ${JSON.stringify(rubriker)}`);
  assert.ok(rubriker.includes('Uppföljning av tidigare beslut'));
  assert.ok(m.punkter.every((p, i) => i === 0 || p.ordning > m.punkter[i - 1].ordning),
    'punkterna ska komma i ordning');
});

test('årsmötet får stadgarnas punkter och inte styrelsemötets', async () => {
  const m = await sekr.ok('POST', '/api/moten', { slag: 'arsmote', datum: dagar(40) });
  ID.arsmote = m.id;
  const rubriker = m.punkter.map((p) => p.rubrik);
  assert.ok(rubriker.includes('Fråga om ansvarsfrihet för styrelsen'));
  assert.ok(rubriker.includes('Fastställande av röstlängd'));
  assert.ok(!rubriker.includes('Val av justerare'), 'årsmötet väljer justerare tillika rösträknare');
  assert.equal(m.frist, 21, 'årsmötet har tre veckors frist');
});

test('en punkt går att lägga till, skriva anteckning på och ta bort', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/punkter`, {
    rubrik: 'Inköp av pistmaskinsdäck', slag: 'beslut', foredragande_id: ID.karin,
    underlag: 'Offert från Däckia, 42 000 kr',
  });
  const p = m.punkter.find((q) => q.id === m.ny_punkt);
  assert.equal(p.slag, 'beslut');
  assert.equal(p.foredragande, 'Karin Kassör');
  ID.punkt = p.id;

  const efter = await sekr.ok('PUT', `/api/moten/punkter/${p.id}`, {
    anteckning: 'Karin redogjorde för två offerter. Styrelsen diskuterade finansiering.',
  });
  assert.match(efter.punkter.find((q) => q.id === p.id).anteckning, /två offerter/);

  const extra = await sekr.ok('POST', `/api/moten/${ID.mote}/punkter`, { rubrik: 'Ska bort' });
  const kvar = await sekr.ok('DELETE', `/api/moten/punkter/${extra.ny_punkt}`);
  assert.ok(!kvar.punkter.some((q) => q.id === extra.ny_punkt));
});

// ---------------------------------------------------------------------------
// Röstlängden
// ---------------------------------------------------------------------------

test('hela styrelsen kommer in i röstlängden med ett tryck, suppleanten utan rösträtt', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/kalla-styrelsen`);
  assert.equal(m.lagda, 5, 'ordförande, sekreterare, kassör, ledamot, suppleant');
  const sune = m.narvaro.find((n) => n.medlem_id === ID.sune);
  assert.equal(sune.rostratt, false, 'en suppleant som inte tjänstgör röstar inte');
  assert.equal(sune.roll, 'suppleant');
  assert.equal(m.narvaro.find((n) => n.medlem_id === ID.annika).rostratt, true);

  // Ett andra tryck dubblerar ingen.
  const igen = await sekr.ok('POST', `/api/moten/${ID.mote}/kalla-styrelsen`);
  assert.equal(igen.lagda, 0);
  assert.equal(igen.narvaro.length, 5);
});

test('anmält förhinder är inte frånvaro', async () => {
  const m = await sekr.ok('PUT', `/api/moten/${ID.mote}/narvaro`, {
    medlem_id: ID.lennart, lage: 'anmalt_forhinder',
  });
  assert.equal(m.narvaro.find((n) => n.medlem_id === ID.lennart).lage, 'anmalt_forhinder');
  const txt = await sekr.ok('GET', `/api/moten/${ID.mote}/protokoll.txt`);
  assert.match(txt, /Anmält förhinder: Lennart Ledamot/);
  assert.ok(!/Närvarande \(5\)/.test(txt), 'den som anmält förhinder är inte närvarande');
});

// ---------------------------------------------------------------------------
// Kallelsen och fristen
// ---------------------------------------------------------------------------

test('en sen kallelse till ett årsmöte stoppas, men går att skicka ändå', async () => {
  const sent = await sekr.ok('POST', '/api/moten', { slag: 'arsmote', datum: dagar(5) });
  await sekr.ok('POST', `/api/moten/${sent.id}/kalla-styrelsen`);
  const nej = await sekr.anrop('POST', `/api/moten/${sent.id}/kallelse`);
  assert.equal(nej.status, 400);
  assert.match(nej.kropp.fel, /21 dagars frist/);
  assert.match(nej.kropp.fel, /5 dagar kvar/);

  const ja = await sekr.ok('POST', `/api/moten/${sent.id}/kallelse`, { anda: true });
  assert.equal(ja.sen, true);
  assert.ok(ja.kallelse_tid, 'tidpunkten sparas');
  assert.equal(ja.status, 'kallat');
});

test('kallelsen kräver någon att kalla', async () => {
  const tomt = await sekr.ok('POST', '/api/moten', { datum: dagar(30) });
  const r = await sekr.anrop('POST', `/api/moten/${tomt.id}/kallelse`);
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Kalla styrelsen/);
});

test('kallelsen bär dagordningen och de beslut som inte är avslutade', async () => {
  const { brevKallelse } = await import('../server/api/moten.mjs');
  const { motet } = await import('../server/api/moten.mjs');
  const text = brevKallelse(motet(ID.mote));
  assert.match(text, /Dagordning:/);
  assert.match(text, /Inköp av pistmaskinsdäck \(Karin Kassör\)/);
  assert.match(text, /Offert från Däckia/);
  assert.match(text, /Klubbstugan/);
});

// ---------------------------------------------------------------------------
// Besluten
// ---------------------------------------------------------------------------

test('ett beslut får paragraf, ansvarig och datum och hamnar i beslutslistan', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/beslut`, {
    punkt_id: ID.punkt,
    rubrik: 'Köp av pistmaskinsdäck',
    text: 'Styrelsen beslutar att köpa fyra däck från Däckia för 42 000 kr.',
    rostning: 'enhälligt',
    ansvarig_id: ID.karin,
    deadline: dagar(30),
    belopp_ore: 4200000,
  });
  const b = m.beslut.find((x) => x.id === m.nytt_beslut);
  ID.beslut = b.id;
  assert.equal(b.paragraf, '§ 1', 'paragrafen numreras av sig själv');
  assert.equal(b.ansvarig, 'Karin Kassör');
  assert.equal(b.status, 'oppet');
  // Intl ger tunt mellanslag i tusentalen – jämför på siffrorna.
  assert.match(b.belopp.replace(/\s/g, ' '), /^42 000 kr$/);

  const lista = await ordf.ok('GET', '/api/moten/beslut');
  assert.ok(lista.beslut.some((x) => x.id === b.id), 'beslutet ska synas i listan');
  assert.equal(lista.beslut.find((x) => x.id === b.id).motestitel.startsWith('Styrelsemöte'), true);
});

test('ett bordlagt förslag bevakas inte som en uppgift', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/beslut`, {
    rubrik: 'Ny hemsida', utfall: 'bordlagt',
  });
  const b = m.beslut.find((x) => x.id === m.nytt_beslut);
  assert.equal(b.status, 'avskrivet', 'bordlagt är inte en uppgift någon ska göra');
  const lista = await ordf.ok('GET', '/api/moten/beslut');
  assert.ok(!lista.beslut.some((x) => x.id === b.id));
});

test('ett försenat beslut märks ut utan att någon skriver om raden', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/beslut`, {
    rubrik: 'Byt lås i garaget', ansvarig_id: ID.lennart, deadline: dagar(-3),
  });
  const b = m.beslut.find((x) => x.id === m.nytt_beslut);
  assert.equal(b.forsenat, true);
  assert.equal(b.status, 'oppet', 'statusen ändras inte av sig själv – det gör bara vyn');
});

test('den ansvarige får följa upp sitt eget beslut utan sekreteraren', async () => {
  const karin = skapaKlient();
  await karin.loggaIn('karin');
  const r = await karin.ok('PUT', `/api/moten/beslut/${ID.beslut}`, {
    status: 'klart', uppfoljning: 'Däcken är monterade och fakturan bokförd.',
  });
  assert.equal(r.status, 'klart');
  assert.ok(r.klart_tid, 'tidpunkten sätts');

  // Och då lämnar det beslutslistan.
  const lista = await ordf.ok('GET', '/api/moten/beslut');
  assert.ok(!lista.beslut.some((x) => x.id === ID.beslut));
});

test('en vanlig medlem får inte följa upp någon annans beslut', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/beslut`, {
    rubrik: 'Måla staketet', ansvarig_id: ID.lennart,
  });
  const r = await vera.anrop('PUT', `/api/moten/beslut/${m.nytt_beslut}`, { status: 'klart' });
  assert.equal(r.status, 403);
});

test('en vanlig medlem ser sina egna beslut, inte styrelsens', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/beslut`, {
    rubrik: 'Ordna fikaschema', ansvarig_id: ID.vera, deadline: dagar(10),
  });
  const v = await vera.ok('GET', '/api/moten/beslut');
  assert.equal(v.bara_egna, true);
  assert.ok(v.beslut.some((x) => x.id === m.nytt_beslut));
  assert.ok(v.beslut.every((x) => x.ansvarig_id === ID.vera), 'bara hennes egna');
});

// ---------------------------------------------------------------------------
// Justeringen
// ---------------------------------------------------------------------------

test('ett protokoll justeras inte innan mötet är hållet', async () => {
  const r = await sekr.anrop('POST', `/api/moten/${ID.mote}/justera`);
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /genomfört/);
});

test('justeraren får inte vara den som förde protokollet', async () => {
  await sekr.ok('PUT', `/api/moten/${ID.mote}`, { status: 'genomfort', justerare_id: ID.sigrid });
  const r = await sekr.anrop('POST', `/api/moten/${ID.mote}/justera`);
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Justeraren får inte vara/);
});

test('en beslutspunkt utan beslut stoppar justeringen', async () => {
  await sekr.ok('PUT', `/api/moten/${ID.mote}`, { justerare_id: ID.lennart });
  const p = await sekr.ok('POST', `/api/moten/${ID.mote}/punkter`, {
    rubrik: 'Avgiften för nästa år', slag: 'beslut',
  });
  const r = await sekr.anrop('POST', `/api/moten/${ID.mote}/justera`);
  assert.equal(r.status, 400);
  assert.match(r.kropp.fel, /Avgiften för nästa år/);
  await sekr.ok('DELETE', `/api/moten/punkter/${p.ny_punkt}`);
});

test('ett justerat protokoll går inte att skriva om', async () => {
  const m = await sekr.ok('POST', `/api/moten/${ID.mote}/justera`);
  assert.equal(m.status, 'justerat');
  assert.ok(m.justerat_tid);
  assert.equal(m.justerat_av_id, ID.sigrid);

  for (const [metod, stig, kropp] of [
    ['PUT', `/api/moten/${ID.mote}`, { plats: 'Någon annanstans' }],
    ['POST', `/api/moten/${ID.mote}/punkter`, { rubrik: 'Efterhandspunkt' }],
    ['PUT', `/api/moten/punkter/${ID.punkt}`, { anteckning: 'Det sades något annat' }],
    ['POST', `/api/moten/${ID.mote}/beslut`, { rubrik: 'Ett beslut till' }],
    ['PUT', `/api/moten/${ID.mote}/narvaro`, { medlem_id: ID.vera }],
  ]) {
    const r = await sekr.anrop(metod, stig, kropp);
    assert.equal(r.status, 409, `${metod} ${stig} skulle vägras men gav ${r.status}`);
  }
});

test('besluten går att följa upp även när protokollet är justerat', async () => {
  const oppna = (await ordf.ok('GET', '/api/moten/beslut')).beslut
    .filter((b) => b.mote_id === ID.mote);
  assert.ok(oppna.length, 'det ska finnas något kvar att följa upp');
  const b = oppna[0];
  const r = await sekr.ok('PUT', `/api/moten/beslut/${b.id}`, {
    status: 'pagar', uppfoljning: 'Beställt, väntar på leverans.',
  });
  assert.equal(r.status, 'pagar');

  // Men lydelsen är låst.
  const nej = await sekr.anrop('PUT', `/api/moten/beslut/${b.id}`, { rubrik: 'Något annat' });
  assert.equal(nej.status, 409);
  assert.match(nej.kropp.fel, /lydelse/);
});

test('ett hållet möte tas inte bort', async () => {
  const r = await sekr.anrop('DELETE', `/api/moten/${ID.mote}`);
  assert.equal(r.status, 409);
  // Men ett planerat går.
  const nytt = await sekr.ok('POST', '/api/moten', { datum: dagar(60) });
  await sekr.ok('DELETE', `/api/moten/${nytt.id}`);
});

// ---------------------------------------------------------------------------
// Insynen
// ---------------------------------------------------------------------------

test('en vanlig medlem ser justerade protokoll men inte utkast', async () => {
  const v = await vera.ok('GET', '/api/moten');
  assert.ok(v.moten.every((m) => m.status === 'justerat'), 'bara justerade');
  assert.ok(v.moten.some((m) => m.id === ID.mote));

  const utkast = await vera.anrop('GET', `/api/moten/${ID.arsmote}`);
  assert.equal(utkast.status, 403);
  const klart = await vera.ok('GET', `/api/moten/${ID.mote}`);
  assert.equal(klart.status, 'justerat');
});

test('protokollet som text bär det ett protokoll ska bära', async () => {
  const txt = await sekr.ok('GET', `/api/moten/${ID.mote}/protokoll.txt`);
  assert.match(txt, /PROTOKOLL — Styrelsemöte/);
  assert.match(txt, /Sekreterare: Sigrid Sekreterare/);
  assert.match(txt, /Justerare: Lennart Ledamot/);
  assert.match(txt, /BESLUT: Köp av pistmaskinsdäck/);
  assert.match(txt, /\(enhälligt\)/);
  assert.match(txt, /Ansvarig: Karin Kassör/);
  assert.match(txt, /Justerat 20/);
  assert.ok(!/UTKAST/.test(txt), 'ett justerat protokoll är inget utkast');
});

test('ett ojusterat protokoll säger att det är ett utkast', async () => {
  const txt = await sekr.ok('GET', `/api/moten/${ID.arsmote}/protokoll.txt`);
  assert.match(txt, /UTKAST/);
});

// ---------------------------------------------------------------------------
// Lydelsen mot uppföljningen
// ---------------------------------------------------------------------------

test('den ansvarige följer upp sitt beslut men skriver inte om vad som beslutades', async () => {
  const mote = await sekr.ok('POST', '/api/moten', { datum: dagar(12) });
  const m = await sekr.ok('POST', `/api/moten/${mote.id}/beslut`, {
    rubrik: 'Köp av pump',
    text: 'Styrelsen beslutar att köpa en pump för 20 000 kr.',
    ansvarig_id: ID.vera, belopp_ore: 2000000, deadline: dagar(20),
  });
  const id = m.nytt_beslut;

  // Uppföljningen är hennes.
  const upp = await vera.ok('PUT', `/api/moten/beslut/${id}`, {
    status: 'pagar', uppfoljning: 'Offert begärd från två leverantörer.',
  });
  assert.equal(upp.status, 'pagar');

  // Lydelsen är det inte – inte heller på ett ojusterat protokoll.
  for (const falt of [
    { rubrik: 'Köp av snöskoter' },
    { text: 'Styrelsen beslutar att köpa en skoter.' },
    { belopp_ore: 20000000 },
    { utfall: 'avslag' },
    { paragraf: '§ 99' },
  ]) {
    const r = await vera.anrop('PUT', `/api/moten/beslut/${id}`, falt);
    assert.equal(r.status, 403, `${Object.keys(falt)[0]} skulle vägras men gav ${r.status}`);
    assert.match(r.kropp.fel, /lydelse/);
  }
  const kvar = await sekr.ok('GET', `/api/moten/${mote.id}`);
  const b = kvar.beslut.find((x) => x.id === id);
  assert.equal(b.rubrik, 'Köp av pump', 'lydelsen står kvar');
  assert.equal(b.belopp_ore, 2000000);

  // Och hon flyttar inte sitt eget slutdatum.
  await vera.ok('PUT', `/api/moten/beslut/${id}`, { deadline: dagar(300) });
  const efter = (await sekr.ok('GET', `/api/moten/${mote.id}`)).beslut.find((x) => x.id === id);
  assert.equal(efter.deadline, dagar(20), 'slutdatumet sätts av den som för protokollet');
});

test('ett avslag mitt i mötet slutar vara en uppgift, och säger det', async () => {
  const mote = await sekr.ok('POST', '/api/moten', { datum: dagar(12) });
  const m = await sekr.ok('POST', `/api/moten/${mote.id}/beslut`, {
    rubrik: 'Ny hemsida', ansvarig_id: ID.lennart, deadline: dagar(30),
  });
  const id = m.nytt_beslut;
  assert.ok((await ordf.ok('GET', '/api/moten/beslut')).beslut.some((b) => b.id === id));

  const av = await sekr.ok('PUT', `/api/moten/beslut/${id}`, { utfall: 'avslag' });
  assert.equal(av.status, 'avskrivet', 'ett avslaget förslag är ingen uppgift');
  assert.match(av.varning, /avskrivet/);
  assert.ok(!(await ordf.ok('GET', '/api/moten/beslut')).beslut.some((b) => b.id === id));

  // Och rättas avslaget till bifall ska det bevakas igen.
  const ater = await sekr.ok('PUT', `/api/moten/beslut/${id}`, { utfall: 'bifall' });
  assert.equal(ater.status, 'oppet');
  assert.match(ater.varning, /öppnat igen/);
  assert.ok((await ordf.ok('GET', '/api/moten/beslut')).beslut.some((b) => b.id === id));

  // Säger sekreteraren själv vad statusen ska vara går det före regeln.
  const eget = await sekr.ok('PUT', `/api/moten/beslut/${id}`, { utfall: 'avslag', status: 'pagar' });
  assert.equal(eget.status, 'pagar');
  assert.equal(eget.varning, undefined);
});

test('paragrafnumren krockar inte när ett beslut tagits bort', async () => {
  const mote = await sekr.ok('POST', '/api/moten', { datum: dagar(12) });
  const a = await sekr.ok('POST', `/api/moten/${mote.id}/beslut`, { rubrik: 'Ett' });
  const b = await sekr.ok('POST', `/api/moten/${mote.id}/beslut`, { rubrik: 'Två' });
  await sekr.ok('POST', `/api/moten/${mote.id}/beslut`, { rubrik: 'Tre' });
  await sekr.ok('DELETE', `/api/moten/beslut/${b.nytt_beslut}`);
  const efter = await sekr.ok('POST', `/api/moten/${mote.id}/beslut`, { rubrik: 'Fyra' });
  const paragrafer = efter.beslut.map((x) => x.paragraf);
  assert.deepEqual(paragrafer, ['§ 1', '§ 3', '§ 4']);
  assert.equal(new Set(paragrafer).size, paragrafer.length, 'två beslut får inte dela paragraf');
  assert.ok(a.nytt_beslut);
});
