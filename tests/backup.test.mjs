// Säkerhetskopieringen prövas mot en egen databas och ett eget mål.
//
// Det som måste hålla är inte att skriptet skriver filer – det syns med
// blotta ögat – utan att det upptäcker när kopian är dålig. En backup man
// litar på utan att ha prövat den är en förhoppning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKRIPT = join(ROT, 'scripts/backup.mjs');

// En egen liten förening: skriptet bryr sig bara om att tabellerna finns
// och att det går att räkna rader i dem.
function saDb(vag) {
  const d = new DatabaseSync(vag);
  d.exec(`
    CREATE TABLE medlem (id INTEGER PRIMARY KEY, namn TEXT);
    CREATE TABLE verifikation (id INTEGER PRIMARY KEY, belopp_ore INTEGER);
    CREATE TABLE kundorder (id INTEGER PRIMARY KEY);
    INSERT INTO medlem (namn) VALUES ('Anna'), ('Bo'), ('Cia');
    INSERT INTO verifikation (belopp_ore) VALUES (100), (200);
    INSERT INTO kundorder DEFAULT VALUES;
  `);
  d.close();
}

function kor(kat, flaggor = [], extra = {}) {
  return execFileSync('node', [SKRIPT, ...flaggor], {
    cwd: ROT,
    env: {
      ...process.env,
      HAK_DB: join(kat, 'hak.db'),
      HAK_BACKUP: join(kat, 'backup'),
      HAK_BACKUP_FILER: 'prov',
      HAK_BACKUP_DATA: join(kat, 'data'),
      HAK_BACKUP_EXTRA: '',
      ...extra,
    },
    encoding: 'utf8',
  });
}

// HAK_BACKUP_DATA pekar filerna till provkatalogen, så att inget prov rör
// föreningens riktiga data.
function medProv(fn) {
  const kat = mkdtempSync(join(tmpdir(), 'hak-backup-'));
  mkdirSync(join(kat, 'data/prov'), { recursive: true });
  writeFileSync(join(kat, 'data/prov/ett.txt'), 'första filen\n');
  writeFileSync(join(kat, 'data/prov/tva.txt'), 'andra filen\n');
  saDb(join(kat, 'hak.db'));
  try {
    return fn(kat);
  } finally {
    rmSync(kat, { recursive: true, force: true });
  }
}

const kopior = (kat) => readdirSync(join(kat, 'backup/kopior')).sort();
const manifest = (kat, namn) =>
  JSON.parse(readFileSync(join(kat, 'backup/kopior', namn, 'manifest.json'), 'utf8'));

test('en kopia blir en hel databas och alla filer', () => medProv((kat) => {
  const ut = kor(kat);
  assert.match(ut, /Provläsningen gick igenom/);

  const [namn] = kopior(kat);
  const m = manifest(kat, namn);
  assert.equal(m.rader.medlem, 3);
  assert.equal(m.rader.verifikation, 2);
  assert.equal(m.filer.prov.filer, 2);
  // Driftdatabasen får aldrig öppnas skrivbart av backupen.
  assert.equal(m.databaser[0].lage, 'läskoppling');

  // Kopian ska gå att öppna och innehålla samma rader.
  const d = new DatabaseSync(join(kat, 'backup/kopior', namn, 'hak.db'), { readOnly: true });
  assert.equal(d.prepare('SELECT count(*) n FROM medlem').get().n, 3);
  d.close();

  // Filerna byte för byte.
  assert.equal(
    readFileSync(join(kat, 'backup/kopior', namn, 'filer/prov/ett.txt'), 'utf8'),
    'första filen\n');
  assert.ok(existsSync(join(kat, 'backup/senaste/hak.db')), 'senaste pekas ut');
}));

test('en databas som tappat bokföring underkänns', () => medProv((kat) => {
  kor(kat);
  // En andra kopia, så att det finns något att jämföra med.
  const [forsta] = kopior(kat);
  const andra = join(kat, 'backup/kopior', '2099-01-01_0300');
  execFileSync('cp', ['-a', join(kat, 'backup/kopior', forsta), andra]);
  const m = JSON.parse(readFileSync(join(andra, 'manifest.json'), 'utf8'));
  m.rader.verifikation = 1;                       // en verifikation har försvunnit
  writeFileSync(join(andra, 'manifest.json'), JSON.stringify(m));

  assert.throws(() => kor(kat, ['--prova']), (e) => {
    assert.match(String(e.stdout) + String(e.stderr), /verifikation krympte från 2 till 1/);
    return true;
  }, 'provläsningen skulle ha fallit');
}));

test('en medlemstabell som rasat underkänns', () => medProv((kat) => {
  kor(kat);
  const [forsta] = kopior(kat);
  const andra = join(kat, 'backup/kopior', '2099-01-01_0300');
  execFileSync('cp', ['-a', join(kat, 'backup/kopior', forsta), andra]);
  const m = JSON.parse(readFileSync(join(andra, 'manifest.json'), 'utf8'));
  m.rader.medlem = 1;                             // två av tre medlemmar borta
  writeFileSync(join(andra, 'manifest.json'), JSON.stringify(m));

  assert.throws(() => kor(kat, ['--prova']), (e) => {
    assert.match(String(e.stdout) + String(e.stderr), /medlem tappade 2 av 3 rader/);
    return true;
  });
}));

test('bitröta i databasfilen underkänns', () => medProv((kat) => {
  kor(kat);
  const [namn] = kopior(kat);
  const fil = join(kat, 'backup/kopior', namn, 'hak.db');
  const b = readFileSync(fil);
  b[2000] = b[2000] ^ 0xff;                       // en enda bit vänd
  writeFileSync(fil, b);

  assert.throws(() => kor(kat, ['--prova']), (e) => {
    assert.match(String(e.stdout) + String(e.stderr), /stämmer inte mot manifestets kontrollsumma/);
    return true;
  });
}));

test('en fil som skiljer sig från originalet hittas av full provläsning', () => medProv((kat) => {
  kor(kat);
  const [namn] = kopior(kat);
  writeFileSync(join(kat, 'backup/kopior', namn, 'filer/prov/ett.txt'), 'fel innehåll\n');

  assert.throws(() => kor(kat, ['--prova', '--allt']), (e) => {
    assert.match(String(e.stdout) + String(e.stderr), /prov\/ett\.txt skiljer sig från originalet/);
    return true;
  });
}));

test('en tom databas är hel men duger inte som kopia', () => medProv((kat) => {
  kor(kat);
  const [namn] = kopior(kat);
  const fil = join(kat, 'backup/kopior', namn, 'hak.db');
  const d = new DatabaseSync(fil);
  d.exec('DELETE FROM medlem');
  d.close();
  // Manifestets kontrollsumma skulle fånga det här först, så den skrivs om
  // till filens nya innehåll: det som ska prövas är tomhetskontrollen.
  const m = JSON.parse(readFileSync(join(kat, 'backup/kopior', namn, 'manifest.json'), 'utf8'));
  m.databaser[0].sha256 = createHash('sha256').update(readFileSync(fil)).digest('hex');
  writeFileSync(join(kat, 'backup/kopior', namn, 'manifest.json'), JSON.stringify(m));

  assert.throws(() => kor(kat, ['--prova']), (e) => {
    assert.match(String(e.stdout) + String(e.stderr), /noll medlemmar – kopian är tom/);
    return true;
  });
}));

test('gallringen behåller dygn bakåt och en kopia per månad', () => medProv((kat) => {
  mkdirSync(join(kat, 'backup/kopior'), { recursive: true });
  for (const d of ['2026-09-01_0300', '2026-09-20_0300', '2026-10-01_0300',
    '2026-10-25_0300', '2026-11-01_0300', '2026-11-28_0300']) {
    mkdirSync(join(kat, 'backup/kopior', d), { recursive: true });
    writeFileSync(join(kat, 'backup/kopior', d, 'manifest.json'),
      JSON.stringify({ databaser: [], rader: {}, filer: {} }));
  }
  // Två dygn bakåt och tre månader. Dagens kopia är den första i sin månad
  // och räknas därför i båda grupperna.
  kor(kat, [], { HAK_BACKUP_BEHALL_DYGN: '2', HAK_BACKUP_BEHALL_MANADER: '3' });

  const kvar = kopior(kat);
  assert.ok(kvar.includes('2026-11-28_0300'), 'näst senaste dygnet kvar');
  assert.ok(kvar.includes('2026-10-01_0300'), 'oktobers första kvar');
  assert.ok(kvar.includes('2026-11-01_0300'), 'novembers första kvar');
  assert.ok(!kvar.includes('2026-09-01_0300'), 'september föll utanför fönstret');
  assert.ok(!kvar.includes('2026-09-20_0300'), 'mitten av september gallrades');
  assert.ok(!kvar.includes('2026-10-25_0300'), 'mitten av oktober gallrades');
}));
