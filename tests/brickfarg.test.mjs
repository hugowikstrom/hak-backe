// En brickfärg som inte finns ritas neutral – och ser ut som "allt är bra".
//
// Tre fall har hittats i efterhand, alla på ställen där färgen var själva
// beskedet: `<span className="bricka rod">säkerhetskontroll</span>` i
// rondens fullskärmsläge (stilmallen har `.bricka.fara`, ingen `.rod`),
// `farg="svag"` på ett inställt evenemang och på en inspelad idé. Ingen av
// dem såg trasig ut. De såg bara grå ut.
//
// Husets färger är få med flit: ok, varning, fara, info, lila, klubb,
// natt. Det här testet låter nästa påhittade färg bli ett rött test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROT = join(dirname(fileURLToPath(import.meta.url)), '..');
const las = (p) => readFileSync(join(ROT, p), 'utf-8');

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

const KLIENTER = [
  { namn: 'webben', kod: ['web/src'], css: ['web/src/stil.css', 'web/delad/profil.css'] },
  {
    namn: 'mobilen',
    kod: ['web/mobil/src'],
    css: ['web/mobil/src/stil.css', 'web/mobil/src/kontroll/stil.css', 'web/delad/profil.css'],
  },
  { namn: 'kiosken', kod: ['web/kiosk/src'], css: ['web/kiosk/src/stil.css', 'web/delad/profil.css'] },
];

/** `.bricka.namn` i en stilmall – de färger brickan faktiskt kan ta. */
const husetsFarger = (css) =>
  new Set(css.flatMap((f) => [...las(f).matchAll(/\.bricka\.([a-zåäö-]+)/g)].map((m) => m[1])));

for (const klient of KLIENTER)
  test(`${klient.namn} använder bara brickfärger som finns i stilmallen`, () => {
    const husets = husetsFarger(klient.css);
    assert.ok(husets.size >= 4, `Hittade bara ${husets.size} brickfärger – läser testet rätt fil?`);
    const pahittade = [];
    for (const fil of klient.kod.flatMap(kallfiler)) {
      const kod = las(fil);
      // 1. Rå klass: className="bricka rod"
      for (const m of kod.matchAll(/className="bricka ([^"]*)"/g))
        for (const ord of m[1].split(/\s+/).filter(Boolean))
          if (ord !== 'liten' && !husets.has(ord)) pahittade.push(`${fil}: className="bricka ${ord}"`);
      // 2. Komponentens egenskap: farg="svag"
      for (const m of kod.matchAll(/\bfarg="([a-zåäö-]+)"/g))
        if (m[1] && !husets.has(m[1])) pahittade.push(`${fil}: farg="${m[1]}"`);
    }
    assert.deepEqual(
      [...new Set(pahittade)],
      [],
      `Husets färger är ${[...husets].sort().join(', ')}:\n  ${pahittade.join('\n  ')}`
    );
  });
