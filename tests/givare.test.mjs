// Givarlogiken: vad en extern IoT-enhet får betyda för snöläggningen.
//
// Fixturen är VERKLIGA svar från feeder-servern, hämtade 2026-12-05, inte
// påhittade. Det är avsiktligt: de två enheter klubben faktiskt har är
// precis de två fall som reglerna finns för — en givare drygt en mil
// bort som en gång mätte temperatur, och en registrerad väderstation i
// backen som aldrig har mätt något.
//
// EN sak är ändrad: koordinaterna. Den fjärran givaren står på en privat
// fastighet och det här repot är publikt, så positionen är flyttad till
// en punkt rakt norr om backen på ungefär samma avstånd. Allt annat —
// tidsstämplar, temperaturer, batterispänningar, luckorna i serien — är
// orört, för det är det reglerna prövas mot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  avstand, FARSK_SEKUNDER, farskhet, franVaderpunkt, gallande, GAMMAL_SEKUNDER,
  gradient, marken, oregistrerade, prognosavvikelse, tolkaGivare,
} from '../server/givare.mjs';
import { tolkaEnhet, tolkaLista } from '../server/feeder.mjs';
import { wetbulb } from '../server/snoteknik.mjs';

const RÅ = JSON.parse(readFileSync(join(import.meta.dirname, 'data', 'feeder-enheter.json'), 'utf8'));
const BACKEN = { namn: 'Vårdkasbacken', lat: 62.627, lon: 17.914, hojd: 170 };

/** Enhetsvy ur fixturen, med valfritt utbytt telemetri och "nu". */
const enhet = (id, { telemetri, nu } = {}) =>
  tolkaEnhet({
    detalj: RÅ[id].detalj,
    telemetri: telemetri ?? RÅ[id].telemetri,
    batteri: RÅ[id].batteri,
    positioner: RÅ[id].positioner,
    nu,
  });

// ---- avstånd ----

test('avståndet räknas rätt mot en punkt som går att kontrollera för hand', () => {
  // Rakt norr om backen: då är avståndet bara latitudskillnaden gånger
  // jordens radie, och svaret går att räkna efter utan haversine.
  const norrut = { lat: 62.77, lon: 17.914 };
  const vantat = 2 * 6371008.8 * Math.asin(Math.sin(((62.77 - 62.627) * Math.PI) / 180 / 2));
  const m = avstand(norrut, BACKEN);
  assert.ok(Math.abs(m - vantat) < 2, `fick ${m} m, väntade ${Math.round(vantat)} m`);
  assert.ok(m > 15_000 && m < 17_000, 'drygt en mil, som i fixturen');
});

test('haversine ger samma svar åt båda hållen', () => {
  const a = { lat: 62.627, lon: 17.914 };
  const b = { lat: 62.74, lon: 18.11 };
  assert.equal(avstand(a, b), avstand(b, a));
});

test('avstånd utan koordinater är null, inte noll', () => {
  // Noll skulle betyda "står i backen". Det är inte samma sak som "vet inte".
  assert.equal(avstand(null, BACKEN), null);
  assert.equal(avstand({ lat: 62, lon: null }, BACKEN), null);
});

// ---- färskhet ----

test('färskhetsgränserna är de dokumenterade', () => {
  assert.equal(farskhet(0).niva, 'farsk');
  assert.equal(farskhet(FARSK_SEKUNDER).niva, 'farsk');
  assert.equal(farskhet(FARSK_SEKUNDER + 1).niva, 'blekt');
  assert.equal(farskhet(GAMMAL_SEKUNDER + 1).niva, 'gammal');
  assert.equal(farskhet(null).niva, 'okand');
  assert.equal(farskhet(FARSK_SEKUNDER).farsk, true);
  assert.equal(farskhet(FARSK_SEKUNDER + 1).farsk, false);
});

test('en tystnad på dygn beskrivs i dygn, inte i sekunder', () => {
  const f = farskhet(10 * 86400);
  assert.match(f.text, /10 dygn/);
});

// ---- mätvärdets egen ålder, inte enhetens ----

test('temperaturens ålder räknas på temperaturen, inte på senaste kontakt', () => {
  // Det verkliga fallet: enheten hörde av sig 2026-11-29 med batteri och
  // signalstyrka, men dess senaste TEMPERATUR är från 2026-10-18. Räknar
  // man åldern på last_seen ser ett sex veckor gammalt värde färskt ut.
  const nu = 1795988428 * 1000; // exakt vid senaste kontakt
  const e = enhet('feeder-01', { telemetri: RÅ['feeder-01-med-temp'], nu });
  assert.equal(e.sen_sekunder, 0, 'enheten hördes just av');
  assert.ok(e.temperatur.alder_sekunder > 40 * 86400,
    `temperaturen är ${Math.round(e.temperatur.alder_sekunder / 86400)} dygn gammal`);
  assert.equal(farskhet(e.temperatur.alder_sekunder).farsk, false);
});

// ---- rollen: den avgörande regeln ----

test('en referensgivare räknas aldrig in i backens temperatur', () => {
  const nu = 1792339633 * 1000; // vid ett verkligt, färskt temperaturvärde
  const e = enhet('feeder-01', { telemetri: RÅ['feeder-01-med-temp'], nu });
  const p = tolkaGivare({
    givare: { id: 1, kalla: 'feeder', extern_id: 'feeder-01', namn: 'Fjärrgivaren', roll: 'referens', aktiv: 1 },
    enhet: e, plats: BACKEN,
  });

  assert.ok(p.avstand_m > 15_000, 'givaren står drygt en mil från backen');

  assert.equal(p.farskhet.farsk, true, 'värdet är färskt – det är inte åldern som stoppar det');
  assert.equal(typeof p.wetbulb, 'number', 'punkten har en våttemperatur');

  const lage = gallande([p]);
  assert.equal(lage.wetbulb, null, 'men den blir inte backens temperatur');
  assert.equal(lage.antal, 0);
  assert.equal(lage.antal_givare, 1);
  assert.match(lage.forkastade[0].skal, /referensgivare/);
});

test('samma givare som backen räknas in', () => {
  const nu = 1792339633 * 1000;
  const e = enhet('feeder-01', { telemetri: RÅ['feeder-01-med-temp'], nu });
  const p = tolkaGivare({
    givare: { id: 1, kalla: 'feeder', extern_id: 'feeder-01', namn: 'Toppen', roll: 'backen', hojd: 280, aktiv: 1 },
    enhet: e, plats: BACKEN,
  });
  const lage = gallande([p]);
  assert.equal(lage.antal, 1);
  assert.equal(lage.wetbulb, wetbulb(0, 91), 'appens egen formel, inte källans');
  assert.ok(lage.klartecken.niva);
});

test('en avställd givare räknas inte, hur färsk den än är', () => {
  const nu = 1792339633 * 1000;
  const e = enhet('feeder-01', { telemetri: RÅ['feeder-01-med-temp'], nu });
  const p = tolkaGivare({
    givare: { id: 1, kalla: 'feeder', extern_id: 'feeder-01', namn: 'Toppen', roll: 'backen', hojd: 280, aktiv: 0 },
    enhet: e, plats: BACKEN,
  });
  assert.equal(gallande([p]).antal, 0);
  assert.match(gallande([p]).forkastade[0].skal, /avställd/);
});

// ---- åldern, på riktiga data ----

test('backens egen station utan mätvärden ger inget klartecken', () => {
  // vader-backen1 finns registrerad och har skickat 57 rader telemetri,
  // men aldrig en temperatur. Den ska inte kunna låta som ett svar.
  const e = enhet('vader-backen1');
  assert.equal(e.temperatur, null);
  const p = tolkaGivare({
    givare: { id: 2, kalla: 'feeder', extern_id: 'vader-backen1', namn: 'Backen', roll: 'backen', hojd: 170, aktiv: 1 },
    enhet: e, plats: BACKEN,
  });
  const lage = gallande([p]);
  assert.equal(lage.wetbulb, null);
  assert.equal(lage.klartecken.niva, 'okant');
  assert.match(lage.forkastade[0].skal, /ingen temperatur/);
  assert.match(lage.text, /Ingen av de 1 givarna|Inget användbart/);
});

test('ett gammalt värde blir inte nuläge', () => {
  const nu = Date.now(); // alltså långt efter fixturens tidsstämplar
  const e = enhet('feeder-01', { telemetri: RÅ['feeder-01-med-temp'], nu });
  const p = tolkaGivare({
    givare: { id: 1, kalla: 'feeder', extern_id: 'feeder-01', namn: 'Toppen', roll: 'backen', hojd: 280, aktiv: 1 },
    enhet: e, plats: BACKEN,
  });
  assert.equal(typeof p.wetbulb, 'number', 'värdet finns kvar och går att visa');
  assert.equal(gallande([p]).wetbulb, null, 'men det styr ingenting');
  assert.match(gallande([p]).forkastade[0].skal, /tystnat/);
});

// ---- medelvärde, inte kallaste punkten ----

test('klartecknet räknas på medelvärdet, inte på den kallaste givaren', () => {
  const nu = Date.now();
  const mk = (namn, temp, hojd) => ({
    namn, roll: 'backen', aktiv: true, hojd, temp, fukt: 70,
    wetbulb: wetbulb(temp, 70), farskhet: { farsk: true, niva: 'farsk', text: '' },
  });
  // Toppen är klart under gränsen, botten klart över. Kallaste punkten
  // hade gett grönt ljus för hela backen – medelvärdet gör det inte.
  const lage = gallande([mk('Toppen', -12, 280), mk('Botten', 1, 170)]);
  assert.equal(lage.antal, 2);
  assert.ok(lage.wetbulb > -12, 'inte den kallaste');
  assert.ok(lage.wetbulb < 1, 'inte den varmaste heller');
  assert.equal(lage.kallast.namn, 'Toppen');
  assert.equal(lage.varmast.namn, 'Botten');
  assert.ok(lage.spridning > 10);
});

// ---- gradient ----

test('gradienten pekar uppåt när det är kallare högt', () => {
  const p = [
    { namn: 'Botten', hojd: 170, wetbulb: -3 },
    { namn: 'Toppen', hojd: 280, wetbulb: -5 },
  ];
  const g = gradient(p);
  assert.ok(g.per_100m < 0, 'negativ lutning = kallare uppåt');
  assert.equal(g.inversion, false);
  assert.match(g.text, /börja snölägg högt/);
});

test('inversion känns igen och vänder rådet', () => {
  const g = gradient([
    { namn: 'Botten', hojd: 170, wetbulb: -6 },
    { namn: 'Toppen', hojd: 280, wetbulb: -3 },
  ]);
  assert.equal(g.inversion, true);
  assert.match(g.text, /börja snölägg lågt/);
});

test('gradienten kräver två skilda höjder', () => {
  assert.equal(gradient([{ namn: 'A', hojd: 200, wetbulb: -4 }]), null);
  assert.equal(gradient([
    { namn: 'A', hojd: 200, wetbulb: -4 },
    { namn: 'B', hojd: 200, wetbulb: -6 },
  ]), null, 'samma höjd ger ingen lutning');
});

// ---- marken ----

test('varm mark varnar även när luften är bra', () => {
  const m = marken([{ marktemp: -1 }, { marktemp: 2.4 }]);
  assert.equal(m.fruset, false);
  assert.equal(m.varmast, 2.4);
  assert.match(m.text, /smälta underifrån/);
});

test('mark utan mätvärden ger null, inte ett friskintyg', () => {
  assert.equal(marken([{ marktemp: null }, {}]), null);
});

// ---- vader-serverns punkter ----

test('en station från vader-servern räknas som backen, en simulerad gör inte', () => {
  const stund = { alder_sekunder: 60, temp: -6, fukt: 70, wetbulb: -9.2, namn: 'Toppen', hojd: 280 };
  assert.equal(franVaderpunkt(stund).roll, 'backen');
  assert.equal(franVaderpunkt({ ...stund, simulerad: true }).roll, 'referens');
  assert.equal(gallande([franVaderpunkt({ ...stund, simulerad: true })]).antal, 0);
});

test('vader-serverns punkter lyder Backis åldersgräns', () => {
  const gammal = franVaderpunkt({ alder_sekunder: 10 * 86400, temp: -6, fukt: 70, wetbulb: -9.2, namn: 'Toppen' });
  assert.equal(gammal.roll, 'backen');
  assert.equal(gallande([gammal]).wetbulb, null);
});

// ---- oregistrerade enheter ----

test('enheter hos källan dyker upp som förslag, inte som givare', () => {
  const lista = tolkaLista(RÅ._lista);
  const o = oregistrerade(lista, [{ kalla: 'feeder', extern_id: 'feeder-01' }], 'feeder');
  assert.equal(o.length, 1);
  assert.equal(o[0].extern_id, 'vader-backen1');
  assert.equal(o[0].namn, 'Väderstation slalombacken');
  // Ett förslag har ingen roll alls – det går inte att råka använda.
  assert.equal(o[0].roll, undefined);
});

test('alla enheter föreslås när registret är tomt', () => {
  const o = oregistrerade(tolkaLista(RÅ._lista), [], 'feeder');
  assert.deepEqual(o.map((x) => x.extern_id).sort(), ['feeder-01', 'vader-backen1']);
});

// ---- prognosavvikelse ----

test('avvikelsen säger åt vilket håll prognosen bommade', () => {
  const a = prognosavvikelse({ wetbulb: -6 }, { nu: { wetbulb: -4 } });
  assert.equal(a.avvikelse, 2);
  assert.match(a.text, /kallare än prognosen/);
  const b = prognosavvikelse({ wetbulb: -4 }, { nu: { wetbulb: -6 } });
  assert.equal(b.avvikelse, -2);
  assert.match(b.text, /varmare än prognosen/);
  assert.equal(prognosavvikelse({ wetbulb: null }, { nu: { wetbulb: -6 } }), null);
});
