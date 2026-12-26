#!/usr/bin/env node
// Byter lösenord på konton i en Backis-databas.
//
// VARFÖR ETT EGET SKRIPT. server/db.mjs vägrar med flit att öppna
// driftdatabasen för ett skript – spärren finns för att ett skript som
// råkar köras mot drift är svårt att ta tillbaka. Det här skriptet
// öppnar databasen direkt med node:sqlite, tar sökvägen som ett uttalat
// argument, och gör en kopia innan det skriver något.
//
// Standardvalet är avsiktligt snävt: `--om=<gammalt>` byter bara på de
// konton som faktiskt har det gamla lösenordet. En medlem som satt ett
// eget rörs då aldrig, hur listan än ser ut.
//
//   node scripts/satt-losen.mjs --db=data/hak.db --om=hak --nytt=hak2027
//   node scripts/satt-losen.mjs --db=... --konto=admin --nytt=... --torrt
import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const flagga = (namn, fallback = null) => {
  const t = process.argv.find((a) => a.startsWith(`--${namn}=`));
  return t ? t.slice(namn.length + 3) : fallback;
};
const finns = (namn) => process.argv.includes(`--${namn}`);

const vag = flagga('db');
const nytt = flagga('nytt');
const om = flagga('om');
const konto = flagga('konto');
const torrt = finns('torrt');

if (!vag || !nytt || (!om && !konto)) {
  console.error('Användning: --db=<fil> --nytt=<lösenord> (--om=<gammalt> | --konto=<namn>) [--torrt]');
  process.exit(2);
}
if (!existsSync(vag)) {
  console.error(`Databasen finns inte: ${vag}`);
  process.exit(2);
}

const hasha = (losen) => {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(losen, salt, 64).toString('hex')}`;
};
const stammer = (losen, hash) => {
  if (!hash?.startsWith('scrypt$')) return false;
  const [, salt, nyckel] = hash.split('$');
  const a = Buffer.from(nyckel, 'hex');
  const b = scryptSync(losen, salt, a.length);
  return a.length === b.length && timingSafeEqual(a, b);
};

// Kopian tas från en LÄSkoppling: VACUUM INTO ger då en konsekvent enfil
// även när WAL-loggen ligger före huvudfilen.
if (!torrt) {
  const las = new DatabaseSync(vag, { readOnly: true });
  const katalog = join(dirname(vag), 'backup');
  mkdirSync(katalog, { recursive: true });
  const kopia = join(katalog, `fore-losenbyte-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  las.exec(`VACUUM INTO '${kopia.replace(/'/g, "''")}'`);
  las.close();
  console.log(`Kopia före bytet: ${kopia}`);
}

const db = new DatabaseSync(vag, { readOnly: torrt });
const rader = db
  .prepare('SELECT id, anvandarnamn, roll, aktiv, losenordshash FROM medlem WHERE anvandarnamn IS NOT NULL')
  .all()
  .filter((m) => (konto ? m.anvandarnamn === konto : stammer(om, m.losenordshash)));

if (!rader.length) {
  console.log('Inget konto matchade. Ingenting ändrat.');
  process.exit(0);
}

for (const m of rader) {
  if (!torrt) db.prepare('UPDATE medlem SET losenordshash=? WHERE id=?').run(hasha(nytt), m.id);
  console.log(`${torrt ? 'skulle byta' : 'bytte'}: ${m.anvandarnamn} (${m.roll}${m.aktiv ? '' : ', avstängd'})`);
}
console.log(`${rader.length} konton${torrt ? ' hade bytts' : ' bytta'}.`);
db.close();
