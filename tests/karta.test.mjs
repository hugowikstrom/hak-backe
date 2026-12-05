// Kartbrickornas räkning och gränser.
//
// Gränserna är det som gör skillnad mellan en karta över klubbens backe
// och en öppen kartproxy på OpenStreetMaps bekostnad. De har därför egna
// tester, inte bara koordinatmatematiken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  brickorRunt, franBricka, MAX_Z, meterPerPunkt, MIN_Z, RADIE_M, tillaten, tillBricka,
} from '../server/karta.mjs';

const BACKEN = { namn: 'Vårdkasbacken', lat: 62.627, lon: 17.914, hojd: 170 };
const GRISSTALLET = { lat: 62.74001666666666, lon: 18.1136 };

test('koordinat till bricka och tillbaka hamnar inom samma bricka', () => {
  for (const z of [10, 13, 16]) {
    const b = tillBricka(BACKEN.lat, BACKEN.lon, z);
    const nv = franBricka(b.x, b.y, z);
    const so = franBricka(b.x + 1, b.y + 1, z);
    assert.ok(BACKEN.lon >= nv.lon && BACKEN.lon < so.lon, `longitud inom brickan vid z${z}`);
    assert.ok(BACKEN.lat <= nv.lat && BACKEN.lat > so.lat, `latitud inom brickan vid z${z}`);
  }
});

test('kända brickor stämmer med Slippy Map-standarden', () => {
  // Nollmeridianen vid ekvatorn, zoom 1: fyra brickor, och punkten
  // ligger i den sydostliga kvadrantens hörn.
  assert.deepEqual(tillBricka(0, 0, 1), { x: 1, y: 1 });
  assert.deepEqual(tillBricka(0, -180, 1), { x: 0, y: 1 });
  assert.deepEqual(tillBricka(85, 180, 1), { x: 2, y: 0 });
});

test('meter per bildpunkt krymper med zoomen och med latituden', () => {
  assert.ok(meterPerPunkt(62.6, 14) > meterPerPunkt(62.6, 15));
  // En bricka är 256 punkter bred; vid z15 på våra breddgrader är det
  // drygt en kilometer.
  const m = meterPerPunkt(62.627, 15) * 256;
  assert.ok(m > 500 && m < 1500, `fick ${Math.round(m)} m per bricka`);
  assert.ok(meterPerPunkt(0, 15) > meterPerPunkt(62.6, 15), 'ekvatorn har fler meter per punkt');
});

// ---- gränserna ----

test('brickan över backen släpps igenom', () => {
  for (const z of [MIN_Z, 12, MAX_Z]) {
    const b = tillBricka(BACKEN.lat, BACKEN.lon, z);
    assert.equal(tillaten(z, b.x, b.y, BACKEN).ok, true, `z${z}`);
  }
});

test('grisstallet 16 km bort ryms också – det är hela skälet till radien', () => {
  const b = tillBricka(GRISSTALLET.lat, GRISSTALLET.lon, 15);
  assert.equal(tillaten(15, b.x, b.y, BACKEN).ok, true);
});

test('en bricka på andra sidan jorden nekas', () => {
  const sydney = tillBricka(-33.87, 151.21, 13);
  const svar = tillaten(13, sydney.x, sydney.y, BACKEN);
  assert.equal(svar.ok, false);
  assert.match(svar.skal, /km från backen/);
});

test('Stockholm nekas – radien är backen, inte landet', () => {
  const sthlm = tillBricka(59.33, 18.07, 13);
  assert.equal(tillaten(13, sthlm.x, sthlm.y, BACKEN).ok, false);
});

test('zoom utanför spannet nekas med skäl', () => {
  const b = tillBricka(BACKEN.lat, BACKEN.lon, 12);
  assert.equal(tillaten(MIN_Z - 1, 0, 0, BACKEN).ok, false);
  const hog = tillaten(MAX_Z + 1, b.x, b.y, BACKEN);
  assert.equal(hog.ok, false);
  assert.match(hog.skal, /Zoom/);
});

test('icke-heltal och negativa brickor nekas', () => {
  assert.equal(tillaten(13.5, 10, 10, BACKEN).ok, false);
  assert.equal(tillaten(13, -1, 10, BACKEN).ok, false);
  assert.equal(tillaten(13, NaN, 10, BACKEN).ok, false);
  assert.equal(tillaten(13, 2 ** 13, 10, BACKEN).ok, false, 'utanför kartans kant');
});

test('utan mittpunkt släpps ingenting igenom', () => {
  assert.equal(tillaten(13, 100, 100, null).ok, false);
  assert.equal(tillaten(13, 100, 100, { lat: null, lon: 17 }).ok, false);
});

test('radien är den dokumenterade', () => {
  // Ett värde som växer i tysthet gör gränsen meningslös. Testet finns
  // för att en ändring ska behöva vara avsiktlig.
  assert.equal(RADIE_M, 80_000);
});

// ---- förvärmning ----

test('brickorna runt backen och givarna är en liten, räknad mängd', () => {
  const b = brickorRunt([BACKEN, GRISSTALLET], 15);
  assert.ok(b.length > 1);
  // Backen och grisstallet ligger 16 km isär; vid z15 är det ett par
  // tiotal brickor på var led, aldrig tusentals.
  assert.ok(b.length < 2000, `fick ${b.length} brickor`);
  for (const t of b) assert.equal(tillaten(t.z, t.x, t.y, BACKEN).ok, true, 'varje bricka är tillåten');
});

test('förvärmning utan punkter ger inga brickor', () => {
  assert.deepEqual(brickorRunt([], 15), []);
  assert.deepEqual(brickorRunt([{ lat: null, lon: null }], 15), []);
});
