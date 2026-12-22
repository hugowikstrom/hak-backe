// Spärren mot att råka öppna driftdatabasen.
//
// Att öppna en databas kör schemat mot den. Ofarligt i sig, men det sker
// tyst, och nästa rad i samma skript är sällan lika ofarlig. Ett `node -e`
// som importerar serverkoden utan HAK_DB hamnar i driften, och det har
// hänt två gånger i det här projektet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';

process.env.HAK_DB = join(process.cwd(), 'tmp-aldrig-skapad.db');
const { provaDriftsparr, ROT } = await import('../server/db.mjs');

const DRIFT = resolve(join(ROT, 'data', 'hak.db'));

test('ett skript som inte är servern vägras mot driftfilen', () => {
  const start = process.argv[1];
  process.argv[1] = '/tmp/nagot-skript.mjs';
  try {
    assert.throws(() => provaDriftsparr(DRIFT), /Vägrar öppna driftdatabasen/);
    // Felet ska säga vad man gör i stället, inte bara nej.
    assert.throws(() => provaDriftsparr(DRIFT), /HAK_DB=/);
    assert.throws(() => provaDriftsparr(DRIFT), /HAK_TILLAT_DRIFT=1/);
  } finally {
    process.argv[1] = start;
  }
});

test('en relativ väg till samma fil vägras också', () => {
  // Annars går spärren att gå förbi av misstag, vilket är hela poängen
  // med den: misstaget stavas sällan likadant två gånger.
  const start = process.argv[1];
  process.argv[1] = '/tmp/nagot-skript.mjs';
  try {
    assert.throws(() => provaDriftsparr(join(ROT, 'data', '..', 'data', 'hak.db')), /Vägrar/);
  } finally {
    process.argv[1] = start;
  }
});

test('tjänsten själv släpps igenom', () => {
  const start = process.argv[1];
  process.argv[1] = join(ROT, 'server', 'index.mjs');
  try {
    assert.doesNotThrow(() => provaDriftsparr(DRIFT));
  } finally {
    process.argv[1] = start;
  }
});

test('den som säger att hen menar det släpps igenom', () => {
  const start = process.argv[1];
  process.argv[1] = '/tmp/underhallsskript.mjs';
  process.env.HAK_TILLAT_DRIFT = '1';
  try {
    assert.doesNotThrow(() => provaDriftsparr(DRIFT));
  } finally {
    delete process.env.HAK_TILLAT_DRIFT;
    process.argv[1] = start;
  }
});

test('alla andra databaser är orörda av spärren', () => {
  const start = process.argv[1];
  process.argv[1] = '/tmp/nagot-skript.mjs';
  try {
    // Testernas tempfiler, minnesdatabaser och andra föreningars filer.
    assert.doesNotThrow(() => provaDriftsparr(':memory:'));
    assert.doesNotThrow(() => provaDriftsparr('/tmp/hak-test-1234/prov.db'));
    assert.doesNotThrow(() => provaDriftsparr(join(ROT, 'data', 'annan-forening.db')));
  } finally {
    process.argv[1] = start;
  }
});
