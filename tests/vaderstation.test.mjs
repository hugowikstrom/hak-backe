import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  prognosavvikelse, tolkaGradient, tolkaMark, tolkaPunkt, tolkaSno,
} from '../server/vaderstation.mjs';
import { wetbulb } from '../server/snoteknik.mjs';

const las = (namn) => JSON.parse(readFileSync(join(import.meta.dirname, 'data', namn), 'utf8'));
// Fixturen är ett VERKLIGT svar från vader-servern, inte påhittat.
const SNO = las('vader-sno.json');
// Fixturens ts ligger 120 s före denna stund.
const NU = 1764600000 * 1000;

test('verkligt serversvar tolkas till fyra mätpunkter', () => {
  const o = tolkaSno(SNO, NU);
  assert.equal(o.antal, 4);
  assert.equal(o.antal_med_varde, 4);
  for (const p of o.punkter) {
    assert.ok(p.namn, 'varje punkt har ett namn');
    assert.equal(typeof p.wetbulb, 'number');
    assert.ok(p.klartecken.niva);
    assert.equal(p.alder_sekunder, 120);
  }
});

test('wetbulben räknas med appens EGEN formel, inte serverns', () => {
  const o = tolkaSno(SNO, NU);
  for (const p of o.punkter) {
    const egen = wetbulb(p.temp, p.fukt, p.tryck ?? undefined);
    assert.equal(p.wetbulb, egen, `${p.namn} ska använda appens formel`);
  }
});

test('servern och appen är överens — ingen avvikelse i fixturen', () => {
  const o = tolkaSno(SNO, NU);
  for (const p of o.punkter) {
    assert.equal(p.wetbulb_avvikelse, null,
      `${p.namn}: servern gav ${p.wetbulb_servern}, appen ${p.wetbulb}`);
  }
});

test('avvikelse mot servern redovisas när den finns', () => {
  const p = tolkaPunkt({ device_id: 'x', namn: 'X', temp: -5, hum: 50, wetbulb: -99 }, NU);
  assert.equal(p.wetbulb, wetbulb(-5, 50));
  assert.equal(p.wetbulb_servern, -99);
  assert.ok(p.wetbulb_avvikelse !== null, 'avvikelsen ska synas, inte tystas');
});

test('serverns wetbulb används när råvärden saknas', () => {
  const p = tolkaPunkt({ device_id: 'x', namn: 'X', wetbulb: -4.2 }, NU);
  assert.equal(p.wetbulb, -4.2);
  assert.equal(p.wetbulb_avvikelse, null);
});

test('lufttrycket går in i uträkningen', () => {
  const utan = tolkaPunkt({ device_id: 'a', temp: -3, hum: 60 }, NU);
  const med = tolkaPunkt({ device_id: 'a', temp: -3, hum: 60, tryck: 950 }, NU);
  assert.notEqual(utan.wetbulb, med.wetbulb);
  assert.equal(med.wetbulb, wetbulb(-3, 60, 950));
});

test('skräp in ger null i stället för undantag', () => {
  assert.equal(tolkaPunkt(null), null);
  assert.equal(tolkaPunkt('nej'), null);
  assert.equal(tolkaPunkt(undefined), null);
  const o = tolkaSno(null, NU);
  assert.equal(o.antal, 0);
  assert.equal(o.klartecken.niva, 'okant');
  assert.equal(o.gradient, null);
});

test('simulerade värden räknas aldrig som mätdata', () => {
  // Ett bänktest får inte kunna ge klartecken att öppna vattnet.
  const o = tolkaSno({ punkter: [
    { device_id: 'bank', namn: 'Bänk', hojd: 200, temp: -20, hum: 30, sim: true },
    { device_id: 'akta', namn: 'Äkta', hojd: 210, temp: 1.0, hum: 90 },
  ] }, NU);
  assert.equal(o.antal, 2, 'båda syns i listan');
  assert.equal(o.antal_med_varde, 1, 'men bara en räknas');
  assert.equal(o.klartecken.niva, 'nej');
  assert.ok(!o.kan_producera.includes('Bänk'));
});

test('gradient: kallare uppåt är normalfallet', () => {
  const g = tolkaGradient([
    { namn: 'Botten', hojd: 170, wetbulb: -2.0 },
    { namn: 'Toppen', hojd: 270, wetbulb: -3.0 },
  ]);
  assert.equal(g.inversion, false);
  assert.equal(g.per_100m, -1);
  assert.match(g.text, /högt/);
  assert.equal(g.hogst.namn, 'Toppen');
});

test('gradient: inversion upptäcks och vänder rådet', () => {
  const g = tolkaGradient([
    { namn: 'Botten', hojd: 170, wetbulb: -6.0 },
    { namn: 'Toppen', hojd: 270, wetbulb: -2.0 },
  ]);
  assert.equal(g.inversion, true);
  assert.ok(g.per_100m > 0);
  assert.match(g.text, /lågt/);
});

test('gradient: minsta kvadrat över fyra punkter', () => {
  const pts = [170, 200, 240, 270].map((h) => ({ namn: String(h), hojd: h, wetbulb: -2 - 0.02 * (h - 170) }));
  const g = tolkaGradient(pts);
  assert.equal(g.per_100m, -2);
  assert.equal(g.punkter, 4);
});

test('gradient kräver två skilda höjder', () => {
  assert.equal(tolkaGradient([]), null);
  assert.equal(tolkaGradient(null), null);
  assert.equal(tolkaGradient([{ hojd: 200, wetbulb: -5 }]), null);
  assert.equal(tolkaGradient([{ hojd: 200, wetbulb: -5 }, { hojd: 200, wetbulb: -3 }]), null);
  assert.equal(tolkaGradient([{ hojd: 200 }, { hojd: 300 }]), null);
});

test('gradient säger ifrån vid för liten höjdskillnad', () => {
  const g = tolkaGradient([{ hojd: 200, wetbulb: -5 }, { hojd: 204, wetbulb: -5.4 }]);
  assert.match(g.text, /för liten/);
});

test('samma gradient som vader-servern räknade', () => {
  // Servern och appen räknar var för sig; de måste landa lika.
  const o = tolkaSno(SNO, NU);
  assert.equal(o.gradient.per_100m, SNO.gradient.per_100m);
  assert.equal(o.gradient.inversion, SNO.gradient.inversion);
  assert.equal(o.gradient.punkter, SNO.gradient.punkter);
});

test('marktemperatur: varnar när marken inte är frusen', () => {
  const m = tolkaMark([{ marktemp: 1.8 }, { marktemp: -0.4 }]);
  assert.equal(m.fruset, false);
  assert.equal(m.varmast, 1.8);
  assert.match(m.text, /smälta underifrån/);
});

test('marktemperatur: frusen mark ger lugnande besked', () => {
  const m = tolkaMark([{ marktemp: -1.2 }, { marktemp: -0.4 }]);
  assert.equal(m.fruset, true);
  assert.match(m.text, /ligger kvar/);
});

test('marktemperatur saknas helt → null, inte 0', () => {
  assert.equal(tolkaMark([{ temp: -5 }]), null);
  assert.equal(tolkaMark([]), null);
});

test('samlingsklartecknet räknas på medel, inte på kallaste punkten', () => {
  // En ensam kall givare på toppen får inte göra hela backen klar.
  const o = tolkaSno({ punkter: [
    { device_id: 'b', namn: 'Botten', hojd: 170, temp: 2.0, hum: 85 },
    { device_id: 't', namn: 'Toppen', hojd: 265, temp: -4.0, hum: 70 },
  ] }, NU);
  assert.equal(o.klartecken.niva, 'nej');
  assert.deepEqual(o.kan_producera, ['Toppen']);
  assert.deepEqual(o.kan_inte_producera, ['Botten']);
});

test('satellit bär med sig vilken central den gick via', () => {
  const o = tolkaSno(SNO, NU);
  const sat = o.punkter.find((p) => p.roll === 'satellit');
  assert.ok(sat, 'fixturen har en satellit');
  assert.equal(sat.via, 'vk-botten');
});

test('bortsorterade noder redovisas med skäl', () => {
  const o = tolkaSno(SNO, NU);
  assert.equal(o.ej_med.length, 3);
  for (const e of o.ej_med) {
    assert.ok(e.namn);
    assert.ok(e.skal, 'skälet måste framgå');
  }
});

test('prognosavvikelse: positivt när prognosen var för varm', () => {
  const a = prognosavvikelse({ medel: -5 }, { nu: { wetbulb: -3 } });
  assert.equal(a.avvikelse, 2);
  assert.match(a.text, /kallare än prognosen/);
});

test('prognosavvikelse: negativt när prognosen var för kall', () => {
  const a = prognosavvikelse({ medel: -3 }, { nu: { wetbulb: -5 } });
  assert.equal(a.avvikelse, -2);
  assert.match(a.text, /varmare än prognosen/);
});

test('prognosavvikelse: null när något saknas', () => {
  assert.equal(prognosavvikelse(null, { nu: { wetbulb: -3 } }), null);
  assert.equal(prognosavvikelse({ medel: -3 }, null), null);
  assert.equal(prognosavvikelse({ medel: null }, { nu: { wetbulb: -3 } }), null);
});
