#!/usr/bin/env node
// Gör namngivna konton till utvecklare i en Backis-databas.
//
// Tre saker på en gång, för de hör ihop: uppdraget `utvecklare` (som ger
// behörigheten `utveckling` och därmed idélådan), ett lösenord, och
// flaggan byt_losen – för ett lösenord som står i ett driftdokument är
// inte kontoinnehavarens förrän hen bytt det själv.
//
// Samma skäl till eget skript som scripts/satt-losen.mjs: server/db.mjs
// vägrar öppna driftdatabasen för ett skript, och den spärren ska stå
// kvar. Här öppnas databasen direkt, sökvägen är ett uttalat argument,
// och en kopia tas innan något skrivs.
//
//   node scripts/utvecklare.mjs --db=data/hak.db --konton=hugo,jonas --losen=... --torrt
//   node scripts/utvecklare.mjs --db=data/hak.db --konton=hugo,jonas --losen=...
//
// Utan --losen sätts bara uppdraget, och lösenordet lämnas i fred.
import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const flagga = (namn, fallback = null) => {
  const t = process.argv.find((a) => a.startsWith(`--${namn}=`));
  return t ? t.slice(namn.length + 3) : fallback;
};
const finns = (namn) => process.argv.includes(`--${namn}`);

const vag = flagga('db');
const konton = (flagga('konton') || '').split(',').map((s) => s.trim()).filter(Boolean);
const losen = flagga('losen');
const torrt = finns('torrt');

if (!vag || !konton.length) {
  console.error('Användning: --db=<fil> --konton=a,b,c [--losen=<lösenord>] [--torrt]');
  process.exit(2);
}
if (!existsSync(vag)) {
  console.error(`Databasen finns inte: ${vag}`);
  process.exit(2);
}
if (losen && losen.length < 8) {
  console.error('Lösenordet måste vara minst åtta tecken – samma krav som i appen.');
  process.exit(2);
}

const hasha = (l) => {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(l, salt, 64).toString('hex')}`;
};

// Kopian tas från en LÄSkoppling: VACUUM INTO ger då en konsekvent enfil
// även när WAL-loggen ligger före huvudfilen.
if (!torrt) {
  const las = new DatabaseSync(vag, { readOnly: true });
  const katalog = join(dirname(vag), 'backup');
  mkdirSync(katalog, { recursive: true });
  const kopia = join(katalog, `fore-utvecklare-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  las.exec(`VACUUM INTO '${kopia.replace(/'/g, "''")}'`);
  las.close();
  console.log(`Kopia före ändringen: ${kopia}`);
}

const PAGAENDE = "SELECT id FROM uppdrag WHERE medlem_id=? AND slag='utvecklare'"
  + " AND (till IS NULL OR till >= date('now','localtime'))";
const LAGG_TILL = "INSERT INTO uppdrag (medlem_id, slag, fran)"
  + " VALUES (?, 'utvecklare', date('now','localtime'))";

const db = new DatabaseSync(vag, { readOnly: torrt });
let rorda = 0;
for (const namn of konton) {
  const m = db
    .prepare('SELECT id, anvandarnamn, roll, aktiv FROM medlem WHERE lower(anvandarnamn)=?')
    .get(namn.toLowerCase());
  if (!m) {
    console.log(`SAKNAS: ${namn} finns inte i databasen – hoppas över`);
    continue;
  }
  const hade = db.prepare(PAGAENDE).get(m.id);
  if (!torrt) {
    if (!hade) db.prepare(LAGG_TILL).run(m.id);
    if (losen) db.prepare('UPDATE medlem SET losenordshash=?, byt_losen=1 WHERE id=?').run(hasha(losen), m.id);
  }
  const vad = [
    hade ? 'uppdraget fanns redan' : 'uppdrag utvecklare',
    losen ? 'nytt lösenord som måste bytas vid första inloggningen' : null,
  ].filter(Boolean).join(', ');
  console.log(`${torrt ? 'skulle sätta' : 'satte'}: ${m.anvandarnamn} (${m.roll}${m.aktiv ? '' : ', avstängd'}) — ${vad}`);
  rorda += 1;
}
console.log(`${rorda} konton${torrt ? ' hade ändrats' : ' ändrade'}.`);
db.close();
