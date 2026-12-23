// Säkerhetskopiering av en Backis-installation.
//
//   node scripts/backup.mjs            ta en kopia, provläs den, rensa gamla
//   node scripts/backup.mjs --prova    provläs senaste kopian igen
//   node scripts/backup.mjs --lista    visa vilka kopior som finns
//
// Två saker gör den här rutinen till en säkerhetskopia och inte en
// filkopiering:
//
//  1. Databasen tas med `VACUUM INTO` från en LÄSKOPPLING. SQLite kör i
//     WAL-läge, och då är `data/hak.db` ensam inaktuell – allt sedan förra
//     checkpointen ligger i `-wal`. En `cp data/hak.db` ger alltså en
//     databas som ser hel ut och saknar veckor. VACUUM INTO läser i en
//     transaktion och skriver EN fil som är konsekvent vid en tidpunkt.
//     Läskopplingen gör dessutom att backupen aldrig kan skriva i driften.
//
//  2. Varje körning provläser kopian och jämför den mot förra. En backup
//     som tystnar är värre än ingen backup, så faller kontrollen avslutas
//     skriptet med fel – och då syns enheten i `systemctl --failed`.
//
// Filerna (bilder, dokument, ljud, kartbrickor) länkas hårt från förra
// kopian och synkas sedan med rsync. Varje kopia ser därför komplett ut men
// kostar bara det som ändrats sedan i går.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DB = process.env.HAK_DB || join(ROT, 'data/hak.db');
const MAL = process.env.HAK_BACKUP || join(process.env.HOME || '/home/hugo', 'backup/backis');
const EXTRA = process.env.HAK_BACKUP_EXTRA || '';
const BEHALL_DYGN = Number(process.env.HAK_BACKUP_BEHALL_DYGN || 14);
const BEHALL_MANADER = Number(process.env.HAK_BACKUP_BEHALL_MANADER || 12);

// Katalogerna under data/ som bär filer användarna lagt in. `data/film` är
// med trots att den sällan ändras – en film som försvinner går inte att
// skriva om, till skillnad från en rad i en tabell. HAK_BACKUP_FILER kan
// snäva in listan, till exempel på en maskin där filmerna ligger någon
// annanstans.
const FILKATALOGER = (process.env.HAK_BACKUP_FILER || 'bilder,dokument,film,ljud,kartbrickor')
  .split(',').map((s) => s.trim()).filter(Boolean);
// Katalogen filerna ligger i. Egen variabel för att proven ska kunna peka
// någon annanstans än i föreningens riktiga data.
const DATA = process.env.HAK_BACKUP_DATA || join(ROT, 'data');

// Tabeller som aldrig ska krympa. Bokföring rättas med en motpost, aldrig
// genom att en rad stryks, så en kopia med färre verifikationer än förra
// betyder att något är fel – antingen i driften eller i backupen.
const VAXER_BARA = ['verifikation', 'verifikationsrad', 'kundorder', 'orderrad', 'blipp', 'planbokstransaktion'];
// Tabeller som får minska, men inte rasa. En förening tappar medlemmar en
// och en, inte i klump.
const KRYMPER_LANGSAMT = ['medlem', 'artikel', 'position', 'checklista'];

const nu = () => new Date();
const stampel = (d = nu()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
};
const mb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const logg = [];
const sag = (rad) => { logg.push(rad); console.log(rad); };

// ---------------------------------------------------------------------------
// Databaserna
// ---------------------------------------------------------------------------

// En installation kan köra flera föreningar, var och en med egen fil.
function databaser() {
  const lista = [{ namn: 'hak.db', vag: DB }];
  const flera = join(DATA, 'foreningar');
  if (existsSync(flera))
    for (const f of readdirSync(flera).filter((f) => f.endsWith('.db')).sort())
      lista.push({ namn: `foreningar/${f}`, vag: join(flera, f) });
  return lista.filter((d) => existsSync(d.vag));
}

// VACUUM INTO från en läskoppling. Går den inte att öppna skrivskyddat –
// vilket händer när tjänsten är stoppad och en WAL ligger kvar och behöver
// återställas – görs ett andra försök med skrivrätt. Det är enda fallet där
// backupen rör driftfilen, och den gör då precis det tjänsten själv hade
// gjort vid nästa start.
function snapshot(kalla, till) {
  let d;
  let lage = 'läskoppling';
  try {
    d = new DatabaseSync(kalla, { readOnly: true });
    d.prepare('SELECT count(*) n FROM sqlite_master').get();
  } catch (e) {
    d?.close();
    lage = `skrivkoppling (läsning vägrades: ${e.message})`;
    d = new DatabaseSync(kalla);
  }
  try {
    d.exec(`VACUUM INTO '${till.replace(/'/g, "''")}'`);
  } finally {
    d.close();
  }
  return lage;
}

function rakna(vag) {
  const d = new DatabaseSync(vag, { readOnly: true });
  try {
    const tabeller = d.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    const ut = {};
    for (const { name } of tabeller)
      ut[name] = d.prepare(`SELECT count(*) n FROM "${name}"`).get().n;
    return ut;
  } finally {
    d.close();
  }
}

const sha = (vag) => createHash('sha256').update(readFileSync(vag)).digest('hex');

// ---------------------------------------------------------------------------
// Filerna
// ---------------------------------------------------------------------------

function kopieraFiler(forra, ny) {
  const resultat = {};
  mkdirSync(join(ny, 'filer'), { recursive: true });
  for (const k of FILKATALOGER) {
    const kalla = join(DATA, k);
    if (!existsSync(kalla)) continue;
    const mal = join(ny, 'filer', k);
    // Hårdlänka förra kopian först: oförändrade filer delar block med den,
    // så en kopia av 4 GB dokument kostar bara dagens tillägg.
    const gammal = forra && join(forra, 'filer', k);
    if (gammal && existsSync(gammal)) execFileSync('cp', ['-al', gammal, mal]);
    // rsync ersätter ändrade filer med nya i stället för att skriva i dem,
    // så hårdlänken bryts och förra kopian behåller sitt innehåll.
    execFileSync('rsync', ['-a', '--delete', `${kalla}/`, `${mal}/`]);
    resultat[k] = {
      filer: Number(execFileSync('bash', ['-c', `find ${JSON.stringify(mal)} -type f | wc -l`]).toString().trim()),
      byte: Number(execFileSync('bash', ['-c', `du -sb ${JSON.stringify(mal)} | cut -f1`]).toString().trim()),
    };
  }
  return resultat;
}

// ---------------------------------------------------------------------------
// Kopiorna på disk
// ---------------------------------------------------------------------------

const kopieKatalog = () => join(MAL, 'kopior');
const kopior = () => (existsSync(kopieKatalog())
  ? readdirSync(kopieKatalog()).filter((n) => /^\d{4}-\d{2}-\d{2}_\d{4}$/.test(n)).sort()
  : []);
const las = (namn) => JSON.parse(readFileSync(join(kopieKatalog(), namn, 'manifest.json'), 'utf8'));

function rensa() {
  const alla = kopior();
  const behall = new Set(alla.slice(-BEHALL_DYGN));
  // Första kopian varje månad sparas länge: det är den som räddar en skada
  // som upptäcks först efter en säsong.
  const manadsvis = new Map();
  for (const n of alla) if (!manadsvis.has(n.slice(0, 7))) manadsvis.set(n.slice(0, 7), n);
  for (const n of [...manadsvis.values()].slice(-BEHALL_MANADER)) behall.add(n);

  const bort = alla.filter((n) => !behall.has(n));
  for (const n of bort) rmSync(join(kopieKatalog(), n), { recursive: true, force: true });
  if (bort.length) sag(`  Rensade ${bort.length} gamla kopior (behåller ${behall.size}).`);
  return bort;
}

// ---------------------------------------------------------------------------
// Provläsningen – den enda kontroll som bevisar något
// ---------------------------------------------------------------------------

function provlas(namn, allt = false) {
  const kat = join(kopieKatalog(), namn);
  const m = las(namn);
  const fel = [];
  const anm = [];

  for (const d of m.databaser) {
    const vag = join(kat, d.fil);
    if (!existsSync(vag)) { fel.push(`${d.fil} saknas i kopian`); continue; }
    if (sha(vag) !== d.sha256) fel.push(`${d.fil} stämmer inte mot manifestets kontrollsumma`);

    const db = new DatabaseSync(vag, { readOnly: true });
    try {
      const ih = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
      if (ih.join() !== 'ok') fel.push(`${d.fil}: integrity_check sa ${ih.join('; ')}`);
      const fk = db.prepare('PRAGMA foreign_key_check').all();
      if (fk.length) fel.push(`${d.fil}: ${fk.length} brutna främmande nycklar`);
      // Att filen är hel räcker inte: den ska också innehålla en förening.
      const medlemmar = db.prepare('SELECT count(*) n FROM medlem').get().n;
      if (!medlemmar) fel.push(`${d.fil}: noll medlemmar – kopian är tom`);
    } finally {
      db.close();
    }
  }

  // Jämförelsen mot förra kopian fångar det en integritetskontroll aldrig
  // ser: en databas som är helt oskadd men har förlorat halva innehållet.
  const alla = kopior();
  const forra = alla[alla.indexOf(namn) - 1];
  if (forra) {
    const f = las(forra);
    for (const t of VAXER_BARA) {
      const fore = f.rader?.[t], efter = m.rader?.[t];
      if (fore == null || efter == null) continue;
      if (efter < fore) fel.push(`${t} krympte från ${fore} till ${efter} – den tabellen ska bara växa`);
    }
    for (const t of KRYMPER_LANGSAMT) {
      const fore = f.rader?.[t], efter = m.rader?.[t];
      if (!fore || efter == null) continue;
      if (efter < fore * 0.9) fel.push(`${t} tappade ${fore - efter} av ${fore} rader sedan ${forra}`);
    }
    for (const k of Object.keys(m.filer || {})) {
      const fore = f.filer?.[k]?.filer, efter = m.filer[k].filer;
      if (fore && efter < fore * 0.9) anm.push(`${k}/ har ${efter} filer mot ${fore} i ${forra}`);
    }
  }

  // Stickprov: tre filer per katalog jämförs byte för byte mot originalet.
  // Det fångar det systematiska – en disk på väg bort, en rsync som ljuger –
  // men inte en enskild fil som ruttnat. `--prova --allt` läser i stället
  // varenda fil, och är värd att köra någon gång per säsong.
  for (const k of Object.keys(m.filer || {})) {
    const mal = join(kat, 'filer', k);
    if (!existsSync(mal)) continue;
    const lista = readdirSync(mal).filter((f) => { try { return statSync(join(mal, f)).isFile(); } catch { return false; } });
    const prov = allt ? lista : lista.sort(() => Math.random() - 0.5).slice(0, 3);
    let lasta = 0;
    for (const f of prov) {
      const kalla = join(DATA, k, f);
      if (!existsSync(kalla)) continue;           // filen togs bort efter kopian
      lasta++;
      if (sha(join(mal, f)) !== sha(kalla)) fel.push(`${k}/${f} skiljer sig från originalet`);
    }
    if (allt) anm.push(`${k}/: jämförde ${lasta} av ${lista.length} filer mot originalet`);
  }

  return { fel, anm };
}

// ---------------------------------------------------------------------------
// Körningen
// ---------------------------------------------------------------------------

function taKopia() {
  const namn = stampel();
  const kat = join(kopieKatalog(), namn);
  const forra = kopior().slice(-1)[0];
  const start = Date.now();
  sag(`Säkerhetskopia ${namn} → ${kat}`);
  mkdirSync(kat, { recursive: true });

  const manifest = {
    tagen: nu().toISOString(),
    vard: process.env.HOSTNAME || execFileSync('hostname').toString().trim(),
    rot: ROT,
    commit: (() => { try { return execFileSync('git', ['-C', ROT, 'rev-parse', '--short', 'HEAD']).toString().trim(); } catch { return null; } })(),
    bygge: existsSync(join(ROT, 'web/dist/index.html')) ? statSync(join(ROT, 'web/dist/index.html')).mtime.toISOString() : null,
    forra: forra || null,
    databaser: [],
    rader: {},
    filer: {},
  };

  for (const d of databaser()) {
    const fil = d.namn.replace('/', '-');
    const till = join(kat, fil);
    const lage = snapshot(d.vag, till);
    const rader = rakna(till);
    manifest.databaser.push({
      fil, kalla: d.vag, lage, byte: statSync(till).size, sha256: sha(till),
      tabeller: Object.keys(rader).length,
    });
    // Radräkningen i manifestets rot är huvudföreningens – den jämförs
    // mellan körningar.
    if (d.namn === 'hak.db') manifest.rader = rader;
    sag(`  ${fil}: ${mb(statSync(till).size)}, ${Object.keys(rader).length} tabeller (${lage})`);
  }

  // Hemligheterna behövs för att en återläsning ska gå att starta. De
  // ligger kvar på samma maskin och samma disk, med 0600.
  const env = join(ROT, 'drift/hak.env');
  if (existsSync(env)) {
    writeFileSync(join(kat, 'drift-hak.env'), readFileSync(env), { mode: 0o600 });
    manifest.hemligheter = 'drift-hak.env';
    sag('  drift/hak.env: med (0600)');
  }
  const enhet = join(ROT, 'drift/hak.service');
  if (existsSync(enhet)) writeFileSync(join(kat, 'hak.service'), readFileSync(enhet));

  sag('  Filer …');
  manifest.filer = kopieraFiler(forra && join(kopieKatalog(), forra), kat);
  for (const [k, v] of Object.entries(manifest.filer)) sag(`    ${k}: ${v.filer} filer, ${mb(v.byte)}`);

  manifest.sekunder = Math.round((Date.now() - start) / 10) / 100;
  writeFileSync(join(kat, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return namn;
}

function pekaUtSenaste(namn) {
  const lank = join(MAL, 'senaste');
  const tmp = `${lank}.ny`;
  if (existsSync(tmp)) unlinkSync(tmp);
  symlinkSync(join('kopior', namn), tmp);
  renameSync(tmp, lank);
}

// En kopia på samma disk skyddar mot fel UPDATE, inte mot att disken dör.
// Finns en extern disk monterad speglas databasen och manifestet dit också.
function speglaUt(namn) {
  if (!EXTRA) return null;
  if (!existsSync(EXTRA)) return `hoppade över: ${EXTRA} finns inte (disken omonterad?)`;
  const mal = join(EXTRA, 'kopior', namn);
  mkdirSync(mal, { recursive: true });
  execFileSync('rsync', ['-a', `${join(kopieKatalog(), namn)}/`, `${mal}/`]);
  return `speglad till ${mal}`;
}

function skrivLogg(rad) {
  mkdirSync(MAL, { recursive: true });
  appendFileSync(join(MAL, 'logg.tsv'), `${rad}\n`);
}

// ---------------------------------------------------------------------------

const flagga = process.argv[2] || '';

if (flagga === '--lista') {
  const alla = kopior();
  if (!alla.length) { console.log(`Inga kopior i ${kopieKatalog()}.`); process.exit(0); }
  console.log(`${alla.length} kopior i ${kopieKatalog()}:\n`);
  for (const n of alla) {
    let m; try { m = las(n); } catch { console.log(`  ${n}  (manifest saknas)`); continue; }
    const byte = m.databaser.reduce((s, d) => s + d.byte, 0);
    const filer = Object.values(m.filer || {}).reduce((s, f) => s + f.filer, 0);
    console.log(`  ${n}  db ${mb(byte).padStart(9)}  ${String(filer).padStart(5)} filer  commit ${m.commit || '–'}  ${m.sekunder}s`);
  }
  const d = execFileSync('bash', ['-c', `du -sh ${JSON.stringify(MAL)} | cut -f1`]).toString().trim();
  console.log(`\nTotalt på disk: ${d} (hårdlänkar delas mellan kopiorna).`);
  process.exit(0);
}

if (flagga === '--prova') {
  const allt = process.argv.includes('--allt');
  const senaste = process.argv.find((a) => /^\d{4}-\d{2}-\d{2}_\d{4}$/.test(a)) || kopior().slice(-1)[0];
  if (!senaste) { console.error('Ingen kopia att provläsa.'); process.exit(1); }
  console.log(`Provläser ${senaste}${allt ? ' (varje fil)' : ''} …`);
  const { fel, anm } = provlas(senaste, allt);
  for (const a of anm) console.log(`  ⚠ ${a}`);
  if (fel.length) { for (const f of fel) console.error(`  ✖ ${f}`); process.exit(1); }
  console.log('  ✔ Kopian är hel, konsekvent och innehåller en förening.');
  process.exit(0);
}

try {
  mkdirSync(MAL, { recursive: true });
  const namn = taKopia();
  const { fel, anm } = provlas(namn);
  for (const a of anm) sag(`  ⚠ ${a}`);
  if (fel.length) {
    for (const f of fel) sag(`  ✖ ${f}`);
    skrivLogg([nu().toISOString(), namn, 'FEL', fel.join(' | ')].join('\t'));
    console.error('\nProvläsningen föll. Kopian ligger kvar för granskning.');
    process.exit(1);
  }
  sag('  ✔ Provläsningen gick igenom.');
  const speglad = speglaUt(namn);
  if (speglad) sag(`  ${speglad}`);
  rensa();
  pekaUtSenaste(namn);
  const m = las(namn);
  skrivLogg([nu().toISOString(), namn, 'OK',
    `${m.sekunder}s`, `commit ${m.commit || '–'}`, `${anm.length} anmärkningar`].join('\t'));
  sag(`\nKlart på ${m.sekunder}s. Senaste kopian: ${join(MAL, 'senaste')}`);
} catch (e) {
  skrivLogg([nu().toISOString(), '-', 'KRASCH', e.message].join('\t'));
  console.error('Säkerhetskopieringen kraschade:', e);
  process.exit(2);
}
