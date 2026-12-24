// Ordlistan ska täcka serverns värdemängder – och vara den enda.
//
// Granskningen av gränssnitten hittade ett tjugotal ställen där ett
// databasvärde renderades rått: `tilldelad` i en bricka bredvid en
// rullgardin som sa "Tilldelad", `forlorat` för kortets ägare medan den
// som spärrade det fick "Förlorat", `garna` i en bricka man läser snabbt.
// Mönstret var inte slarv utan avsaknad av ett delat ställe: där det inte
// fanns ett uppstod en lokal variant, och varianterna gled isär.
//
// Nu bor samtliga i web/delad/ordlista.js. Testet håller fast två saker:
//
//   1. Lägger någon ett nytt värde i en värdemängd på servern utan att ge
//      det ett svenskt namn blir det ett rött test, inte en bricka med
//      ett kolumnnamn i.
//   2. Skriver någon av en ordlista på nytt i en klient blir det också
//      rött – det är så de glider isär.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ordlista from '../web/delad/ordlista.js';

const ROT = join(dirname(fileURLToPath(import.meta.url)), '..');
const las = (p) => readFileSync(join(ROT, p), 'utf-8');

/** Värdena i ett `['a', 'b']` på en namngiven rad i en serverfil. */
function lista(fil, monster) {
  const m = las(fil).match(monster);
  assert.ok(m, `Hittade inte värdemängden i ${fil}: ${monster}`);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
}

/** Nycklarna i ett objektliteral som börjar med `namn = {` i en serverfil. */
function nycklar(fil, namn) {
  const kod = las(fil);
  const start = kod.indexOf(`${namn} = {`);
  assert.ok(start >= 0, `Hittade inte ${namn} i ${fil}`);
  const slut = kod.indexOf('\n};', start);
  return [...kod.slice(start, slut).matchAll(/^\s{2}([a-z_0-9]+):/gm)].map((x) => x[1]);
}

const TACKNING = [
  ['BOKNINGSSTATUS', () => lista('server/api/bemanning.mjs', /const BOKNINGSSTATUS = \[([^\]]*)\]/)],
  ['ARENDESTATUS', () => lista('server/api/arenden.mjs', /export const STATUSAR = \[([^\]]*)\]/)],
  ['ARENDETYP', () => lista('server/api/arenden.mjs', /const TYPER = \[([^\]]*)\]/)],
  ['KORTSTATUS', () => lista('server/api/skipass.mjs', /const STATUSAR = \[([^\]]*)\]/)],
  ['LIFTKORTSTATUS', () => lista('server/api/skipass.mjs', /ettAv\(kropp\.status, \[([^\]]*)\]/)],
  ['UTLAGGSSTATUS', () => lista('server/api/utlagg.mjs', /export const STATUSAR = \[([^\]]*)\]/)],
  ['UTLAGGSSTATUS_MIN', () => lista('server/api/utlagg.mjs', /export const STATUSAR = \[([^\]]*)\]/)],
  ['FONSTERSTATUS', () => lista('server/api/snoplan.mjs', /ettAv\(kropp\.status, \[([^\]]*)\]/)],
  ['SNOKVALITET', () => lista('server/api/sno.mjs', /ettAv\(kropp\.snokvalitet, \[([^\]]*)\]/)],
  ['TILLGANGLIGHET', () => nycklar('server/snoplan.mjs', 'export const NIVAER')],
  ['ROLLNAMN', () => nycklar('server/behorighet.mjs', 'export const RANG')],
  ['UPPDRAGSNAMN', () => nycklar('server/behorighet.mjs', 'export const UPPDRAG')],
  ['MATFALT', () => nycklar('server/api/drift.mjs', 'const MATFALT')],
];

for (const [namn, hamta] of TACKNING)
  test(`${namn} har ett svenskt namn för varje värde servern tillåter`, () => {
    const varden = hamta();
    assert.ok(varden.length, `Värdemängden för ${namn} blev tom – mönstret matchar inte längre`);
    const saknas = varden.filter((v) => !(v in ordlista[namn]));
    assert.deepEqual(saknas, [], `${namn} saknar: ${saknas.join(', ')}`);
  });

test('medlemskategorierna täcker både avgifternas och inloggningarnas', () => {
  const kategorier = lista('server/api/avgifter.mjs', /export const KATEGORIER = \[([^\]]*)\]/);
  const ejMedlem = lista('server/api/avgifter.mjs', /export const EJ_MEDLEM = \[([^\]]*)\]/);
  for (const k of [...kategorier, ...ejMedlem])
    assert.ok(k in ordlista.MEDLEMSKATEGORI, `MEDLEMSKATEGORI saknar ${k}`);
});

test('kassans betalsätt är precis de servern tar emot', () => {
  const servern = lista('server/api/fik.mjs', /const BETALSATT = \[([^\]]*)\]/);
  assert.deepEqual(
    [...ordlista.BETALSATT_KASSA].sort(),
    [...servern].sort(),
    'En knapp servern säger nej till är värre än ingen knapp.'
  );
  for (const b of servern) assert.ok(b in ordlista.BETALSATT, `BETALSATT saknar ${b}`);
});

test('gästens och personalens orderordlistor har samma nycklar', () => {
  assert.deepEqual(
    Object.keys(ordlista.ORDERSTATUS),
    Object.keys(ordlista.ORDERSTATUS_GAST),
    'Två publiker, samma lägen: en order kan inte ha ett läge bara gästen känner till.'
  );
});

test('varje brickfärg i ordlistan finns i husets stilmallar', () => {
  const css = ['web/src/stil.css', 'web/mobil/src/stil.css', 'web/kiosk/src/stil.css']
    .map(las)
    .join('\n');
  const husets = new Set(
    [...css.matchAll(/\.bricka\.([a-zåäö-]+)/g)].map((m) => m[1])
  );
  const fel = [];
  for (const [namn, karta] of Object.entries(ordlista)) {
    if (!karta || typeof karta !== 'object') continue;
    for (const [nyckel, v] of Object.entries(karta)) {
      const farg = v && typeof v === 'object' ? v.farg : null;
      if (farg && !husets.has(farg)) fel.push(`${namn}.${nyckel} → .bricka.${farg}`);
    }
  }
  assert.deepEqual(fel, [], `En färg som inte finns ritas neutral:\n  ${fel.join('\n  ')}`);
});

/** Alla .js/.jsx under en katalog, rekursivt. */
function kallfiler(katalog) {
  const ut = [];
  for (const namn of readdirSync(join(ROT, katalog))) {
    const stig = join(katalog, namn);
    if (statSync(join(ROT, stig)).isDirectory()) ut.push(...kallfiler(stig));
    else if (/\.jsx?$/.test(namn)) ut.push(stig);
  }
  return ut;
}

test('ingen klient skriver av en ordlista som redan är delad', () => {
  const agda = new Set(Object.keys(ordlista).filter((n) => n === n.toUpperCase()));
  const avskrifter = [];
  for (const fil of ['web/src', 'web/mobil/src', 'web/kiosk/src'].flatMap(kallfiler)) {
    const kod = las(fil);
    // Både `= {` och `= [`: luckans betalsätt var en lokal array med samma
    // namn, och undkom därför det här provet tills det tog båda formerna.
    for (const m of kod.matchAll(/^(?:export )?const ([A-ZÅÄÖ_0-9]+) = [{[]/gm))
      if (agda.has(m[1])) avskrifter.push(`${fil}: ${m[1]}`);
  }
  assert.deepEqual(
    [...new Set(avskrifter)],
    [],
    `Importera ur web/delad/ordlista.js i stället:\n  ${avskrifter.join('\n  ')}`
  );
});
