import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kronor, normaliseraMobil, summa, tillOre } from '../server/pengar.mjs';
import { medRabatt, rabattbelopp } from '../web/delad/rabatt.js';

test('belopp skrivs som kronor med tusenmellanrum', () => {
  assert.equal(kronor(4500), '45 kr');
  // toLocaleString skiljer tusental med hårt mellanslag, så beloppet inte bryts.
  assert.equal(kronor(209500), '2\u00a0095 kr');
  assert.equal(kronor(0), '0 kr');
  assert.equal(kronor(null), '–');
  // Ören skrivs alltid med två decimaler; jämna kronor utan.
  assert.equal(kronor(4550), '45,50 kr');
  assert.equal(kronor(9780), '97,80 kr');
  assert.equal(kronor(-9780), '\u221297,80 kr');
});

test('kronor till ören blir heltal', () => {
  assert.equal(tillOre('45.50'), 4550);
  assert.equal(tillOre(270), 27000);
  assert.equal(tillOre('0.1'), 10);
});

test('ordersumman räknar antal', () => {
  assert.equal(summa([{ styckpris_ore: 3000, antal: 2 }, { styckpris_ore: 2500, antal: 1 }]), 8500);
  assert.equal(summa([]), 0);
});

test('mobilnummer normaliseras till +46-form', () => {
  assert.equal(normaliseraMobil('070-123 45 67'), '+46701234567');
  assert.equal(normaliseraMobil('0701234567'), '+46701234567');
  assert.equal(normaliseraMobil('+46701234567'), '+46701234567');
  assert.equal(normaliseraMobil('0046701234567'), '+46701234567');
  assert.equal(normaliseraMobil('46701234567'), '+46701234567');
  assert.equal(normaliseraMobil('(070) 123-4567'), '+46701234567');
});

test('skräp ger null i stället för ett påhittat nummer', () => {
  for (const x of ['abc', '', null, '12', '070-123 45 67 89 01 23']) assert.equal(normaliseraMobil(x), null);
});

// ---------------------------------------------------------------------------
// Medlemsrabatten
//
// Kassan visar ett belopp innan köpet och servern drar ett belopp ur
// plånboken. Räknade de var för sig blev de inte samma tal: kassan
// avrundade på hela summan, servern rad för rad.
// ---------------------------------------------------------------------------

const RABATT = { sats: 0.1, kategorier: ['fika', 'mat'] };

test('kassans besked och plånbokens drag är samma tal', () => {
  // Två artiklar à 10,05 kr med 10 procent. Per rad blir det 2,02 kr,
  // på summan 2,01 kr. Plånboken debiterades ett öre mindre än beskedet,
  // och skillnaden växte med antalet rader.
  const rader = [{ belopp_ore: 1005, kategori: 'fika' }, { belopp_ore: 1005, kategori: 'fika' }];
  assert.equal(rabattbelopp(rader, RABATT), 201);
  const { rader: ut, rabatt_ore } = medRabatt(rader, RABATT);
  assert.equal(rabatt_ore, 201);
  assert.equal(ut.reduce((a, r) => a + r.rabatt_ore, 0), 201, 'raddelarna summerar till rabatten');
  assert.equal(ut.reduce((a, r) => a + r.belopp_ore, 0), 2010 - 201);
});

test('liftkort rabatteras inte', () => {
  const rader = [{ belopp_ore: 3000, kategori: 'fika' }, { belopp_ore: 27000, kategori: 'liftkort' }];
  const { rader: ut, rabatt_ore } = medRabatt(rader, RABATT);
  assert.equal(rabatt_ore, 300);
  assert.equal(ut[1].rabatt_ore, 0);
  assert.equal(ut[1].belopp_ore, 27000);
});

test('ören som inte går jämnt ut försvinner inte', () => {
  const rader = [1, 1, 1].map(() => ({ belopp_ore: 1000, kategori: 'fika' }));
  const { rader: ut, rabatt_ore } = medRabatt(rader, { sats: 0.0333, kategorier: ['fika'] });
  assert.equal(rabatt_ore, Math.round(3000 * 0.0333));
  assert.equal(ut.reduce((a, r) => a + r.rabatt_ore, 0), rabatt_ore);
});

test('utan rabattsats rörs ingenting', () => {
  const rader = [{ belopp_ore: 1005, kategori: 'fika' }];
  const { rader: ut, rabatt_ore } = medRabatt(rader, { sats: 0, kategorier: ['fika'] });
  assert.equal(rabatt_ore, 0);
  assert.equal(ut[0].belopp_ore, 1005);
});
