// Simulerad säsong: en förening som faktiskt används.
//
//   node sim/kor.mjs [antal dagar]
//
// Varje simulerad dag spelas av riktiga personer mot riktiga rutter:
// kassören bokför, kiosken säljer, backansvarig bemannar, medlemmar
// bokar pass och lämnar utlägg, gäster köper liftkort och blippar.
//
// Efter varje dag kontrolleras invarianterna. Ett brott är en bugg även
// om inget anrop klagade – och det är de buggarna som annars hittas av
// en kassör i mars.

import { existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { kontrollera, rapportera } from './invarianter.mjs';
import { dag, slumpare, Varld } from './varld.mjs';

const DAGAR = Number(process.argv[2] || 14);
const DB = '/tmp/claude-1000/s/846413051227/scratchpad/sim.db';
const slump = slumpare();
const valj = (lista) => lista[Math.floor(slump() * lista.length)];
const ibland = (p) => slump() < p;

// Personerna, med den roll de faktiskt har i fröet.
const FOLK = {
  jonas: 'anlaggningsansvarig', annika: 'backansvarig', per: 'backansvarig',
  karin: 'fik+uthyrning', kassor: 'kassör', kiosk: 'kiosken',
  medlem: 'vanlig medlem', sara: 'vanlig medlem', ingrid: 'vanlig medlem',
  tobias: 'snöläggare', emma: 'fik', helena: 'fik+uthyrning',
};

async function main() {
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) if (existsSync(f)) rmSync(f);
  console.log(`Sår en förening i ${DB} …`);
  execFileSync('node', ['server/fro.mjs', '--nollstall'], { env: { ...process.env, HAK_DB: DB }, stdio: 'ignore' });

  const v = new Varld({ db: DB, port: 8481 });
  await v.starta();
  console.log(`Servern uppe. Loggar in ${Object.keys(FOLK).length} personer …`);
  for (const namn of Object.keys(FOLK)) {
    const losen = ['ordforande', 'kassor', 'admin', 'kiosk', 'uthyrning'].includes(namn) ? 'hak' : 'hak';
    if (!(await v.loggaIn(namn, namn, losen))) console.log(`  ✖ ${namn} kom inte in`);
  }

  const db = v.oppnaDb();
  const brott = new Map();

  for (let d = 0; d < DAGAR; d++) {
    await enDag(v, d);
    for (const k of kontrollera(db)) {
      if (k.ok) continue;
      // Första dagen ett brott syns är den intressanta: då vet vi vilken
      // handling som orsakade det.
      if (!brott.has(k.namn)) brott.set(k.namn, { ...k, forstaDagen: d });
    }
    process.stdout.write(d % 10 === 9 ? `${d + 1} ` : '.');
  }
  console.log('\n');

  // --- Rapporten -----------------------------------------------------------

  console.log('═'.repeat(70));
  console.log(`SIMULERING: ${DAGAR} dagar`);
  console.log('═'.repeat(70));

  const r = (sql) => { try { return db.prepare(sql).get().n; } catch { return '–'; } };
  console.log('\nVad som hände:');
  console.log('  kundordrar     ', r('SELECT count(*) n FROM kundorder'));
  console.log('  orderrader     ', r('SELECT count(*) n FROM orderrad'));
  console.log('  verifikationer ', r('SELECT count(*) n FROM verifikation'));
  console.log('  bokningar      ', r('SELECT count(*) n FROM bokning'));
  console.log('  utlägg         ', r('SELECT count(*) n FROM utlagg'));
  console.log('  skipass        ', r('SELECT count(*) n FROM skipass'));
  console.log('  liftkort       ', r('SELECT count(*) n FROM liftkort'));
  console.log('  blippar        ', r('SELECT count(*) n FROM blipp'));
  console.log('  plånbokstrans. ', r('SELECT count(*) n FROM planbokstransaktion'));
  console.log('  ärenden        ', r('SELECT count(*) n FROM arende'));

  const alla = kontrollera(db);
  console.log(`\nInvarianter: ${alla.filter((k) => k.ok).length}/${alla.length} håller`);
  const brutna = [...brott.values()];
  if (brutna.length) {
    console.log('\n' + '─'.repeat(70));
    console.log('BRUTNA INVARIANTER');
    console.log('─'.repeat(70));
    for (const k of brutna) {
      console.log(`\n  ✖ ${k.namn}  (först dag ${k.forstaDagen})`);
      console.log(`    ${k.varfor}`);
      for (const rad of k.brott.slice(0, 4)) console.log('      ', JSON.stringify(rad));
      if (k.brott.length > 4) console.log(`       … och ${k.brott.length - 4} till`);
    }
  }

  if (v.fynd.length) {
    console.log('\n' + '─'.repeat(70));
    console.log(`FYND UNDER KÖRNINGEN (${v.fynd.length})`);
    console.log('─'.repeat(70));
    // Samma fel upprepas; gruppera så att rapporten går att läsa.
    const grupper = new Map();
    for (const f of v.fynd) {
      const nyckel = `${f.slag}: ${f.text}`;
      grupper.set(nyckel, (grupper.get(nyckel) || 0) + 1);
    }
    for (const [text, antal] of [...grupper].sort((a, b) => b[1] - a[1]).slice(0, 25))
      console.log(`  ${String(antal).padStart(4)} × ${text}`);
  }

  console.log(`\n${brutna.length === 0 && v.fynd.length === 0 ? '✔ Inget att anmärka.' : ''}`);
  v.stoppa();
  process.exit(brutna.length || v.fynd.length ? 1 : 0);
}

// ---------------------------------------------------------------------------
// En dag i backen
// ---------------------------------------------------------------------------

async function enDag(v, d) {
  const idag = dag(d);

  // --- Kiosken säljer ------------------------------------------------------
  v.somm('kiosk');
  const meny = await v.gor('GET', '/api/fik/meny');
  const varor = (meny.data?.artiklar || meny.data || []).filter((a) => a.kategori !== 'liftkort');
  for (let i = 0; i < 2 + Math.floor(slump() * 4); i++) {
    if (!varor.length) break;
    const vara = valj(varor);
    const order = await v.gor('POST', '/api/fik/kassa/order', {
      rader: [{ artikel_id: vara.id, antal: 1 + Math.floor(slump() * 2) }],
      betalsatt: valj(['kontant', 'swish', 'planbok']),
    }, { fårMisslyckas: true });
    if (order.ok && ibland(0.1)) {
      // Ibland ångrar sig kunden. Returen ska backa bokföringen.
      await v.gor('PUT', `/api/fik/kassa/order/${order.data.id}`, { status: 'makulerad' }, { fårMisslyckas: true });
    }
  }

  // --- Gästen köper liftkort och blippar -----------------------------------
  const publik = await v.anrop('GET', '/api/liftkort/publik', undefined, { som: null });
  if (process.env.SIM_SPAR) console.log('  [spår] publik:', publik.status, JSON.stringify(publik.data).slice(0,120));
  const dagkort = publik.data?.artiklar?.[0];
  if (!dagkort) v.notera('gästköp omöjligt', `/api/liftkort/publik gav inga artiklar (${publik.status})`);
  if (dagkort) {
    for (let i = 0; i < 1 + Math.floor(slump() * 3); i++) {
      const egetKort = ibland(0.6) ? `SKID${String(100000 + Math.floor(slump() * 900000))}` : undefined;
      const kop = await v.anrop('POST', '/api/liftkort/kop', { artikel_id: dagkort.id, kod: egetKort },
        { som: null });
      // Taket är ett förväntat avslag, inte ett fynd. Allt annat är det.
      if (process.env.SIM_SPAR) {
        const {DatabaseSync} = await import('node:sqlite');
        const fr = new DatabaseSync(process.env.SIM_DB);
        console.log('  [spår] köp:', kop.status, '| färsk koppling ser skipass:',
          fr.prepare('SELECT count(*) c FROM skipass').get().c,
          '| v.db ser:', v.db.prepare('SELECT count(*) c FROM skipass').get().c);
        fr.close();
      }
      if (!kop.ok && kop.status !== 429)
        v.notera('gästköp vägrat', `POST /api/liftkort/kop gav ${kop.status}: ${kop.data?.fel}`,
          { artikel_id: dagkort.id, kod: egetKort });
    }
  }

  v.somm('annika');
  if (ibland(0.5)) {
    const svep = await v.gor('POST', '/api/svep', { plats: valj(['Liftkön', 'Toppen']) }, { fårMisslyckas: true });
    if (svep.ok) {
      const kort = v.db.prepare('SELECT kod FROM skipass ORDER BY id DESC LIMIT 8').all();
      for (const k of kort) await v.gor('POST', '/api/blipp', { kod: k.kod, svep_id: svep.data.id, metod: 'nfc' }, { fårMisslyckas: true });
      await v.gor('POST', '/api/blipp', { kod: 'SMITARE' + d, svep_id: svep.data.id }, { fårMisslyckas: true });
      await v.gor('POST', `/api/svep/${svep.data.id}/avsluta`, {}, { fårMisslyckas: true });
    }
  }

  // --- Medlemmar bokar pass ------------------------------------------------
  for (const who of ['medlem', 'sara', 'ingrid', 'tobias']) {
    v.somm(who);
    const mina = await v.gor('GET', '/api/bemanning/mina', undefined, { fårMisslyckas: true });
    const lediga = mina.data?.lediga || [];
    if (lediga.length && ibland(0.5)) {
      const p = valj(lediga);
      await v.gor('POST', `/api/bemanning/pass/${p.id}/boka`, {}, { fårMisslyckas: true });
    }
  }

  // --- Utlägg --------------------------------------------------------------
  if (ibland(0.4)) {
    const who = valj(['karin', 'tobias', 'emma']);
    v.somm(who);
    const u = await v.gor('POST', '/api/utlagg', {
      datum: idag,
      belopp_ore: 5000 + Math.floor(slump() * 50000),
      syfte: valj(['Skruv och muttrar', 'Kaffe till fiket', 'Bensin till skotern']),
      kategori: valj(['backen', 'fiket', 'ovrigt']),
      utbetalning: valj(['bank', 'planbok']),
    }, { fårMisslyckas: true });
    if (u.ok) {
      v.somm('kassor');
      await v.gor('POST', `/api/utlagg/${u.data.id}/granska`, { status: 'godkand' }, { fårMisslyckas: true });
      if (ibland(0.7)) await v.gor('POST', `/api/utlagg/${u.data.id}/betala`, {}, { fårMisslyckas: true });
    }
  }

  // --- Ärenden -------------------------------------------------------------
  if (ibland(0.3)) {
    v.somm(valj(['annika', 'per', 'tobias']));
    await v.gor('POST', '/api/arenden', {
      rubrik: valj(['Liften låter', 'Lampa trasig vid nedfarten', 'Snökanon 3 startar inte']),
      beskrivning: 'Upptäckt under ronden.',
      prioritet: valj(['lag', 'normal', 'hog']),
    }, { fårMisslyckas: true });
  }

  // --- Medlemsavgift -------------------------------------------------------
  if (d % 5 === 0) {
    v.somm('kassor');
    const m = v.db.prepare("SELECT id FROM medlem WHERE anvandarnamn IN ('sara','ingrid','medlem') ORDER BY random() LIMIT 1").get();
    if (m) await v.gor('POST', '/api/bokforing/medlemsbetalning',
      { medlem_id: m.id, belopp_ore: 40000, avser: 'Medlemsavgift' }, { fårMisslyckas: true });
  }

  // --- Plånboken -----------------------------------------------------------
  if (ibland(0.3)) {
    const who = valj(['medlem', 'sara']);
    v.somm(who);
    await v.gor('POST', '/api/planbok/insattning',
      { belopp_ore: 10000 + Math.floor(slump() * 40000) }, { fårMisslyckas: true });
  }
}

main().catch((e) => { console.error('Simuleringen kraschade:', e); process.exit(2); });
