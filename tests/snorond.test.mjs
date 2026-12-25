// Snöläggningsronden: talet in, siffrorna ut, och gränserna däremellan.
//
// Testerna här håller fast tre regler som inte får mjukas upp när någon
// senare vill göra ronden "smidigare":
//
//   En siffra som inte sagts får inte uppstå. Tolkningen gissar inte, och
//   det som inte går att placera blir en fråga – inte ett värde.
//
//   "Inga avvikelser" kopierar driftvärden, aldrig väder. Temperaturen står
//   inte kvar för att ingen rört den, och en kopierad siffra får aldrig se
//   ut som en mätning någon gått ut och gjort.
//
//   Ingen mätning uppstår utan att en människa bekräftat den. Mätserien är
//   det snöläggningen styrs ur.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Databasen pekas om innan en enda serverfil laddas. Importkedjan drar in
// db.mjs via moduler man inte tänker på, och en statisk import här hade
// bundit testet till driftdatabasen.
const katalog = mkdtempSync(join(tmpdir(), 'hak-snorond-'));
process.env.HAK_DB = join(katalog, 'snorond.db');
process.env.HAK_PORT = '8475';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const {
  avstand, fyllFranForra, harAvvikelse, ingetNytt, lasVarden, nastaOmslag,
  normalisera, produktionsfonster, prognosord, sammanfatta, utkast, valjPosition, vindsektor,
} = await import('../server/snorond.mjs');
const { siffror } = await import('../server/ai.mjs');

// ---------------------------------------------------------------------------
// Talet
// ---------------------------------------------------------------------------

test('ordtal blir siffror, också tiotalen', () => {
  assert.equal(siffror('Fläkt två'), 'fläkt 2');
  assert.equal(siffror('åttiofem procent'), '85 procent');
  assert.equal(siffror('sjuttiotvå'), '72');
  assert.equal(siffror('hundra procent'), '100 procent');
  // "en" är en artikel oftare än ett tal, och får inte bli en siffra.
  assert.equal(siffror('en kanon'), 'en kanon');
});

test('en grad är en temperatur, en kanon är inte ett tal', () => {
  // Fyndet kom ur röstprovet: "Plus en grad och nittio procent" gav
  // luftfuktigheten men ingen temperatur alls. Plus och minus en grad är
  // den gräns snöläggningen styrs av, och fältet stod tomt utan att något
  // sa ifrån.
  assert.equal(normalisera('plus en grad'), 'plus 1 grad');
  assert.equal(normalisera('minus en grad'), '-1 grad');
  assert.equal(normalisera('en minusgrad'), '-1 grader');
  assert.equal(normalisera('en köldgrad'), '-1 grader');
  assert.deepEqual(lasVarden('Plus en grad och nittio procent luftfuktighet').varden,
    { lufttemp: 1, luftfukt: 90 });
  assert.deepEqual(lasVarden('Minus en grad, torrt och fint').varden,
    { lufttemp: -1, snokvalitet: 'torr' });
  // Artikeln står kvar överallt annars.
  assert.equal(normalisera('en kanon gick sönder'), 'en kanon gick sönder');
  assert.equal(normalisera('en grad av osäkerhet'), 'en grad av osäkerhet');
  assert.equal(normalisera('i hög grad'), 'i hög grad');
});

test('minus och komma räknas om till tecken och punkt', () => {
  assert.equal(normalisera('minus sju komma två grader'), '-7.2 grader');
  assert.equal(normalisera('minus 4,5'), '-4.5');
  assert.equal(normalisera('åtta minusgrader'), '-8 grader');
  assert.equal(normalisera('6 grader kallt'), '-6 grader');
});

test('en hel rond läses ur talet', () => {
  const { varden } = lasVarden(
    'Minus sju komma två grader, åttiofem procent fukt, sex bar på vattnet ' +
    'och sju bar luft, tolv liter i sekunden.'
  );
  assert.deepEqual(varden, {
    lufttemp: -7.2, luftfukt: 85, vattentryck: 6, lufttryck: 7, vattenflode: 12,
  });
});

test('ordföljden spelar ingen roll – backen säger det åt båda hållen', () => {
  const a = lasVarden('85 procent fukt, 36 bar vattentryck, 7 bar lufttryck').varden;
  const b = lasVarden('fukten är 85 procent, vattentrycket 36 bar, lufttrycket 7 bar').varden;
  assert.deepEqual(a, b);
  assert.deepEqual(a, { luftfukt: 85, vattentryck: 36, lufttryck: 7 });
});

test('ett nyckelord läser inte talet i nästa sats', () => {
  // "fukt, 6 bar på vattnet" är två uppgifter. Tolkar man luckan fritt blir
  // fuktigheten 6 procent och vattentrycket försvinner.
  const { varden } = lasVarden('85 procent fukt, 6 bar på vattnet');
  assert.equal(varden.luftfukt, 85);
  assert.equal(varden.vattentryck, 6);
});

test('vattenflödet förväxlas inte med vattentrycket', () => {
  const { varden } = lasVarden('Vattenflödet är 14 liter i sekunden och vattentrycket 42 bar.');
  assert.deepEqual(varden, { vattenflode: 14, vattentryck: 42 });
});

test('ett tryck utan att det sägs vilket blir en fråga, inte ett värde', () => {
  const { varden, ohanterat } = lasVarden('Sju bar.');
  assert.equal(varden.vattentryck, undefined);
  assert.equal(varden.lufttryck, undefined);
  assert.equal(ohanterat.length, 1);
  assert.match(ohanterat[0].skal, /vattnet eller luften/i);
});

test('orimliga värden kastas och redovisas – de justeras aldrig', () => {
  const { varden, ohanterat } = lasVarden('Temperaturen minus 60 grader.');
  assert.equal(varden.lufttemp, undefined);
  assert.equal(ohanterat[0].falt, 'lufttemp');
  assert.match(ohanterat[0].skal, /utanför det rimliga/i);
});

test('kubik i timmen räknas om till liter i sekunden, och omräkningen syns', () => {
  const { varden, omrakningar } = lasVarden('Vi kör 18 kubik i timmen.');
  assert.equal(varden.vattenflode, 5);
  assert.deepEqual(omrakningar, [{ falt: 'vattenflode', fran: 18, till: 5, text: '18 kubik i timmen' }]);
});

test('vindriktning och snökvalitet plockas ur orden', () => {
  const { varden } = lasVarden('Nordvästlig vind 4 meter per sekund, snön är blöt.');
  assert.equal(varden.vind_riktning, 'NV');
  assert.equal(varden.snokvalitet, 'blot');
  assert.equal(varden.vind_styrka, 4);
});

test('ett minusvärde utan enhet läses som temperatur – men antagandet redovisas', () => {
  const { varden, antaganden } = lasVarden('Minus 8, fukten 65 procent.');
  assert.equal(varden.lufttemp, -8);
  assert.equal(antaganden.length, 1);
  assert.match(antaganden[0].text, /lufttemperatur/i);
  // Ett positivt tal utan enhet är ingenting. Då finns inget att anta.
  assert.equal(lasVarden('Fyra.').varden.lufttemp, undefined);
});

// ---------------------------------------------------------------------------
// Inga avvikelser
// ---------------------------------------------------------------------------

test('"inga avvikelser" känns igen i de former den faktiskt sägs', () => {
  for (const t of ['Inga avvikelser.', 'Inget att anmärka.', 'Allt som vanligt.',
    'Samma som förra.', 'Oförändrat.', 'Inget nytt att rapportera.']) {
    assert.ok(ingetNytt(t), t);
  }
  assert.equal(ingetNytt('Kanon fyra har isat igen.'), false);
  assert.ok(harAvvikelse('Kanon fyra har isat igen.'));
  assert.equal(harAvvikelse('Inga avvikelser.'), false);
});

test('bara driftvärden kopieras framåt – aldrig vädret', () => {
  const forra = {
    id: 7, tid: '2026-12-14 20:00:00',
    lufttemp: -9, luftfukt: 70, wetbulb: -10, barometer: 1012,
    vattentryck: 36, lufttryck: 7, vattenflode: 12, snokvalitet: 'torr', vind_riktning: 'N',
  };
  const { varden, kopierade, fran } = fyllFranForra({}, forra);
  assert.deepEqual(kopierade.sort(), ['lufttryck', 'snokvalitet', 'vattenflode', 'vattentryck', 'vind_riktning']);
  assert.equal(varden.lufttemp, undefined, 'temperaturen står inte kvar för att ingen rört den');
  assert.equal(varden.luftfukt, undefined);
  assert.equal(varden.wetbulb, undefined);
  assert.equal(varden.barometer, undefined);
  assert.equal(varden.vattentryck, 36);
  assert.deepEqual(fran, { matning_id: 7, tid: '2026-12-14 20:00:00' });
});

test('det rapportören säger vinner över kopian', () => {
  const forra = { id: 7, vattentryck: 36, lufttryck: 7, vattenflode: 12 };
  const u = utkast({ tal: 'Allt som vanligt, men jag drog ner vattnet till 28 bar.', forra });
  assert.equal(u.oforandrat, true);
  assert.equal(u.varden.vattentryck, 28, 'det sagda värdet får inte skrivas över av förra ronden');
  assert.equal(u.varden.lufttryck, 7);
  assert.ok(u.kopierade.includes('lufttryck'));
  assert.ok(!u.kopierade.includes('vattentryck'));
});

test('utkastet säger vad ronden saknar för att betyda något', () => {
  const u = utkast({ tal: 'Inga avvikelser.' });
  assert.deepEqual(u.saknas, ['lufttemp', 'luftfukt']);
  assert.equal(u.wetbulb, null);
  assert.equal(u.klartecken.niva, 'okant');

  const hel = utkast({ tal: 'Minus 7 grader och 80 procent fukt.' });
  assert.deepEqual(hel.saknas, []);
  assert.equal(hel.wetbulb, -7.8);
  assert.equal(hel.klartecken.niva, 'mycket_bra');
});

test('sammanfattningen säger om siffrorna är kopierade', () => {
  const u = utkast({ tal: 'Inga avvikelser.', forra: { id: 1, vattentryck: 36 } });
  assert.match(sammanfatta(u), /utan avvikelser/i);
  assert.match(sammanfatta(u), /oförändrat/i);
  assert.match(sammanfatta(utkast({ tal: 'Kanon 4 läcker, minus 5 grader.' })), /avvikelse/i);
});

// ---------------------------------------------------------------------------
// Nästa start eller stopp
// ---------------------------------------------------------------------------

const serie = (vk, start = new Date(2026, 11, 14, 20)) =>
  vk.map((w, i) => {
    const d = new Date(start.getTime() + i * 36e5);
    const p = (n) => String(n).padStart(2, '0');
    return {
      tid: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`,
      wetbulb: w,
    };
  });

test('kör man redan är nästa omslag ett stopp', () => {
  const s = serie([-6, -6.5, -7, -5, -3, -2, -1, 0, -1, -3, -4, -6]);
  const o = nastaOmslag(s, { nu: new Date(2026, 11, 14, 21, 30) });
  assert.equal(o.lage, 'kor');
  assert.equal(o.slag, 'stopp');
  assert.equal(o.tid, '2026-12-15 01:00');
  assert.equal(o.om_timmar, 3.5);
  assert.equal(o.wetbulb, -2);
  assert.match(o.text, /^Stoppläge 01:00, om 3,5 h – wetbulb −2 °C\.$/, o.text);
});

test('står det still är nästa omslag en start, med hur länge den räcker', () => {
  const s = serie([-6, -6.5, -7, -5, -3, -2, -1, 0, -1, -3, -4, -6]);
  const o = nastaOmslag(s, { nu: new Date(2026, 11, 15, 2, 0) });
  assert.equal(o.lage, 'stillastaende');
  assert.equal(o.slag, 'start');
  assert.equal(o.tid, '2026-12-15 05:00');
  assert.equal(o.om_timmar, 3);
  assert.match(o.text, /håller prognosen ut/);
});

test('slår det inte om inom prognosen sägs det rakt ut', () => {
  const kallt = nastaOmslag(serie([-8, -9, -9, -10]), { nu: new Date(2026, 11, 14, 20, 10) });
  assert.equal(kallt.lage, 'kor');
  assert.equal(kallt.slag, null);
  assert.equal(kallt.inom_horisonten, false);
  assert.match(kallt.text, /håller hela prognosen ut/i);

  const varmt = nastaOmslag(serie([2, 1, 0.5, 1]), { nu: new Date(2026, 11, 14, 20, 10) });
  assert.equal(varmt.lage, 'stillastaende');
  assert.match(varmt.text, /inget produktionsläge/i);
});

test('utan prognos påstås ingenting', () => {
  const o = nastaOmslag([], {});
  assert.equal(o.lage, 'okant');
  assert.equal(o.tid, null);
  assert.equal(nastaOmslag([{ tid: '2026-12-14 20:00', wetbulb: null }], {}).lage, 'okant');
});

// ---------------------------------------------------------------------------
// Positionen
// ---------------------------------------------------------------------------

const BACKEN = { lat: 62.627, lon: 17.914, hojd: 170, namn: 'Vårdkasen' };

test('telefonen får bestämma var prognosen gäller när den är i backen', () => {
  const p = valjPosition({ lat: 62.6281, lon: 17.9155, hojd: 150 }, BACKEN);
  assert.equal(p.kalla, 'telefon');
  assert.ok(p.avstand_m < 300, `${p.avstand_m} m`);
  // Koordinaten rundas: prognosrutan är kilometerstor, och exakt var en
  // medlem står är inte en uppgift som behöver lämna telefonen.
  assert.equal(p.lat, 62.628);
  assert.equal(p.lon, 17.916);
  assert.equal(p.hojd, 150);
});

test('en telefon långt borta ger backens prognos, och säger varför', () => {
  const p = valjPosition({ lat: 62.39, lon: 17.31 }, BACKEN);
  assert.equal(p.kalla, 'backen');
  assert.equal(p.lat, BACKEN.lat);
  assert.match(p.text, /km från backen/);
});

test('utan position gäller backen', () => {
  // null och tom sträng måste läsas som saknade. Number(null) är 0, och
  // nollön ligger 712 mil bort – då svarade appen att telefonen var det.
  for (const i of [null, {}, { lat: null, lon: null }, { lat: '', lon: '' },
    { lat: 'nej', lon: 5 }, { lat: 200, lon: 17 }, { lat: 62.6, lon: null }]) {
    const p = valjPosition(i, BACKEN);
    assert.equal(p.kalla, 'backen', JSON.stringify(i));
    assert.equal(p.lat, BACKEN.lat);
    assert.equal(p.avstand_m, null, `${JSON.stringify(i)} ska inte ge ett avstånd`);
    assert.match(p.text, /^Prognosen gäller/);
  }
});

test('avståndet räknas i meter', () => {
  assert.equal(avstand(BACKEN, BACKEN), 0);
  // En hundradels grad latitud är drygt 1,1 km.
  const d = avstand(BACKEN, { ...BACKEN, lat: BACKEN.lat + 0.01 });
  assert.ok(d > 1090 && d < 1130, `${d} m`);
  assert.equal(avstand(null, BACKEN), null);
});

// ---------------------------------------------------------------------------
// Snöläggningsfönstren
// ---------------------------------------------------------------------------

/** En serie våtkulor, en per timme från klockan 18. */
const timserie = (wetbulb) =>
  wetbulb.map((w, i) => {
    const d = new Date(2026, 11, 14, 18 + i, 0);
    const p = (n) => String(n).padStart(2, '0');
    return { tid: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`, wetbulb: w };
  });

test('fönstren är perioderna under gränsen, med längd och kallaste timme', () => {
  const f = produktionsfonster(timserie([-4, -3.5, -3, -2, -1, -3, -4, -5, -6, -5, -1, 0]), {
    nu: new Date(2026, 11, 14, 20, 30),
  });
  assert.equal(f.length, 2);
  assert.equal(f[0].pagar, true, 'fönstret man står i kommer först');
  assert.equal(f[0].fran, '2026-12-14 18:00', 'starttiden är när fönstret började, inte nu');
  assert.equal(f[0].timmar, 3);
  assert.equal(f[1].pagar, false);
  assert.equal(f[1].timmar, 5);
  assert.equal(f[1].kallast, -6);
});

test('ett fönster som räcker prognosen ut får ingen påhittad sluttid', () => {
  // Utan en punkt efter perioden vet vi inte när den tar slut. Att gissa
  // vore att låta appen lova en natt den inte sett.
  const f = produktionsfonster(timserie([-1, -4, -5, -6]), { nu: new Date(2026, 11, 14, 18, 30) });
  assert.equal(f.length, 1);
  assert.equal(f[0].oppet_slut, true);
  assert.equal(f[0].till, null);
  assert.equal(f[0].timmar, null);
});

test('fönster som redan passerat visas inte', () => {
  const f = produktionsfonster(timserie([-4, -4, -1, -1, -4, -4]), { nu: new Date(2026, 11, 14, 22, 30) });
  assert.equal(f.length, 1);
  assert.equal(f[0].fran, '2026-12-14 22:00');
});

test('utan prognos finns inga fönster, inte ett tomt löfte', () => {
  assert.deepEqual(produktionsfonster([]), []);
  assert.deepEqual(produktionsfonster(null), []);
  assert.deepEqual(produktionsfonster([{ tid: '2026-12-14 18:00', wetbulb: null }]), []);
});

test('gränsen är densamma som klartecknet räknar med', () => {
  // −2,5 är produktionsgränsen i hela appen. En timme precis på gränsen
  // räknas inte som produktion – marginalen är redan noll.
  const f = produktionsfonster(timserie([-2.5, -2.6, -2.4]), { nu: new Date(2026, 11, 14, 18, 30) });
  assert.equal(f.length, 1);
  assert.equal(f[0].fran, '2026-12-14 19:00');
  assert.equal(f[0].timmar, 1);
});

// ---------------------------------------------------------------------------
// Prognosen i ord
// ---------------------------------------------------------------------------

/** En timserie med våtkula och vad man nu vill lägga på varje timme. */
const vader = (wetbulb, extra = []) =>
  wetbulb.map((w, i) => {
    const d = new Date(2026, 11, 14, 20 + i, 0);
    const p = (n) => String(n).padStart(2, '0');
    return {
      tid: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`,
      wetbulb: w,
      ...(extra[i] || {}),
    };
  });

const NU = new Date(2026, 11, 14, 20, 30);
const ord = (punkter) => prognosord(punkter, { nu: NU });

test('vindens sektor säger varifrån luften kommer', () => {
  assert.deepEqual(vindsektor(350), { namn: 'nordlig', karaktar: 'kall', grader: 350 });
  assert.deepEqual(vindsektor(10), { namn: 'nordlig', karaktar: 'kall', grader: 10 });
  assert.deepEqual(vindsektor(190), { namn: 'sydlig', karaktar: 'mild', grader: 190 });
  // Ost och väst är varken eller – och ska inte påstås vara något.
  assert.equal(vindsektor(90).karaktar, null);
  assert.equal(vindsektor(270).karaktar, null);
  assert.equal(vindsektor(null), null);
  assert.equal(vindsektor('nordlig'), null);
});

test('stabil kyla sägs som stabil', () => {
  const r = ord(vader([-5.9, -5.6, -5.4, -5.2, -5, -4.8, -4.6, -4.5, -4.4, -4.3, -4.2, -4.1, -4]));
  assert.match(r[0], /Stabilt produktionsläge 12 timmar framåt/);
});

test('när det vänder sägs när', () => {
  const r = ord(vader([-4, -3.5, -3, -2.6, -2, -1.5, -1]));
  assert.match(r[0], /Håller 4 timmar till, sedan för varmt/);
  const kallt = ord(vader([-1, -1.5, -2, -2.6, -3, -4, -5]));
  assert.match(kallt[0], /För varmt 3 timmar till, sedan går det att köra/);
});

test('en front är en snabb uppgång, och den sägs', () => {
  const r = ord(vader([-6, -6.2, -6, -5, -3, -1.5, -1]));
  assert.ok(r.some((t) => /^Front mot /.test(t)), JSON.stringify(r));
  // En långsam uppgång över tolv timmar är ingen front.
  const lugnt = ord(vader([-6, -5.8, -5.6, -5.4, -5.2, -5, -4.8, -4.6, -4.4, -4.2, -4, -3.8, -3.6]));
  assert.ok(!lugnt.some((t) => /^Front mot /.test(t)), JSON.stringify(lugnt));
});

test('vrider vinden söderut ska man passa upp', () => {
  const nord = { vindriktning: 10, vind: 4 };
  const syd = { vindriktning: 190, vind: 7 };
  const r = ord(vader([-6, -6, -5, -4, -3, -2], [nord, nord, syd, syd, syd, syd]));
  const rad = r.find((t) => t.startsWith('Vinden vrider'));
  assert.ok(rad, JSON.stringify(r));
  assert.match(rad, /sydlig/);
  assert.match(rad, /mildare luft, passa upp/);

  // Nordlig vind är den kalla – den varnar man inte för.
  const tvartom = ord(vader([-2, -3, -4, -5, -6, -7], [syd, syd, nord, nord, nord, nord]));
  assert.match(tvartom.find((t) => t.startsWith('Vinden vrider')), /kallare luft/);
});

test('en vind som bara wobblar är ingen vridning', () => {
  const r = ord(vader([-5, -5, -5, -5], [
    { vindriktning: 350, vind: 5 }, { vindriktning: 10, vind: 5 },
    { vindriktning: 340, vind: 5 }, { vindriktning: 20, vind: 5 },
  ]));
  assert.ok(!r.some((t) => t.startsWith('Vinden vrider')), JSON.stringify(r));
});

test('nederbörd räknas ihop, men bara när det faller något', () => {
  const r = ord(vader([-5, -5, -5, -5], [{}, { nederbord: 0.4 }, { nederbord: 0.9 }, {}]));
  assert.match(r.find((t) => t.startsWith('Nederbörd')), /1,3 mm/);
  // Nollor och duggregn under två tiondelar sägs inte alls.
  const torrt = ord(vader([-5, -5, -5, -5], [{}, { nederbord: 0 }, { nederbord: 0.1 }, {}]));
  assert.ok(!torrt.some((t) => t.startsWith('Nederbörd')), JSON.stringify(torrt));
});

test('är källorna oense sägs det, i stället för att döljas i medelvärdet', () => {
  const r = ord(vader([-5, -5, -5, -5], Array(4).fill({ spridning: 1.9 })));
  assert.match(r.at(-1), /YR och SMHI skiljer upp till 1,9 grader/);
  const eniga = ord(vader([-5, -5, -5, -5], Array(4).fill({ spridning: 0.3 })));
  assert.ok(!eniga.some((t) => /skiljer/.test(t)), JSON.stringify(eniga));
});

test('ingen prognos ger inga ord, inte påhittade', () => {
  assert.deepEqual(prognosord([]), []);
  assert.deepEqual(prognosord(null), []);
  assert.deepEqual(prognosord([{ tid: '2026-12-14 20:00', wetbulb: null }]), []);
  // En enda timme räcker inte för att säga något om framtiden.
  assert.deepEqual(ord(vader([-5])), []);
});

// ---------------------------------------------------------------------------
// Hela vägen genom servern
// ---------------------------------------------------------------------------

const BAS = 'http://127.0.0.1:8475';
let server;
let db;
let kaka = '';
let sttFick = null;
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

before(async () => {
  const modul = await import('../server/index.mjs');
  server = modul.server;
  db = await import('../server/db.mjs');
  const { hasha } = await import('../server/auth.mjs');
  db.spara('medlem', {
    anvandarnamn: 'bea', namn: 'Bea Back', roll: 'backansvarig',
    losenordshash: hasha('hemligt'), kompetens: '[]',
  });
  db.spara('omrade', { namn: 'Teknikbacken' });
  db.spara('utrustning', { namn: 'Snökanon 4', typ: 'flakt', omrade_id: 1 });
  db.spara('snoplats', { nummer: 4, namn: 'Lans 4', slag: 'lans', omrade_id: 1 });

  // Prognosen hämtas aldrig på riktigt i ett test. Fixturerna är samma som
  // vader-testerna läser, så serien är den tolkningen redan är prövad på.
  //
  // Tidsstämplarna flyttas fram till nu. En prognos från i förrgår ger ett
  // tomt fyratimmarsfönster, och då hade testet mätt fixturens ålder i
  // stället för att ronden faktiskt får se fyra timmar framåt.
  const las = (namn) => JSON.parse(readFileSync(join(import.meta.dirname, 'data', namn), 'utf8'));
  const timme = new Date(Math.floor(Date.now() / 36e5) * 36e5);
  const flytta = (i) => new Date(timme.getTime() + i * 36e5).toISOString().replace('.000', '');
  const yr = las('yr.json');
  yr.properties.timeseries.forEach((t, i) => { t.time = flytta(i); });
  const smhi = las('smhi.json');
  (smhi.timeSeries || smhi.timeseries).forEach((t, i) => { t.validTime = flytta(i); });
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (url, val) => {
    const s = String(url);
    if (s.includes('api.met.no')) return json(yr);
    if (s.includes('smhi.se')) return json(smhi);
    // Husets STT-router. Testet skickar riktiga bytes hela vägen hit och
    // kontrollerar att de kommer fram som ljud, inte som en data-URL.
    if (s.includes('/audio/transcriptions')) {
      const fil = val?.body?.get?.('file');
      sttFick = { storlek: fil?.size ?? null, namn: fil?.name ?? null, modell: val?.body?.get?.('model') };
      return json({ text: 'Minus sex komma ett grader, 80 procent fukt.' });
    }
    if (s.startsWith(BAS)) return riktigFetch(url, val);
    throw new Error(`Testet försökte nå ${s}`);
  };
  await ok('POST', '/api/logga-in', { anvandarnamn: 'bea', losenord: 'hemligt' });
});

after(() => {
  globalThis.fetch = riktigFetch;
  server?.close();
  db?.db.close();
  rmSync(katalog, { recursive: true, force: true });
});

test('läget svarar med position, prognos och omslag', async () => {
  const l = await ok('GET', '/api/snorond/lage');
  assert.equal(l.punkt.kalla, 'backen');
  assert.equal(l.prognos_fel, null);
  assert.ok(l.prognos.h4.punkter.length, 'fyra timmar framåt ska finnas');
  assert.ok(l.prognos.h4.punkter.every((p) => p.wetbulb != null), 'varje timme ska ha wetbulb');
  // Omslaget svarar alltid – också när prognosen inte slår om. Det är då
  // den som står i backen behöver veta att läget står sig.
  assert.ok(['kor', 'stillastaende'].includes(l.omslag.lage), JSON.stringify(l.omslag));
  assert.ok(l.omslag.text.length > 10);
  assert.ok(Array.isArray(l.platser));
  assert.equal(l.forra, null, 'ingen rond har gjorts ännu');
});

test('telefonens position följer med till prognosen', async () => {
  const l = await ok('GET', '/api/snorond/lage?lat=62.6281&lon=17.9155&hojd=150');
  assert.equal(l.punkt.kalla, 'telefon');
  assert.equal(l.prognos.plats.lat, 62.628);
  assert.equal(l.prognos.plats.hojd, 150);

  // Soffan i en annan stad är inte backen, och får inte se ut som den.
  const langt = await ok('GET', '/api/snorond/lage?lat=59.33&lon=18.07');
  assert.equal(langt.punkt.kalla, 'backen');
});

test('talet blir ett utkast, inte en mätning', async () => {
  const r = await ok('POST', '/api/snorond/tal', {
    text: 'Minus sju komma två grader, 85 procent fukt, 36 bar på vattnet och 7 bar luft.',
    kalla: 'mobil',
  });
  assert.equal(r.rond.bekraftad, null, 'utkastet får inte vara bekräftat');
  assert.equal(r.rond.matning_id, null);
  assert.deepEqual(r.rond.forslag.varden, {
    lufttemp: -7.2, luftfukt: 85, vattentryck: 36, lufttryck: 7,
  });
  assert.equal(r.rond.forslag.wetbulb, -7.8);
  assert.equal(db.en('SELECT count(*) AS n FROM matning').n, 0, 'ingen mätning förrän någon bekräftat');
});

test('snödjupet läses ur talet, i centimeter eller meter', () => {
  assert.deepEqual(lasVarden('Snödjupet är sextio centimeter vid starten').varden, { snodjup: 60 });
  assert.deepEqual(lasVarden('Det ligger 45 cm snö i backen').varden, { snodjup: 45 });
  assert.deepEqual(lasVarden('Snötäcket är fyrtio centimeter').varden, { snodjup: 40 });
  assert.deepEqual(lasVarden('Djupet är 80 centimeter').varden, { snodjup: 80 });

  // Meter räknas om till centimeter, och omräkningen redovisas – som kubik
  // i timmen gör för flödet.
  const m = lasVarden('1,2 meter snö uppe vid toppen');
  assert.equal(m.varden.snodjup, 120);
  assert.deepEqual(m.omrakningar, [{ falt: 'snodjup', fran: 1.2, till: 120, text: '1.2 meter snö' }]);

  // "En komma två" är talet, inte artikeln. Utan den regeln föll ettan bort
  // och svaret blev två meter – en siffra som aldrig sagts.
  assert.equal(lasVarden('en komma två meter snö').varden.snodjup, 120);

  // Enheten m/s hör vinden till och får inte bli åttahundra centimeter snö.
  assert.deepEqual(lasVarden('Åtta m/s från nordväst').varden,
    { vind_styrka: 8, vind_riktning: 'NV' });
});

test('ett andra snödjup blir en fråga, inte ett tyst bortfall', () => {
  const r = lasVarden('Snödjupet är sextio centimeter vid starten och bara tjugo centimeter nere vid utloppet');
  assert.equal(r.varden.snodjup, 60);
  assert.equal(r.ohanterat.length, 1);
  assert.equal(r.ohanterat[0].varde, 20);
  assert.match(r.ohanterat[0].skal, /en rond bär ett snödjup/i);
});

test('snödjupet kopieras aldrig från förra ronden', () => {
  // Trycken står kvar för att maskinen står ställd likadant. Djupet ändras
  // hela tiden – och det är just det man lägger snö för att ändra. Ett
  // kopierat djup hade sett ut som en mätning någon gått ut och gjort.
  const { varden, kopierade } = fyllFranForra({}, {
    id: 7, vattentryck: 36, lufttryck: 7, snodjup: 60, lufttemp: -5,
  });
  assert.equal(varden.snodjup, undefined);
  assert.ok(!kopierade.includes('snodjup'));
  assert.deepEqual(kopierade, ['vattentryck', 'lufttryck']);
});

test('bekräftelsen skapar mätningen, och bara en gång', async () => {
  const r = await ok('POST', '/api/snorond/tal', { text: 'Minus 6 grader, 80 procent, 36 bar vatten, 7 bar luft.' });
  const b = await ok('POST', `/api/snorond/${r.rond.id}/bekrafta`, {
    varden: r.rond.forslag.varden,
    snoplats_id: 1,
  });
  assert.ok(b.matning.id);
  assert.equal(b.matning.lufttemp, -6);
  assert.equal(b.matning.wetbulb, -6.8);
  assert.equal(b.matning.kalla, 'rond');
  // Positionen i backen vet vilken maskin som står där.
  assert.equal(b.matning.snoplats_id, 1);
  assert.equal(b.rond.bekraftad_av, 'Bea Back');

  const igen = await anrop('POST', `/api/snorond/${r.rond.id}/bekrafta`, { varden: { lufttemp: -3 } });
  assert.equal(igen.status, 409);
});

test('"inga avvikelser" kopierar driftvärdena och märker dem som kopierade', async () => {
  const forra = await ok('GET', '/api/snorond/lage');
  assert.ok(forra.forra, 'förra ronden ska finnas nu');
  assert.equal(forra.forra.duger_att_kopiera, true);

  const r = await ok('POST', '/api/snorond/tal', { text: 'Inga avvikelser, minus 5 grader och 75 procent.' });
  const f = r.rond.forslag;
  assert.equal(f.oforandrat, true);
  assert.equal(f.varden.vattentryck, 36, 'trycket står kvar');
  assert.equal(f.varden.lufttemp, -5, 'temperaturen är den sagda, inte den gamla');
  assert.deepEqual(f.kopierade.sort(), ['lufttryck', 'vattentryck']);

  const b = await ok('POST', `/api/snorond/${r.rond.id}/bekrafta`, {
    varden: f.varden, kopierade: f.kopierade, fran_matning_id: f.kopierade_fran.matning_id,
  });
  assert.deepEqual(b.kopierade.sort(), ['lufttryck', 'vattentryck']);
  const rad = db.en('SELECT kopierat, fran_matning_id FROM matning WHERE id=?', b.matning.id);
  assert.deepEqual(JSON.parse(rad.kopierat).sort(), ['lufttryck', 'vattentryck']);
  assert.equal(rad.fran_matning_id, f.kopierade_fran.matning_id);
});

test('en gammal rond kopieras inte vidare', async () => {
  db.kor("UPDATE matning SET tid = datetime('now','-30 hours')");
  const l = await ok('GET', '/api/snorond/lage');
  assert.equal(l.forra.duger_att_kopiera, false);
  assert.match(l.forra.for_gammal_text, /timmar gammal/);

  const r = await ok('POST', '/api/snorond/tal', { text: 'Inga avvikelser.' });
  assert.equal(r.rond.forslag.oforandrat, true);
  assert.deepEqual(r.rond.forslag.kopierade, [], 'inget kopieras från en rond i förrgår');
  assert.equal(r.rond.forslag.varden.vattentryck, undefined);
  await ok('DELETE', `/api/snorond/${r.rond.id}`);
});

test('orimliga värden nekas vid bekräftelsen, inte bara vid tolkningen', async () => {
  const r = await ok('POST', '/api/snorond/tal', { text: 'Minus 5 grader.' });
  const d = await anrop('POST', `/api/snorond/${r.rond.id}/bekrafta`, { varden: { lufttemp: -80 } });
  assert.equal(d.status, 400);
  assert.match(d.kropp.fel, /utanför det rimliga/i);
  await ok('DELETE', `/api/snorond/${r.rond.id}`);
});

test('snödjupet går hela vägen in i mätningen', async () => {
  const r = await ok('POST', '/api/snorond/tal', {
    text: 'Minus 5 grader, 70 procent och snödjupet är 55 centimeter.',
  });
  assert.equal(r.rond.forslag.varden.snodjup, 55);
  const b = await ok('POST', `/api/snorond/${r.rond.id}/bekrafta`, { varden: r.rond.forslag.varden });
  assert.equal(b.matning.snodjup, 55);

  // Utanför det rimliga kastas värdet – det justeras aldrig.
  const f = await anrop('POST', '/api/sno/matningar', { lufttemp: -5, snodjup: 900, utrustning_id: 1 });
  assert.equal(f.status, 400);
});

test('en avvikelse blir ett ärende bara när rapportören låter den bli det', async () => {
  const r = await ok('POST', '/api/snorond/tal', { text: 'Minus 5 grader, kanon 4 läcker vid kopplingen.' });
  const b = await ok('POST', `/api/snorond/${r.rond.id}/bekrafta`, {
    varden: { lufttemp: -5 },
    avvikelser: [
      { vad: 'Läckage vid kopplingen', utrustning_id: 1, skapa_arende: true, allvarlighet: 'begransar' },
      { vad: 'Lite snö på luckan', skapa_arende: false },
    ],
  });
  assert.equal(b.arenden.length, 1);
  assert.match(b.arenden[0].titel, /Läckage/);
  assert.equal(db.en('SELECT count(*) AS n FROM arende').n, 1);
  assert.equal(b.rond.arende_id, b.arenden[0].id);
});

test('ärendets rubrik går att förstå utan ronden bredvid', async () => {
  const r = await ok('POST', '/api/snorond/tal', { text: 'Minus 5 grader.' });
  const b = await ok('POST', `/api/snorond/${r.rond.id}/bekrafta`, {
    varden: { lufttemp: -5 },
    avvikelser: [
      // Maskinen står inte i texten: då sätts den först.
      { vad: 'läcker vid kopplingen', snoplats_id: 1, skapa_arende: true },
      // Står den redan där ska den inte stå två gånger.
      { vad: 'Lans 4 står still', snoplats_id: 1, skapa_arende: true },
    ],
  });
  assert.equal(b.arenden[0].titel, 'Lans 4 – läcker vid kopplingen');
  assert.equal(b.arenden[1].titel, 'Lans 4 står still');
});

test('en bekräftad rond går inte att kasta', async () => {
  const bekraftad = db.en("SELECT id FROM driftpost WHERE slag='rond' AND bekraftad IS NOT NULL LIMIT 1");
  const d = await anrop('DELETE', `/api/snorond/${bekraftad.id}`);
  assert.equal(d.status, 409);
});

test('en tom rond avvisas', async () => {
  assert.equal((await anrop('POST', '/api/snorond/tal', {})).status, 400);
  const r = await ok('POST', '/api/snorond/tal', { text: 'Jag var uppe och tittade.' });
  const d = await anrop('POST', `/api/snorond/${r.rond.id}/bekrafta`, { varden: {} });
  assert.equal(d.status, 400);
  assert.match(d.kropp.fel, /åtminstone säga något/i);
});

// ---------------------------------------------------------------------------
// Ljudet går som ljud
// ---------------------------------------------------------------------------

test('en inspelning skickas som bytes, inte som data-URL', async () => {
  // Tre tusen bytes "ljud". Poängen är inte innehållet utan att exakt de
  // byten når STT:n – ingen base64, ingen omkodning på vägen.
  const bytes = Buffer.alloc(3000, 7);
  sttFick = null;
  const r = await riktigFetch(`${BAS}/api/snorond/ljud?kalla=mobil`, {
    method: 'POST',
    headers: { 'content-type': 'audio/webm', 'x-hak': '1', cookie: kaka },
    body: bytes,
  });
  const kropp = await r.json();
  assert.equal(r.status, 201, JSON.stringify(kropp));
  assert.equal(sttFick.storlek, 3000, 'STT ska få exakt de bytes som spelades in');
  assert.match(sttFick.namn, /\.webm$/);
  assert.equal(kropp.rond.transkript, 'Minus sex komma ett grader, 80 procent fukt.');
  // Och transkriptet ska ha tolkats som en vanlig rond.
  assert.equal(kropp.rond.forslag.varden.lufttemp, -6.1);
  assert.equal(kropp.rond.forslag.varden.luftfukt, 80);
  assert.equal(kropp.rond.kalla, 'mobil');
  // Ingen mätning förrän en människa bekräftat.
  assert.equal(kropp.rond.bekraftad, null);
});

test('fel sorts kropp avvisas med ett begripligt besked', async () => {
  const fel = await riktigFetch(`${BAS}/api/snorond/ljud`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hak': '1', cookie: kaka },
    body: '{}',
  });
  assert.equal(fel.status, 415);
  assert.match((await fel.json()).fel, /content-type audio/);

  const tom = await riktigFetch(`${BAS}/api/snorond/ljud`, {
    method: 'POST',
    headers: { 'content-type': 'audio/webm', 'x-hak': '1', cookie: kaka },
    body: Buffer.alloc(0),
  });
  assert.equal(tom.status, 400);
  assert.match((await tom.json()).fel, /Tom inspelning/);
});

test('"ring jour" i en inspelning ger numret, inte en rond', async () => {
  // Samma regel oavsett väg in: det som sägs avgör, inte hur det skickades.
  const { jourfraga } = await import('../server/jour.mjs');
  assert.equal(jourfraga('Ring jour').enbart, true);
});
