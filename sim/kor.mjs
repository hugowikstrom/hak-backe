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
import { dag, helg, slumpare, Varld } from './varld.mjs';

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
  console.log('  ronder         ', r('SELECT count(*) n FROM checklistkorning'));
  console.log('  rondsvar       ', r('SELECT count(*) n FROM checklistsvar'));
  console.log('  kvitterade     ', r('SELECT count(*) n FROM checklistkorning WHERE kvittens_tid IS NOT NULL'));
  console.log('  insatser       ', r('SELECT count(*) n FROM insats'));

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

/**
 * Vardag och helg är två olika verksamheter i samma förening.
 *
 * Lördag och söndag är backen öppen: fiket går varmt, gästerna köper
 * liftkort, alla positioner ska vara bemannade och ronderna görs i tur och
 * ordning innan liften startar. Måndag till fredag läggs snö, maskiner
 * servas, och den enda som är på plats är den som kör pistmaskinen.
 *
 * Körs allt på en och samma profil hittar simuleringen varken helgens
 * trängsel eller vardagens tomhet – och det är i den skillnaden flera av
 * buggarna bor.
 */
const profilFor = (d) => (helg(d)
  ? {
    namn: 'helg',
    kioskkop: [3, 8],          // hur många kundordrar i fiket
    gastkop: [2, 6],           // hur många liftkort gästerna köper
    oppet: true,               // backen öppnar, alltså körs öppningsronderna
    snolaggning: 0.15,         // sällan: folk är i backen
    narvaro: 0.85,             // nästan alla bokade dyker upp
    passPerPosition: 1,
  }
  : {
    namn: 'vardag',
    kioskkop: [0, 2],
    gastkop: [0, 2],
    oppet: false,
    snolaggning: 0.7,
    narvaro: 0.4,
    passPerPosition: 0,
  });

async function enDag(v, d) {
  const idag = dag(d);
  const p = profilFor(d);

  await ronderna(v, d, idag, p);
  await kioskenSaljer(v, p);
  await gasterKoper(v, d, p);
  await svepIBacken(v, d, p);
  await bemanningen(v, d, idag, p);
  await utlaggen(v, idag, p);
  await arendena(v, p);
  await pengarna(v, d);
}

// ---------------------------------------------------------------------------
// Ronderna
// ---------------------------------------------------------------------------

/**
 * Backansvarig öppnar backen.
 *
 * Ronderna är det enda som står mellan en trasig lift och en kö av barn.
 * De körs därför hela vägen: körning, svar på varje punkt, avslut och –
 * för de listor som kräver det – kvittens av någon som får ta ansvaret.
 *
 * Tre regler prövas med flit varje vecka, för de är hela poängen med att
 * systemet finns:
 *
 *   1. En säkerhetskritisk punkt utan svar ska stoppa avslutet.
 *   2. Bara backansvarig eller högre får kvittera driftklart.
 *   3. En avvikelse ska gå att registrera utan att ronden fastnar.
 */
async function ronderna(v, d, idag, p) {
  const vem = valj(['annika', 'per']);
  v.somm(vem);

  const lage = await v.gor('GET', `/api/checklistor/lage?datum=${idag}`);
  const mallar = lage.data?.mallar || [];
  if (!mallar.length) {
    v.notera('ronder saknas', `/api/checklistor/lage gav inga mallar (${lage.status})`);
    return;
  }

  // På en vardag görs bara det som rör maskinerna. På en helg öppnar
  // backen, och då ska allt som behövs vara gjort.
  const attGora = [];
  for (const m of mallar) {
    if (!p.oppet && m.position_nyckel !== 'snolaggning' && m.namn !== 'Pistmaskin – före körning') continue;
    for (const o of m.objekt || []) {
      if (!o.behovs) continue;
      if (o.slag === 'snoplats' && o.tom) continue;   // ingen maskin står där
      attGora.push({ mall: m, objekt: o });
    }
  }
  if (!attGora.length) return;

  // Fler ronder på en helg: allt ska vara klart innan liften startar.
  const antal = p.oppet ? attGora.length : Math.min(attGora.length, 2);
  for (const { mall, objekt } of attGora.slice(0, antal)) {
    await enRond(v, d, mall, objekt, p);
  }

  // Varje vecka prövas att en rond med obesvarad säkerhetskritisk punkt
  // inte går att avsluta.
  if (d % 7 === 3) await provaSakerhetssparren(v, mallar);
}

async function enRond(v, d, mall, objekt, p) {
  const kropp = { mall_id: mall.mall_id, kalla: 'mobil' };
  if (objekt.slag === 'utrustning') kropp.utrustning_id = objekt.id;
  if (objekt.slag === 'omrade') kropp.omrade_id = objekt.id;
  if (objekt.slag === 'snoplats') kropp.snoplats_id = objekt.id;

  const start = await v.gor('POST', '/api/checklistor/korningar', kropp);
  if (!start.ok) return;
  const k = start.data;
  const punkter = k.punkter || [];
  if (!punkter.length) {
    v.notera('tom rond', `Mallen ${mall.namn} gav en körning utan punkter`, { mall_id: mall.mall_id });
    return;
  }

  // En avvikelse ibland: något är faktiskt fel i backen. Den läggs aldrig
  // på en säkerhetskritisk punkt här – det är ett eget prov.
  const avvikare = ibland(0.12)
    ? punkter.filter((q) => !q.sakerhetskritisk)[0] ?? null
    : null;

  for (const q of punkter) {
    const svarskropp = q.id === avvikare?.id
      ? { avvikelse: true, kommentar: valj(['Sliten lina', 'Is på avstigningen', 'Lampa trasig']) }
      : { bockad: true };
    await v.gor('PUT', `/api/checklistor/svar/${k.id}/${q.id}`, svarskropp);
  }

  const slut = await v.gor('POST', `/api/checklistor/korningar/${k.id}/avsluta`, {});
  if (!slut.ok) {
    v.notera('rond gick inte att avsluta',
      `${mall.namn}: ${slut.status} ${slut.data?.fel ?? ''}`, { korning: k.id });
    return;
  }

  // Kravet står på körningen (mallen följer med i svaret), inte på raden i
  // rondlistan.
  if (!k.kraver_kvittens) return;

  // Regel 2: en vanlig medlem får inte kvittera driftklart. Prövas en gång
  // i veckan, och ett godkännande är ett allvarligt fynd.
  if (d % 7 === 5) {
    const forra = v.jag;
    v.somm('sara');
    const smyg = await v.gor('POST', `/api/checklistor/korningar/${k.id}/kvittens`,
      { beslut: 'driftklar' }, { fårMisslyckas: true });
    if (smyg.ok)
      v.notera('behörighetshål', 'En vanlig medlem kvitterade en lift som driftklar',
        { korning: k.id, mall: mall.namn });
    else if (smyg.status !== 403)
      v.notera('fel avslag', `Medlemmens kvittens gav ${smyg.status}, väntade 403`, { korning: k.id });
    v.somm(forra);
  }

  const beslut = avvikare && ibland(0.4) ? 'ej_driftklar' : 'driftklar';
  const kv = await v.gor('POST', `/api/checklistor/korningar/${k.id}/kvittens`,
    { beslut, anteckning: beslut === 'ej_driftklar' ? 'Avvikelse åtgärdas innan öppning' : undefined });
  if (!kv.ok)
    v.notera('kvittens vägrad', `${mall.namn}: ${kv.status} ${kv.data?.fel ?? ''}`, { korning: k.id, beslut });
}

/** Regel 1: en säkerhetskritisk punkt utan svar ska stoppa avslutet. */
async function provaSakerhetssparren(v, mallar) {
  const mall = mallar.find((m) => (m.objekt || []).some((o) => o.slag === 'utrustning'));
  if (!mall) return;
  const objekt = mall.objekt.find((o) => o.slag === 'utrustning');
  const start = await v.gor('POST', '/api/checklistor/korningar',
    { mall_id: mall.mall_id, utrustning_id: objekt.id }, { fårMisslyckas: true });
  if (!start.ok) return;
  const punkter = start.data.punkter || [];
  const kritisk = punkter.find((q) => q.sakerhetskritisk);
  if (!kritisk) return;                       // mallen har ingen – inget att pröva

  for (const q of punkter) {
    if (q.id === kritisk.id) continue;         // just den lämnas obesvarad
    await v.gor('PUT', `/api/checklistor/svar/${start.data.id}/${q.id}`, { bockad: true });
  }
  const slut = await v.gor('POST', `/api/checklistor/korningar/${start.data.id}/avsluta`,
    { tvinga: true, motivering: 'Prövar spärren' }, { fårMisslyckas: true });
  if (slut.ok)
    v.notera('säkerhetshål',
      'En rond med obesvarad säkerhetskritisk punkt gick att avsluta',
      { korning: start.data.id, punkt: kritisk.text });
  else if (slut.status !== 409)
    v.notera('fel avslag', `Avslutet gav ${slut.status}, väntade 409`, { korning: start.data.id });

  // Städa inte bort körningen: en halvfärdig rond ska synas i historiken,
  // och invarianterna ska tåla den.
}

// ---------------------------------------------------------------------------
// Bemanningen
// ---------------------------------------------------------------------------

/**
 * Schemat, från båda hållen.
 *
 * Backansvarig lägger ut pass två veckor fram, medlemmarna bokar sig på
 * dem, någon avbokar, och dagen efter sätts närvaro. Det är närvaron som
 * blir en insats och räknas mot kvoten – utan den mäter kvoten ingenting.
 */
async function bemanningen(v, d, idag, p) {
  // --- Backansvarig lägger ut pass ---------------------------------------
  // En gång i veckan, för helgen som kommer om två veckor.
  if (d % 7 === 0) {
    v.somm('annika');
    const positioner = v.db.prepare(
      "SELECT id, nyckel FROM position WHERE nyckel <> 'jour' ORDER BY id").all();
    const dagar = [];
    for (let i = 14; i < 21; i++) if (helg(d + i)) dagar.push(dag(d + i));
    if (dagar.length && positioner.length) {
      const lagt = await v.gor('POST', '/api/bemanning/pass', {
        dagar,
        positioner: positioner.map((q) => q.id),
        start: '09:00', slut: '16:00', behov: 1, publicerad: true,
      });
      if (lagt.ok && !lagt.data?.antal)
        v.notera('inga pass lades', 'POST /api/bemanning/pass svarade utan att lägga något', { dagar });
    }
  }

  // --- Medlemmarna bokar --------------------------------------------------
  for (const who of ['medlem', 'sara', 'ingrid', 'tobias', 'emma', 'helena']) {
    v.somm(who);
    const mina = await v.gor('GET', '/api/bemanning/mina');
    const lediga = mina.data?.lediga || [];
    if (!lediga.length || !ibland(0.55)) continue;
    const pass = valj(lediga);
    // Ett ledigt pass som listan själv lämnat ut ska gå att boka. Går det
    // inte är antingen listan eller bokningen fel, och båda är buggar.
    const bok = await v.gor('POST', `/api/bemanning/pass/${pass.id}/boka`, {}, { fårMisslyckas: true });
    if (!bok.ok && bok.status !== 409)
      v.notera('bokning vägrad',
        `Ett pass ur egna "lediga" gick inte att boka: ${bok.status} ${bok.data?.fel ?? ''}`,
        { pass: pass.id, som: who });
  }

  // --- Någon kan inte, och säger till -------------------------------------
  if (ibland(0.15)) {
    const who = valj(['sara', 'ingrid', 'tobias']);
    v.somm(who);
    await v.gor('POST', '/api/bemanning/otillganglighet',
      { fran: dag(d + 7), till: dag(d + 9), anledning: 'Bortrest' }, { fårMisslyckas: true });
  }

  // --- Någon avbokar, och någon försöker avboka åt en annan ---------------
  if (ibland(0.2)) {
    const who = valj(['medlem', 'sara', 'ingrid', 'tobias']);
    v.somm(who);
    const mina = await v.gor('GET', '/api/bemanning/mina');
    const framtida = (mina.data?.pass || []).filter((q) => q.datum > idag && q.bokning_id);
    if (framtida.length) {
      const q = valj(framtida);
      await v.gor('DELETE', `/api/bemanning/bokningar/${q.bokning_id}`);
      // Och en gång i veckan: någon annan ska inte kunna röra den.
      if (d % 7 === 2) {
        const annans = v.db.prepare(
          'SELECT id FROM bokning WHERE medlem_id <> (SELECT id FROM medlem WHERE anvandarnamn=?) LIMIT 1',
          ).all(who)[0];
        if (annans) {
          const smyg = await v.gor('DELETE', `/api/bemanning/bokningar/${annans.id}`, undefined,
            { fårMisslyckas: true });
          if (smyg.ok)
            v.notera('behörighetshål', 'En medlem avbokade någon annans pass', { bokning: annans.id, som: who });
        }
      }
    }
  }

  // --- Närvaron sätts dagen efter ----------------------------------------
  if (d > 0) {
    v.somm('annika');
    const igar = dag(d - 1);
    const bokningar = v.db.prepare(
      `SELECT b.id FROM bokning b JOIN pass s ON s.id=b.pass_id
        WHERE s.datum=? AND b.status='bokad'`).all(igar);
    for (const b of bokningar) {
      const status = ibland(p.narvaro) ? 'narvarande' : 'uteblev';
      await v.gor('PUT', `/api/bemanning/bokningar/${b.id}`, { status });
    }
  }
}

// ---------------------------------------------------------------------------
// Fiket, gästerna och backen
// ---------------------------------------------------------------------------

async function kioskenSaljer(v, p) {
  v.somm('kiosk');
  const meny = await v.gor('GET', '/api/fik/meny');
  const varor = (meny.data?.artiklar || meny.data || []).filter((a) => a.kategori !== 'liftkort');
  const [lagst, hogst] = p.kioskkop;
  const antal = lagst + Math.floor(slump() * (hogst - lagst + 1));
  for (let i = 0; i < antal; i++) {
    if (!varor.length) break;
    const vara = valj(varor);
    const betalsatt = valj(['kontant', 'swish', 'planbok']);
    // Plånboken är någons pengar. Kassan måste säga vems – utan medlem är
    // ett plånboksköp ett avslag, och då prövas aldrig vare sig rabatten,
    // saldospärren eller skulden på konto 2420.
    const kund = betalsatt === 'planbok' ? medSaldo(v) : null;
    if (betalsatt === 'planbok' && !kund) continue;
    const order = await v.gor('POST', '/api/fik/kassa/order', {
      rader: [{ artikel_id: vara.id, antal: 1 + Math.floor(slump() * 2) }],
      betalsatt,
      medlem_id: kund?.id,
    }, { fårMisslyckas: betalsatt === 'planbok' });
    // Ett plånboksköp som nekas ska nekas för att pengarna inte räcker, inte
    // för något annat.
    if (betalsatt === 'planbok' && !order.ok && !/räcker|saldo|täckning/i.test(order.data?.fel ?? ''))
      v.notera('plånboksköp vägrat', `${order.status}: ${order.data?.fel ?? ''}`,
        { medlem_id: kund?.id, artikel: vara.id });
    if (order.ok && ibland(0.1)) {
      // Ibland ångrar sig kunden. Returen ska backa bokföringen.
      await v.gor('PUT', `/api/fik/kassa/order/${order.data.id}`, { status: 'makulerad' }, { fårMisslyckas: true });
    }
  }
}

/** En medlem som har pengar i plånboken, om någon har det. */
function medSaldo(v) {
  const rader = v.db.prepare(
    `SELECT medlem_id AS id, sum(CASE WHEN slag='kop' THEN -belopp_ore ELSE belopp_ore END) AS saldo
       FROM planbokstransaktion GROUP BY medlem_id HAVING saldo > 5000`).all();
  return rader.length ? valj(rader) : null;
}

async function gasterKoper(v, d, p) {
  const publik = await v.anrop('GET', '/api/liftkort/publik', undefined, { som: null });
  const dagkort = publik.data?.artiklar?.[0];
  if (!dagkort) {
    v.notera('gästköp omöjligt', `/api/liftkort/publik gav inga artiklar (${publik.status})`);
    return;
  }
  const [lagst, hogst] = p.gastkop;
  const antal = lagst + Math.floor(slump() * (hogst - lagst + 1));
  for (let i = 0; i < antal; i++) {
    const egetKort = ibland(0.6) ? `SKID${String(100000 + Math.floor(slump() * 900000))}` : undefined;
    const kop = await v.anrop('POST', '/api/liftkort/kop', { artikel_id: dagkort.id, kod: egetKort },
      { som: null });
    // Taket är ett förväntat avslag, inte ett fynd. Allt annat är det.
    if (!kop.ok && kop.status !== 429)
      v.notera('gästköp vägrat', `POST /api/liftkort/kop gav ${kop.status}: ${kop.data?.fel}`,
        { artikel_id: dagkort.id, kod: egetKort });
  }
}

async function svepIBacken(v, d, p) {
  // Liftkontroll sker när backen är öppen. På en vardag står liften still.
  if (!p.oppet && !ibland(0.1)) return;
  v.somm('annika');
  const svep = await v.gor('POST', '/api/svep', { plats: valj(['Liftkön', 'Toppen']) }, { fårMisslyckas: true });
  if (!svep.ok) return;
  const kort = v.db.prepare('SELECT kod FROM skipass ORDER BY id DESC LIMIT 8').all();
  for (const k of kort)
    await v.gor('POST', '/api/blipp', { kod: k.kod, svep_id: svep.data.id, metod: 'nfc' }, { fårMisslyckas: true });
  await v.gor('POST', '/api/blipp', { kod: `SMITARE${d}`, svep_id: svep.data.id }, { fårMisslyckas: true });
  await v.gor('POST', `/api/svep/${svep.data.id}/avsluta`, {}, { fårMisslyckas: true });
}

// ---------------------------------------------------------------------------
// Pengar och papper
// ---------------------------------------------------------------------------

async function utlaggen(v, idag, p) {
  // Material köps när arbetet görs, alltså på vardagarna.
  if (!ibland(p.oppet ? 0.15 : 0.45)) return;
  const who = valj(['karin', 'tobias', 'emma']);
  v.somm(who);
  const u = await v.gor('POST', '/api/utlagg', {
    datum: idag,
    belopp_ore: 5000 + Math.floor(slump() * 50000),
    syfte: valj(['Skruv och muttrar', 'Kaffe till fiket', 'Bensin till skotern']),
    kategori: valj(['backen', 'fiket', 'ovrigt']),
    utbetalning: valj(['bank', 'planbok']),
  }, { fårMisslyckas: true });
  if (!u.ok) return;
  v.somm('kassor');
  await v.gor('POST', `/api/utlagg/${u.data.id}/granska`, { status: 'godkand' }, { fårMisslyckas: true });
  if (ibland(0.7)) await v.gor('POST', `/api/utlagg/${u.data.id}/betala`, {}, { fårMisslyckas: true });
}

async function arendena(v, p) {
  if (!ibland(0.3)) return;
  v.somm(valj(['annika', 'per', 'tobias']));
  await v.gor('POST', '/api/arenden', {
    rubrik: valj(['Liften låter', 'Lampa trasig vid nedfarten', 'Snökanon 3 startar inte']),
    beskrivning: 'Upptäckt under ronden.',
    prioritet: valj(['lag', 'normal', 'hog']),
  }, { fårMisslyckas: true });
}

async function pengarna(v, d) {
  if (d % 5 === 0) {
    v.somm('kassor');
    const m = v.db.prepare(
      "SELECT id FROM medlem WHERE anvandarnamn IN ('sara','ingrid','medlem') ORDER BY random() LIMIT 1").get();
    if (m) await v.gor('POST', '/api/bokforing/medlemsbetalning',
      { medlem_id: m.id, belopp_ore: 40000, avser: 'Medlemsavgift' }, { fårMisslyckas: true });
  }
  // Plånboken fylls på i kassan, inte av medlemmen själv. Pengarna lämnas
  // över en disk, och den som tar emot dem är den som registrerar dem –
  // annars vore plånboken en knapp som trycker fram pengar.
  if (ibland(0.3)) {
    v.somm('kiosk');
    const m = v.db.prepare(
      `SELECT id FROM medlem WHERE anvandarnamn IN ('medlem','sara','ingrid','tobias')
        ORDER BY random() LIMIT 1`).get();
    if (m) await v.gor('POST', '/api/planbok/insattning', {
      medlem_id: m.id,
      belopp_ore: 10000 + Math.floor(slump() * 40000),
      betalmedel: valj(['swish', 'kontant']),
    });
  }
}

main().catch((e) => { console.error('Simuleringen kraschade:', e); process.exit(2); });
