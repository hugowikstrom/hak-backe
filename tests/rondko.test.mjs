// Telefonens rondkö: en påbörjad rond fortsätts, den dubbleras inte.
//
// Kön bor i webbläsarens localStorage. Här får den en minimal ersättare,
// så att regeln går att prova utan en webbläsare.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const lager = new Map();
globalThis.localStorage = {
  getItem: (k) => (lager.has(k) ? lager.get(k) : null),
  setItem: (k, v) => lager.set(k, String(v)),
  removeItem: (k) => lager.delete(k),
};

const { laddaRonder, nyRond, uppdateraRond } = await import('../web/mobil/src/ko.js');

const mall = (id, namn = 'Daglig uppstartskontroll') => ({
  id, namn, intervall: 'dagligen', punkter: [{ id: 1, text: 'Väder', svarstyp: 'val' }],
});
const lift = (id, namn) => ({ id, namn, omrade_id: 7 });

beforeEach(() => lager.clear());

test('samma checklista på samma lift fortsätter den påbörjade ronden', () => {
  const forsta = nyRond({ mall: mall(28), utrustning: lift(2, 'Teknikliften') });
  const andra = nyRond({ mall: mall(28), utrustning: lift(2, 'Teknikliften') });
  assert.equal(andra.lokalId, forsta.lokalId);
  assert.equal(andra.aterupptagen, true);
  assert.equal(laddaRonder().length, 1, 'ingen dubblett i listan Pågående');
});

test('en annan lift är en annan rond', () => {
  nyRond({ mall: mall(28), utrustning: lift(2, 'Teknikliften') });
  const lilla = nyRond({ mall: mall(28), utrustning: lift(3, 'Lilla liften') });
  assert.equal(lilla.aterupptagen, undefined);
  assert.equal(laddaRonder().length, 2);
});

test('en annan checklista på samma lift är en annan rond', () => {
  nyRond({ mall: mall(28), utrustning: lift(2, 'Teknikliften') });
  nyRond({ mall: mall(29, 'Veckokontroll'), utrustning: lift(2, 'Teknikliften') });
  assert.equal(laddaRonder().length, 2);
});

test('när ronden är klar börjar nästa från början', () => {
  const forsta = nyRond({ mall: mall(28), utrustning: lift(2, 'Teknikliften') });
  uppdateraRond(forsta.lokalId, { klar: true });
  const nasta = nyRond({ mall: mall(28), utrustning: lift(2, 'Teknikliften') });
  assert.notEqual(nasta.lokalId, forsta.lokalId);
  assert.equal(laddaRonder().length, 2);
});

test('allmänna ronder och områdesronder hålls isär på sitt område', () => {
  const allman = nyRond({ mall: mall(5, 'Backen – öppning') });
  assert.equal(nyRond({ mall: mall(5, 'Backen – öppning') }).lokalId, allman.lokalId);
  const fik = nyRond({ mall: mall(6, 'Öppning'), omrade: { id: 1, namn: 'Fiket' } });
  const uthyrning = nyRond({ mall: mall(6, 'Öppning'), omrade: { id: 2, namn: 'Uthyrningen' } });
  assert.notEqual(fik.lokalId, uthyrning.lokalId);
  assert.equal(laddaRonder().length, 3);
});
