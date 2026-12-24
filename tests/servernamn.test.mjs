// Hjälparen som aldrig importerades.
//
// `server/api/samakning.mjs` hade spärren
//
//     if (forare_id !== medlem.id && !minstRoll(medlem, 'backansvarig'))
//       throw fel(403, 'Du kan bara lägga upp en resa som du själv kör');
//
// men importraden ovanför hämtade bara `far`. Spärren var alltså inte en
// spärr utan ett `ReferenceError`: 500 i stället för 403, och felmeddelandet
// som läckte ut var "minstRoll is not defined". Ingenting i bygget,
// typkontrollen eller testsviten sade ett ord, för en fri variabel i en
// modul är fullt giltig JavaScript ända fram till den rad som kör den.
//
// Samma klass av fel som `tests/jsxnamn.test.mjs` fångar i klienterna. Det
// här provet tar serversidan: varje namn som delade moduler exporterar och
// som en fil anropar måste filen också ha fått tag i, antingen genom en
// import eller genom att deklarera det själv.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROT = new URL('../server/', import.meta.url).pathname;

/** De moduler vars exporter är hjälpare som används överallt. */
const DELADE = ['db.mjs', 'http.mjs', 'behorighet.mjs', 'tid.mjs', 'bokforing.mjs', 'notiser.mjs'];

/**
 * Bort med kommentarerna innan anropen räknas. Huset dokumenterar flitigt,
 * och `uppdragFor()` nämnd i en mening om routern är ingen körning.
 */
const utanKommentarer = (kall) =>
  kall.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');

const filer = (katalog) =>
  readdirSync(katalog).flatMap((f) => {
    const stig = join(katalog, f);
    if (statSync(stig).isDirectory()) return filer(stig);
    return f.endsWith('.mjs') ? [stig] : [];
  });

/** `export const x`, `export function x`, `export { x, y }`. */
const exporterade = (kall) => {
  const namn = new Set();
  for (const m of kall.matchAll(/^export\s+(?:async\s+)?(?:const|let|function\*?|class)\s+([A-Za-zÅÄÖåäö_$][\w$]*)/gm))
    namn.add(m[1]);
  for (const m of kall.matchAll(/^export\s*\{([^}]*)\}/gm))
    for (const bit of m[1].split(','))
      namn.add((bit.split(/\s+as\s+/).pop() || '').trim());
  namn.delete('');
  return namn;
};

/**
 * Namn filen har tillgång till: allt den importerar, plus allt den
 * deklarerar var som helst i sig själv. Medvetet trubbigt – en deklaration
 * i en inre funktion räknas också, för poängen är att hitta namn som
 * ingenstans finns, inte att mäta räckvidd.
 */
const tillgangliga = (kall) => {
  const namn = new Set();
  for (const m of kall.matchAll(/import\s+([^'"]+?)\s+from\s*['"]/g)) {
    const del = m[1];
    const klammer = del.match(/\{([^}]*)\}/);
    if (klammer)
      for (const bit of klammer[1].split(','))
        namn.add((bit.split(/\s+as\s+/).pop() || '').trim());
    const forsta = del.replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+/, '').split(',')[0].trim();
    if (forsta) namn.add(forsta);
  }
  for (const m of kall.matchAll(/(?:const|let|var|function\*?|class)\s+([A-Za-zÅÄÖåäö_$][\w$]*)/g))
    namn.add(m[1]);
  // Destrukturering: `const { en, alla } = …` och parametrar `({ res, kropp })`.
  for (const m of kall.matchAll(/\{([^{}]*)\}\s*(?:=|=>|\))/g))
    for (const bit of m[1].split(','))
      namn.add((bit.split(':').pop() || '').trim().replace(/\s*=.*$/, ''));
  namn.delete('');
  return namn;
};

test('delade hjälpare är importerade där de anropas', () => {
  const delade = new Set();
  for (const f of DELADE)
    for (const n of exporterade(readFileSync(join(ROT, f), 'utf8'))) delade.add(n);
  assert.ok(delade.size > 30, `hittade bara ${delade.size} delade hjälpare – regexen har slutat träffa`);

  const brott = [];
  for (const stig of filer(ROT)) {
    const kall = readFileSync(stig, 'utf8');
    const har = tillgangliga(kall);
    const kod = utanKommentarer(kall);
    for (const namn of delade) {
      if (har.has(namn)) continue;
      // Bara som anrop. En sträng eller en kolumn som råkar heta samma sak
      // är inte en fri variabel.
      const anrop = new RegExp(`(?<![\\w$.'"\`])${namn}\\s*\\(`);
      if (anrop.test(kod)) brott.push(`${stig.replace(ROT, 'server/')}: ${namn}() anropas men är varken importerad eller deklarerad`);
    }
  }
  assert.deepEqual(brott, [], `\n${brott.join('\n')}\n`);
});
