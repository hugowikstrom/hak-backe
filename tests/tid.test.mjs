import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arHelg, datumspann, idag, nu, passSlag, passTimmar, plusDagar, stampel, veckodag, veckonummer } from '../server/tid.mjs';

test('pass över midnatt räknas rätt', () => {
  assert.equal(passTimmar('22:00', '02:00'), 4);
  assert.equal(passTimmar('17:00', '21:00'), 4);
  assert.equal(passTimmar('09:30', '13:30'), 4);
  assert.equal(passTimmar('23:30', '00:00'), 0.5);
});

test('passets slag avgörs av starttid och midnattspassage', () => {
  assert.equal(passSlag('22:00', '02:00'), 'natt');
  assert.equal(passSlag('04:00', '08:00'), 'natt');
  assert.equal(passSlag('17:00', '21:00'), 'kvall');
  assert.equal(passSlag('09:00', '13:00'), 'dag');
  assert.equal(passSlag('14:00', '13:00'), 'natt', 'passet går över midnatt');
});

test('helg och veckodag räknas från måndag', () => {
  assert.equal(veckodag('2026-10-12'), 0);
  assert.equal(veckodag('2026-10-18'), 6);
  assert.equal(arHelg('2026-10-16'), false);
  assert.equal(arHelg('2026-10-17'), true);
  assert.equal(arHelg('2026-10-18'), true);
});

test('veckonummer och datumspann', () => {
  assert.equal(veckonummer('2026-01-01'), 1);
  assert.equal(veckonummer('2026-10-16'), 42);
  assert.equal(plusDagar('2026-12-31', 1), '2027-01-01');
  assert.deepEqual(datumspann('2026-10-16', '2026-10-18'), ['2026-10-16', '2026-10-17', '2026-10-18']);
});

// ---------------------------------------------------------------------------
// Lokal tid, inte UTC
// ---------------------------------------------------------------------------

test('stämpeln är lokal tid och inte UTC', () => {
  // Formatet ska vara precis det databasen skriver: datetime('now') ger
  // nitton tecken utan T och utan Z.
  assert.match(nu(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(nu().length, 19);

  // Och klockslaget ska vara väggklockans, inte UTC:s. I en tidszon med
  // förskjutning skiljer de sig; i UTC är de lika, och då säger testet
  // ingenting – därför jämförs mot Date-objektets egna lokala delar.
  const d = new Date('2026-12-19T07:45:30');
  assert.equal(stampel(d), `2026-12-19 ${String(d.getHours()).padStart(2, '0')}:45:30`);
  assert.equal(stampel(d).slice(11, 13), String(d.getHours()).padStart(2, '0'));
});

test('stämpel och idag talar om samma dygn', () => {
  // Mellan midnatt och ett gav toISOString() gårdagens datum medan idag()
  // gav dagens. Två funktioner som är oense om vilken dag det är blir fel
  // man letar länge efter.
  assert.equal(nu().slice(0, 10), idag());
});
