// Varje komponent som används finns.
//
// Bygget säger ingenting om ett namn som inte finns: esbuild bryr sig inte
// om fria variabler, så `<Hyrstatus />` utan någon `Hyrstatus` bygger tre
// klienter utan ett knyst och kastar ReferenceError först när någon öppnar
// sidan. Det hände under arbetet med försenade uthyrningar: en sed-ersättning
// tog, komponenten den pekade på gjorde det inte, och `npm run build` sa OK.
//
// Provet läser varje .jsx och kräver att allt som används som
// JSX-element med stor bokstav antingen är importerat eller deklarerat i
// samma fil.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROTAR = ['web/src', 'web/mobil/src', 'web/kiosk/src'];

function jsxFiler(katalog) {
  const ut = [];
  for (const post of readdirSync(katalog)) {
    const stig = join(katalog, post);
    if (statSync(stig).isDirectory()) ut.push(...jsxFiler(stig));
    else if (post.endsWith('.jsx')) ut.push(stig);
  }
  return ut;
}

// React.Fragment-kortformen <> har inget namn, och punktnotation
// (<Form.Field>) löses mot objektet före punkten.
const ANVANDA = /<([A-Z][A-Za-z0-9]*)(?=[\s/>])/g;

function kanda(kod) {
  const namn = new Set();
  // import X, { a as b, c } from '…'
  for (const m of kod.matchAll(/^import\s+([^;]+?)\s+from\s+['"][^'"]+['"]/gm)) {
    const del = m[1];
    const standard = del.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/);
    if (standard) namn.add(standard[1]);
    const klammer = del.match(/\{([^}]*)\}/);
    if (klammer)
      for (const bit of klammer[1].split(','))
        if (bit.trim()) namn.add(bit.trim().split(/\s+as\s+/).pop().trim());
  }
  for (const m of kod.matchAll(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm))
    namn.add(m[1]);
  for (const m of kod.matchAll(/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm))
    namn.add(m[1]);
  // const { Kort, Tabell } = …
  for (const m of kod.matchAll(/^\s*(?:const|let|var)\s*\{([^}]*)\}\s*=/gm))
    for (const bit of m[1].split(','))
      if (bit.trim()) namn.add(bit.trim().split(':').pop().trim());
  // function Vy({ Ikon }) – och vanliga parametrar
  for (const m of kod.matchAll(/\(\s*\{([^}]*)\}\s*\)\s*=>/g))
    for (const bit of m[1].split(','))
      if (bit.trim()) namn.add(bit.trim().split(/[:=]/)[0].trim());
  return namn;
}

for (const rot of ROTAR) {
  test(`${rot}: varje komponent som används finns`, () => {
    const saknade = [];
    for (const fil of jsxFiler(rot)) {
      const kod = readFileSync(fil, 'utf8');
      const finns = kanda(kod);
      for (const m of kod.matchAll(ANVANDA))
        if (!finns.has(m[1]) && !saknade.includes(`${fil}: <${m[1]}>`))
          saknade.push(`${fil}: <${m[1]}>`);
    }
    assert.deepEqual(saknade, [], `använda men varken importerade eller deklarerade:\n${saknade.join('\n')}`);
  });
}
