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

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { kontrollera, rapportera } from './invarianter.mjs';
import { dag, helg, sattForskjutning, slumpare, Varld } from './varld.mjs';

const flagga = (n, d = null) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a === undefined ? d : a.slice(n.length + 3);
};
const finns = (n) => process.argv.includes(`--${n}`);
const SKEDEN_NAMN = ['morgon', 'dag', 'kvall'];

const DAGAR = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || flagga('dagar') || 14);
const DB = flagga('db', '/tmp/claude-1000/s/846413051227/scratchpad/sim.db');
const PORT = Number(flagga('port') || 8481);
const LOSEN = flagga('losen', 'hak2027');
/**
 * `--behall` spelar vidare i en förening som redan finns i stället för att
 * så en ny. Det är skillnaden mellan att PRÖVA systemet och att FYLLA det:
 * drift får aldrig nollställas, där bor idélådan, utvecklarna och jouren.
 */
const BEHALL = finns('behall');
/**
 * `--fran=<datum>` skriver en säsong som har hänt i stället för en som
 * kommer. Kräver att körningen sker under `faketime` med en
 * tidsstämpelfil – serverns `nu()` och SQLites `date('now')` måste backas
 * tillsammans, annars får hälften av raderna dagens datum.
 */
const FRAN = flagga('fran');
/**
 * `--dagnr=` säger vilket dygn i säsongen processen spelar.
 *
 * Utan det tror varje process att den är dag noll, och föreningens hela
 * rytm faller: `d % 7 === 3` slår aldrig, `d === 5` slår aldrig, och
 * `d % 7 === 0` slår varje dag i stället för varje vecka. Resultatet blev
 * en säsong med nittio likadana dygn, utan ett enda styrelsemöte, utan
 * budget och utan en enda träning.
 *
 * Numret skiljer sig från kalenderdygnet: klockan står redan på rätt
 * datum, så `dag(n)` måste räknas från det dygn som spelas. Det är vad
 * förskjutningen i varld.mjs gör.
 */
const DAGNR = Number(flagga('dagnr') || 0);
/** `--skede=morgon|dag|kvall` spelar en del av dygnet. Utan flagga: hela. */
const SKEDE = flagga('skede');
if (SKEDE && !SKEDEN_NAMN.includes(SKEDE)) {
  console.error(`Okänt skede: ${SKEDE}. Välj morgon, dag eller kvall.`);
  process.exit(2);
}
if (FRAN && !process.env.FAKETIME) {
  console.error('--fran kräver faketime. Kör via sim/sasong.sh, som sätter FAKETIME och LD_PRELOAD.');
  process.exit(2);
}
if (FRAN && DAGAR !== 1) {
  // Klockan sätts av miljön när processen startar och kan inte flyttas
  // inifrån: libfaketime låser sig om den process den förvränger skriver
  // om sin egen tidsstämpelfil. Alltså ett dygn per process, och
  // sasong.sh som startar om för varje dygn.
  console.error('--fran spelar ett dygn i taget. sim/sasong.sh sköter slingan.');
  process.exit(2);
}

/** Datumet n dygn efter ett givet datum, lokal tid. */
const datumEfter = (fran, n) => {
  const d = new Date(`${fran}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('sv-SE');
};
const slump = slumpare();
const valj = (lista) => lista[Math.floor(slump() * lista.length)];
const ibland = (p) => slump() < p;
// Nivån som krävs för att kvittera en lift driftklar. Speglar RANG i
// server/behorighet.mjs; importeras inte, för simuleringen ska prova
// systemet utifrån och inte dela konstanter med det.
const RANG_BACKANSVARIG = 3;

// Personerna, med den roll de faktiskt har i fröet.
const FOLK = {
  jonas: 'anlaggningsansvarig', annika: 'backansvarig', per: 'backansvarig',
  karin: 'fik+uthyrning', kassor: 'kassör', kiosk: 'kiosken',
  medlem: 'vanlig medlem', sara: 'vanlig medlem', ingrid: 'vanlig medlem',
  tobias: 'snöläggare', emma: 'fik', helena: 'fik+uthyrning',
  // Styrelsens eget arbete: lotta för protokollet, mikael är ledamot och
  // får beslut att följa upp. Utan dem simulerades aldrig den halva av
  // föreningen som sitter i klubbstugan på tisdagskvällen.
  lotta: 'sekreterare', mikael: 'ledamot',
  // Stefan och Johan har sagt ja till snöläggning i fröet men loggade aldrig
  // in i simuleringen. Kandidatordningen sätter den som gjort minst först –
  // alltså just dem – så förfrågningarna gick till två personer som inte
  // fanns och blev obesvarade i all evighet.
  stefan: 'snöläggare', johan: 'vanlig medlem',
  // Ordföranden läser årshjulet: det är hennes bord att se att
  // föreningsåret rullar, och utan henne provades hjulet aldrig.
  ordforande: 'ordförande',
  // Tränaren. Träningen är det klubben finns för, och den enda modulen där
  // samma person förekommer vecka efter vecka – ändå loggade ingen tränare
  // in i simuleringen förrän nu.
  tranare: 'tränare',
};

async function main() {
  if (BEHALL) {
    if (!existsSync(DB)) { console.error(`Databasen finns inte: ${DB}`); process.exit(2); }
    console.log(`Spelar vidare i ${DB} – ingenting nollställs.`);
  } else {
    for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) if (existsSync(f)) rmSync(f);
    console.log(`Sår en förening i ${DB} …`);
    execFileSync('node', ['server/fro.mjs', '--nollstall'], { env: { ...process.env, HAK_DB: DB }, stdio: 'ignore' });
  }

  const v = new Varld({ db: DB, port: PORT });
  await v.starta();
  if (FRAN) console.log(`Klockan står på ${FRAN}. Säsongen spelas till ${datumEfter(FRAN, DAGAR - 1)}.`);
  console.log(`Servern uppe. Loggar in ${Object.keys(FOLK).length} personer …`);
  let inne = 0;
  for (const namn of Object.keys(FOLK)) {
    if (await v.loggaIn(namn, namn, LOSEN)) inne++;
    else console.log(`  ✖ ${namn} kom inte in`);
  }
  if (!inne) {
    console.error('Ingen kom in. Fel lösenord? Ange --losen=');
    v.stoppa();
    process.exit(2);
  }

  const db = v.oppnaDb();
  const brott = new Map();

  // Dag noll är alltid "i dag minus dagnumret". Förut sattes förskjutningen
  // bara när klockan var falsk, så nattens körning mot riktig klocka
  // daterade snöpass och journalrader nittio dagar fram i tiden.
  sattForskjutning(DAGNR);
  for (let d = DAGNR; d < DAGNR + DAGAR; d++) {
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
    // Tre av fyra. Siffran stod på 0,4 och var tänkt att pröva kvotlogiken
    // med många uteblivna, men över en säsong gav den fler uteblivna pass
    // än genomförda – en förening som ser ut att inte bry sig. Kvoten
    // prövas lika väl av var fjärde.
    narvaro: 0.75,
    passPerPosition: 0,
  });

/**
 * Dygnets tre skeden.
 *
 * Klockan sätts en gång när processen startar och kan inte flyttas
 * inifrån (se sim/sasong.sh). Spelades hela dygnet i en process hamnade
 * allt mellan halv sju och sju: fiket sålde dagskaffet, träningen hölls
 * och styrelsen sammanträdde inom samma kvart. Den som sedan läser dagen
 * i Backis ser inte en förening utan en lista som ljuger om när saker
 * sker.
 *
 * Alltså tre processer per dygn, var och en med sin egen klocka.
 */
const SKEDEN = {
  // Gryningen: backen görs klar innan någon kommer.
  morgon: async (v, d, idag, p) => {
    await ronderna(v, d, idag, p);
    await snoronden(v, d, idag, p);
    await snopassetSlutar(v);
    await bemanningen(v, d, idag, p);
    await schemaadministration(v, d, idag, p);
  },
  // Dagen: backen är öppen, fiket går, folk hyr och något går sönder.
  dag: async (v, d, idag, p) => {
    await uthyrningen(v, d, idag, p);
    await underhallet(v, d, idag, p);
    await enheterna(v, d, idag, p);
    await kioskenSaljer(v, p);
    await gasterKoper(v, d, p);
    await svepIBacken(v, d, p);
    await arendena(v, p);
    await incidenterna(v, d, idag, p);
    await samakningen(v, d, idag, p);
    await snoplaneringen(v, d, idag, p);
  },
  // Kvällen: träningen, pappersarbetet och styrelsen i klubbstugan.
  kvall: async (v, d, idag, p) => {
    await traningen(v, d, idag, p);
    await evenemangen(v, d, idag, p);
    await utlaggen(v, idag, p);
    await pengarna(v, d);
    await styrelsen(v, d, idag);
    await arshjulet(v, d);
    await kassoren(v, d, idag);
    await avgifterna(v, d, idag);
    await journalen(v, d, idag, p);
    await projekten(v, d, idag);
    await snopassetBorjar(v, d, idag);
  },
};

async function enDag(v, d) {
  const idag = dag(d);
  const p = profilFor(d);

  // Behörigheterna läses om varje dag, inte en gång vid starten. Dag 2 får
  // Sara gruppen Liftansvariga och därmed behörigheten `incident` – en karta
  // från dag 0 hade utpekat henne som obehörig resten av säsongen, och
  // rapporterat varje läsning hon gjorde som ett behörighetshål.
  await v.kartlaggBehorigheter();

  // Ett skede om processen fått ett, annars hela dygnet i ordning.
  for (const namn of SKEDE ? [SKEDE] : ['morgon', 'dag', 'kvall']) await SKEDEN[namn](v, d, idag, p);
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

  // Regel 2: den som inte har backansvarigs nivå får inte kvittera
  // driftklart. Prövas en gång i veckan, och ett godkännande är ett
  // allvarligt fynd.
  //
  // VEM SOM PRÖVAR FRÅGAS FÄRSKT. Provet stod länge på `sara`, för att
  // hon heter vanlig medlem i persongalleriet. Men dag 2 delar
  // `rollgolvetAdministrerar()` ut gruppen Liftansvariga till henne, och
  // från den stunden *har* hon nivån – hennes kvittens är systemet som
  // gör rätt. Trettio dagar rapporterade därför sexton behörighetshål
  // som inte fanns, och sexton falska larm döljer ett riktigt. Nivån
  // hämtas nu ur servern i samma sekund provet körs.
  if (d % 7 === 5) {
    const forra = v.jag;
    let vem = null;
    for (const kandidat of ['medlem', 'sara', 'ingrid', 'emma']) {
      // eslint-disable-next-line no-await-in-loop
      if (await v.nivaNu(kandidat) < RANG_BACKANSVARIG) { vem = kandidat; break; }
    }
    if (vem) {
      v.somm(vem);
      const smyg = await v.gor('POST', `/api/checklistor/korningar/${k.id}/kvittens`,
        { beslut: 'driftklar' }, { fårMisslyckas: true });
      if (smyg.ok)
        v.notera('behörighetshål', `${vem} kvitterade en lift som driftklar utan backansvarigs nivå`,
          { korning: k.id, mall: mall.namn });
      else if (smyg.status !== 403)
        v.notera('fel avslag', `Kvittensen gav ${smyg.status}, väntade 403`, { korning: k.id, vem });
      v.somm(forra);
    }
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
      // Fiket och stora backen behöver två personer på en helg. Behovet
      // har alltid varit ett i simuleringen, och då prövades varken
      // halvbemannade pass, utskickets "saknas 1" eller invarianten om
      // överbokning på något som faktiskt kunde bli överbokat.
      const tunga = positioner.filter((q) => ['fik', 'stora-backen'].includes(q.nyckel));
      const lata = positioner.filter((q) => !tunga.includes(q));
      const lagt = await v.gor('POST', '/api/bemanning/pass', {
        dagar,
        positioner: lata.map((q) => q.id),
        start: '09:00', slut: '16:00', behov: 1, publicerad: true,
      });
      if (tunga.length)
        await v.gor('POST', '/api/bemanning/pass', {
          dagar,
          positioner: tunga.map((q) => q.id),
          start: '09:00', slut: '16:00', behov: 2, publicerad: true,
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
      { fran: dag(d + 7), till: dag(d + 9), orsak: 'Bortrest' }, { fårMisslyckas: true });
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
        WHERE s.datum=? AND b.status IN ('bokad','tilldelad')`).all(igar);
    // Gårdagens profil, inte dagens. Passen låg på gårdagen, och mättes
    // ett lördagspass med måndagens närvaro blev fyra av tio uteblivna i
    // stället för nästan alla närvarande. Över en säsong gav det fler
    // uteblivna än närvarande, och en förening som ser ut att inte bry sig.
    const igarsNarvaro = profilFor(d - 1).narvaro;
    for (const b of bokningar) {
      const status = ibland(igarsNarvaro) ? 'narvarande' : 'uteblev';
      await v.gor('PUT', `/api/bemanning/bokningar/${b.id}`, { status });
    }
  }
}

// ---------------------------------------------------------------------------
// Schemats administration
// ---------------------------------------------------------------------------

/**
 * Det backansvarig faktiskt gör med schemat, utöver att lägga ut rader.
 *
 * Att lägga pass och låta folk boka sig är den lätta halvan. Den andra
 * halvan är den som tar kvällar: fördela det ingen tog, ringa in en
 * ersättare när någon blir sjuk, flytta ett klockslag, ta bort ett pass
 * som inte behövs, och skicka ut påminnelsen. Ingen av de sakerna rördes
 * av simuleringen förut, och det är där schemat går sönder.
 *
 * Här provas också att en medlem som fått sin nivå genom en
 * TILLTRÄDESGRUPP kan göra allt detta. Det är hela poängen med rollgolvet
 * – klubben vill säga "liftansvariga" och mena tre personer, utan att
 * göra dem backansvariga för allting annat – och det fungerade inte:
 * arbetsytan öppnades, rutnätet visades, och varje knapp i det svarade
 * 403.
 */
async function schemaadministration(v, d, idag, p) {
  await rollgolvetAdministrerar(v, d);

  // --- Autoplaneringen fördelar det ingen tog ------------------------------
  // Varannan vecka, för de två veckor som kommer. Först torrkörning: den
  // ska aldrig skriva något, och ett förslag som skriver är ett allvarligt
  // fynd.
  if (d % 14 === 4) {
    v.somm('annika');
    const fran = dag(d + 1);
    const till = dag(d + 14);
    const fore = v.db.prepare(
      `SELECT count(*) n FROM bokning WHERE status IN ('bokad','tilldelad','narvarande')`).get().n;
    const torr = await v.gor('POST', '/api/bemanning/autoplan', { fran, till, torrkor: true });
    const efter = v.db.prepare(
      `SELECT count(*) n FROM bokning WHERE status IN ('bokad','tilldelad','narvarande')`).get().n;
    if (torr.ok && efter !== fore)
      v.notera('torrkörning skrev', `Autoplanens torrkörning skapade ${efter - fore} bokningar`, { fran, till });

    const skarpt = await v.gor('POST', '/api/bemanning/autoplan', { fran, till, torrkor: false });
    if (skarpt.ok && skarpt.data?.skrivna > (skarpt.data?.tilldelningar?.length ?? 0))
      v.notera('autoplan skrev för mycket',
        `${skarpt.data.skrivna} bokningar av ${skarpt.data.tilldelningar?.length} förslag`, { fran, till });
  }

  // --- Någon blir sjuk, och backansvarig ringer in en ersättare -----------
  // Det här är det vanligaste administrativa greppet av alla, och det
  // rördes inte alls förut: avboka åt någon annan, och tilldela passet
  // till en som kan.
  if (ibland(0.25)) {
    v.somm('annika');
    const sjuk = v.db.prepare(
      `SELECT b.id, b.medlem_id, b.pass_id, p.datum FROM bokning b
         JOIN pass p ON p.id=b.pass_id
        WHERE b.status IN ('bokad','tilldelad') AND p.datum > ?
        ORDER BY p.datum LIMIT 5`).all(idag);
    if (sjuk.length) {
      const b = valj(sjuk);
      const bort = await v.gor('DELETE', `/api/bemanning/bokningar/${b.id}`, undefined, { fårMisslyckas: true });
      if (!bort.ok)
        v.notera('ersättare omöjlig', `Backansvarig fick inte avboka åt någon: ${bort.status} ${bort.data?.fel ?? ''}`,
          { bokning: b.id });
      else {
        // Och någon annan tar passet. Vem som helst duger inte: positionen
        // kan kräva en roll, och dagen kan krocka.
        const kandidat = v.db.prepare(
          `SELECT m.id FROM medlem m
            WHERE m.aktiv=1 AND m.id <> ?
              AND NOT EXISTS (SELECT 1 FROM bokning b2 JOIN pass p2 ON p2.id=b2.pass_id
                               WHERE b2.medlem_id=m.id AND p2.datum=?
                                 AND b2.status IN ('bokad','tilldelad','narvarande'))
            ORDER BY random() LIMIT 1`).all(b.medlem_id, b.datum)[0];
        if (kandidat) {
          const in_ = await v.gor('POST', `/api/bemanning/pass/${b.pass_id}/boka`,
            { medlem_id: kandidat.id, kommentar: 'Ersätter sjukanmäld' }, { fårMisslyckas: true });
          // Ett nej är i sin ordning när positionen kräver en roll kandidaten
          // saknar. Ett nej av något annat skäl är ett fynd.
          if (!in_.ok && !/roll|kräver|krock|redan/i.test(in_.data?.fel ?? ''))
            v.notera('tilldelning vägrad',
              `Backansvarig fick inte tilldela ett pass: ${in_.status} ${in_.data?.fel ?? ''}`,
              { pass: b.pass_id, medlem: kandidat.id });
        }
      }
    }
  }

  // --- Ett pass ändras, och ett tas bort ----------------------------------
  if (d % 7 === 1) {
    v.somm('annika');
    // Ett tomt pass långt fram går att ta bort.
    const tomt = v.db.prepare(
      `SELECT p.id FROM pass p
        WHERE p.datum > ?
          AND NOT EXISTS (SELECT 1 FROM bokning b WHERE b.pass_id=p.id
                           AND b.status IN ('bokad','tilldelad','narvarande'))
        ORDER BY p.datum DESC LIMIT 1`).all(dag(d + 10))[0];
    if (tomt) {
      const bort = await v.gor('DELETE', `/api/bemanning/pass/${tomt.id}`, undefined, { fårMisslyckas: true });
      if (!bort.ok)
        v.notera('tomt pass gick inte att ta bort', `${bort.status} ${bort.data?.fel ?? ''}`, { pass: tomt.id });
    }

    // Ett BOKAT pass ska däremot inte gå att ta bort. Gör det det försvinner
    // någons pass ur hennes kalender utan att någon sagt till henne.
    const bokat = v.db.prepare(
      `SELECT p.id FROM pass p JOIN bokning b ON b.pass_id=p.id
        WHERE b.status IN ('bokad','tilldelad') AND p.datum > ? LIMIT 1`).all(idag)[0];
    if (bokat) {
      const smyg = await v.gor('DELETE', `/api/bemanning/pass/${bokat.id}`, undefined, { fårMisslyckas: true });
      if (smyg.ok)
        v.notera('bokat pass togs bort',
          'Ett pass med bokningar gick att ta bort utan att någon avbokades', { pass: bokat.id });
      else if (smyg.status !== 409)
        v.notera('fel avslag', `Borttagning av bokat pass gav ${smyg.status}, väntade 409`, { pass: bokat.id });
    }

    // Och ett klockslag flyttas: helgen börjar en timme senare i januari.
    const flytta = v.db.prepare(
      `SELECT id FROM pass WHERE datum > ? ORDER BY datum LIMIT 1`).all(dag(d + 7))[0];
    if (flytta) {
      const fore = v.db.prepare('SELECT start, slut FROM pass WHERE id=?').get(flytta.id);
      const ut = await v.gor('PUT', `/api/bemanning/pass/${flytta.id}`, { start: '10:00', slut: '16:00' },
        { fårMisslyckas: true });
      // Den som lägger schemat läser varningen. Står någon nu på två pass
      // samtidigt flyttas passet tillbaka – det är vad en människa gör, och
      // utan det bygger simuleringen krockar den själv anmält.
      if (ut.ok && ut.data?.varning)
        await v.gor('PUT', `/api/bemanning/pass/${flytta.id}`, { start: fore.start, slut: fore.slut },
          { fårMisslyckas: true });
    }
  }

  // --- Påminnelsen går ut --------------------------------------------------
  // En gång i veckan. Brevet ska aldrig be någon ta ett pass hon inte får
  // ta – det provas i api-proven, men här provas att utskicket alls går
  // igenom med riktiga medlemmar och ett riktigt schema.
  if (d % 7 === 6) {
    v.somm('annika');
    const ut = await v.gor('POST', '/api/bemanning/utskick',
      { fran: dag(d + 1), till: dag(d + 21) }, { fårMisslyckas: true });
    // Noll mottagare är inte i sig fel: barnen och funktionskontona har
    // kvoten 0 och är undantagna med flit. Fyndet är när någon med en
    // riktig kvot står under den och ändå inte får brevet.
    if (ut.ok && ut.data?.antal === 0) {
      const lage = await v.gor('GET', '/api/bemanning/lage?alla=1');
      const under = (lage.data || []).filter((l) => !l.undantagen && l.kvar > 0);
      if (under.length)
        v.notera('utskick utan mottagare',
          `${under.length} medlemmar står under sin kvot men fick inget brev`,
          { exempel: under.slice(0, 3).map((l) => ({ namn: l.namn, kvar: l.kvar })) });
    }
  }

  // --- Kvoten följs upp ----------------------------------------------------
  // Listan är underlaget hela planeringen vilar på. En tom lista betyder
  // att ingen kvot räknas, och då är rättvisan en känsla.
  if (d % 7 === 6) {
    v.somm('annika');
    const lage = await v.gor('GET', '/api/bemanning/lage?alla=1');
    if (lage.ok && !(lage.data || []).length)
      v.notera('inget kvotläge', '/api/bemanning/lage?alla=1 gav en tom lista', {});
  }
}

/**
 * En medlem vars nivå kommer ur en tillträdesgrupp sköter schemat.
 *
 * Gruppen "Liftansvariga" i fröet har rollgolvet backansvarig. Fröets två
 * medlemmar i den är redan backansvariga, så gruppen bevisar ingenting
 * där – därför läggs en vanlig medlem in här, och sedan ska hon kunna
 * göra allt det som rollgolvet lovar.
 */
async function rollgolvetAdministrerar(v, d) {
  if (d !== 2) return;
  const grupp = v.db.prepare("SELECT id FROM behorighetsgrupp WHERE roll_golv='backansvarig' LIMIT 1").all()[0];
  if (!grupp) return;
  const hon = v.db.prepare("SELECT id FROM medlem WHERE anvandarnamn='sara'").all()[0];
  if (!hon) return;

  v.somm('jonas');   // anläggningsansvarig delar ut tillhörigheten
  const med = await v.gor('POST', `/api/tilltrade/grupper/${grupp.id}/medlemmar`,
    { medlem_id: hon.id }, { fårMisslyckas: true });
  if (!med.ok) {
    v.notera('rollgolv gick inte att dela ut',
      `${med.status} ${med.data?.fel ?? ''}`, { grupp: grupp.id, medlem: hon.id });
    return;
  }

  // Sara har rollen medlem och nivån backansvarig. Nu ska schemat lyda.
  v.somm('sara');
  // En position UTAN rollkrav. Med rollkrav blir avslaget rätt – det är
  // den inbokade som saknar rollen, inte Sara som saknar rätten att boka –
  // och fyndet hade pekat på fel sak.
  const pos = v.db.prepare(
    "SELECT id FROM position WHERE nyckel <> 'jour' AND kravs_roll IS NULL ORDER BY id LIMIT 1").all()[0];
  if (!pos) return;
  const lagt = await v.gor('POST', '/api/bemanning/pass', {
    dagar: [dag(d + 25)], positioner: [pos.id], start: '09:00', slut: '14:00', behov: 1, publicerad: true,
  }, { fårMisslyckas: true });
  if (!lagt.ok) {
    v.notera('rollgolvet räckte inte',
      `En medlem med rollgolvet backansvarig fick inte lägga ett pass: ${lagt.status} ${lagt.data?.fel ?? ''}`,
      { medlem: hon.id });
    return;
  }

  const nagon = v.db.prepare(
    "SELECT id FROM medlem WHERE aktiv=1 AND anvandarnamn='ingrid'").all()[0];
  if (nagon) {
    const bok = await v.gor('POST', `/api/bemanning/pass/${lagt.data.ids[0]}/boka`,
      { medlem_id: nagon.id }, { fårMisslyckas: true });
    if (!bok.ok)
      v.notera('rollgolvet räckte inte',
        `Tilldelning nekades trots rollgolv: ${bok.status} ${bok.data?.fel ?? ''}`, { medlem: hon.id });
    else {
      const narvaro = await v.gor('PUT', `/api/bemanning/bokningar/${bok.data.id}`,
        { status: 'narvarande' }, { fårMisslyckas: true });
      if (!narvaro.ok)
        v.notera('rollgolvet räckte inte',
          `Närvaro nekades trots rollgolv: ${narvaro.status} ${narvaro.data?.fel ?? ''}`, { medlem: hon.id });
    }
  }

  const alla = await v.gor('GET', '/api/bemanning/lage?alla=1', undefined, { fårMisslyckas: true });
  if (alla.ok && (alla.data || []).length <= 1)
    v.notera('rollgolvet räckte inte',
      'Hela kvotlistan var stängd för en medlem med rollgolvet backansvarig', { medlem: hon.id });
}

// ---------------------------------------------------------------------------
// Kassören och budgeten
// ---------------------------------------------------------------------------

/**
 * Kassörens eget arbete: lägga budget, läsa utfallet, fastställa.
 *
 * Det som provas är att jämförelsen håller ihop över en säsong av
 * verklig försäljning. Summorna i budgeten räknas ur budgetposterna och
 * utfallet ur verifikationsraderna, och de två vägarna ska aldrig glida
 * isär — en budget vars utfall inte stämmer med bokföringen är värre än
 * ingen budget, för då tror någon på fel siffra.
 */
async function kassoren(v, d, idag) {
  // Dag 3: budgeten läggs, efter föregående periods utfall.
  if (d === 3) {
    v.somm('kassor');
    const ar = Number(idag.slice(0, 4));
    const b = await v.gor('POST', '/api/budget', {
      beteckning: `${ar} (sim)`,
      fran: dag(-10), till: dag(350),
      efter: 'utfall',
    }, { fårMisslyckas: true });
    if (!b.ok) {
      v.notera('kassören fick inte lägga budget', `${b.status}: ${b.data?.fel ?? ''}`, {});
      return;
    }
    // En tom budget duger inte som provunderlag: lägg poster på de konton
    // simuleringen faktiskt omsätter något på.
    const konton = v.db.prepare(
      "SELECT nummer FROM konto WHERE slag IN ('intakt','kostnad') ORDER BY nummer").all();
    for (const k of konton) {
      if (b.data.poster.some((p) => p.konto === k.nummer)) continue;
      await v.gor('POST', `/api/budget/${b.data.id}/poster`, {
        konto: k.nummer, belopp_ore: 5000000,
      }, { fårMisslyckas: true });
    }
    const klar = await v.gor('POST', `/api/budget/${b.data.id}/faststall`, {}, { fårMisslyckas: true });
    if (!klar.ok)
      v.notera('budgeten gick inte att fastställa', `${klar.status}: ${klar.data?.fel ?? ''}`, {});
  }

  // Varje vecka: kassören läser utfallet. Summorna ska stämma mot
  // bokföringen, räknat på det andra hållet.
  if (d % 7 === 5 && d > 3) {
    v.somm('kassor');
    const lista = await v.gor('GET', '/api/budget', undefined, { fårMisslyckas: true });
    const vald = (lista.data?.budgetar || [])[0];
    if (!vald) return;
    const b = await v.gor('GET', `/api/budget/${vald.id}`, undefined, { fårMisslyckas: true });
    if (!b.ok) return;

    // Samma tal, läst direkt ur verifikationsraderna. Glider de isär är
    // det budgetens utfallsberäkning som har fel.
    const bok = v.db.prepare(
      `SELECT k.slag,
              sum(CASE WHEN k.slag='intakt' THEN r.kredit_ore - r.debet_ore
                       ELSE r.debet_ore - r.kredit_ore END) AS ore
         FROM verifikationsrad r
         JOIN verifikation vf ON vf.id = r.verifikation_id
         JOIN konto k ON k.nummer = r.konto
        WHERE vf.datum BETWEEN ? AND ? AND k.slag IN ('intakt','kostnad')
        GROUP BY k.slag`).all(b.data.fran, b.data.till);
    const ur = (slag) => bok.find((x) => x.slag === slag)?.ore ?? 0;
    if (b.data.summa.utfall_intakter_ore !== ur('intakt'))
      v.notera('budgetens intäkter stämmer inte med bokföringen',
        `budget säger ${b.data.summa.utfall_intakter_ore}, verifikationerna ${ur('intakt')}`, {});
    if (b.data.summa.utfall_kostnader_ore !== ur('kostnad'))
      v.notera('budgetens kostnader stämmer inte med bokföringen',
        `budget säger ${b.data.summa.utfall_kostnader_ore}, verifikationerna ${ur('kostnad')}`, {});

    // Och en fastställd budget ska inte gå att skriva om.
    const om = await v.gor('PUT', `/api/budget/${b.data.id}`, { beteckning: 'ändrad' },
      { fårMisslyckas: true });
    if (om.ok)
      v.notera('fastställd budget gick att ändra',
        'En fastställd budget är årsmötets beslut och ska inte skrivas om', { budget: b.data.id });
  }
}

// ---------------------------------------------------------------------------
// Medlemsavgifterna
// ---------------------------------------------------------------------------

/**
 * Kassörens vinterrutin, från taxa till indrivning.
 *
 * Hela poängen med modulen är att ersätta kalkylarket, så simuleringen
 * går samma väg: lägg taxan, torrkör, debitera, bocka av betalningar
 * efter hand, påminn dem som glömt. Det som kontrolleras är inte att
 * knapparna svarar utan att siffrorna hänger ihop – att utestående
 * minskar med exakt det som bokförs, och att ingen debiteras två gånger.
 */
async function avgifterna(v, d, idag) {
  // Verksamhetsåret, inte kalenderåret: 1 januari ligger mitt i säsongen
  // 2026/27. Räknades den ur kalenderåret bytte säsongen namn vid nyår,
  // och halva indrivningen hamnade under en beteckning ingen debiterat.
  const [ar0, manad] = idag.split('-').map(Number);
  const ar = manad >= 7 ? ar0 : ar0 - 1;
  const SASONG = `${ar}/${String(ar + 1).slice(2)} (sim)`;

  // Dag 5: taxan beslutas.
  if (d === 5) {
    v.somm('kassor');
    for (const t of [
      { kategori: 'aktiv', belopp_ore: 45000, benamning: 'Aktiv vuxen' },
      { kategori: 'aktiv', belopp_ore: 25000, max_alder: 20, benamning: 'Aktiv ungdom' },
      { kategori: 'stod', belopp_ore: 20000 },
      { kategori: 'heders', belopp_ore: 0 },
      { kategori: 'ledare', belopp_ore: 0 },
    ]) {
      const r = await v.gor('POST', '/api/avgifter/taxa',
        { sasong: SASONG, forfallodag: dag(20), ...t }, { fårMisslyckas: true });
      if (!r.ok && r.status !== 409)
        v.notera('taxan gick inte att lägga', `${r.status}: ${r.data?.fel ?? ''}`, t);
    }
  }

  // Dag 7: torrkörning, sedan skarp debitering. Siffrorna ska vara
  // desamma – en torrkörning som ljuger är värre än ingen alls.
  if (d === 7) {
    v.somm('kassor');
    const prov = await v.gor('POST', '/api/avgifter/debitera', { sasong: SASONG },
      { fårMisslyckas: true });
    if (!prov.ok) {
      v.notera('torrkörningen av debiteringen föll', `${prov.status}: ${prov.data?.fel ?? ''}`, {});
      return;
    }
    if (prov.data.skrivet)
      v.notera('torrkörningen skrev på riktigt',
        'En förhandsvisning som debiterar är ingen förhandsvisning', {});

    const skarpt = await v.gor('POST', '/api/avgifter/debitera',
      { sasong: SASONG, torrkor: false }, { fårMisslyckas: true });
    if (!skarpt.ok) {
      v.notera('debiteringen föll', `${skarpt.status}: ${skarpt.data?.fel ?? ''}`, {});
      return;
    }
    if (skarpt.data.antal !== prov.data.nya.length)
      v.notera('torrkörningen stämde inte med debiteringen',
        `provet sa ${prov.data.nya.length}, debiteringen gjorde ${skarpt.data.antal}`, {});
    if (skarpt.data.summa_ore !== prov.data.summa_ore)
      v.notera('torrkörningens summa stämde inte',
        `provet sa ${prov.data.summa_ore}, debiteringen ${skarpt.data.summa_ore}`, {});

    // En omkörning direkt efteråt ska inte skapa något nytt.
    const om = await v.gor('POST', '/api/avgifter/debitera',
      { sasong: SASONG, torrkor: false }, { fårMisslyckas: true });
    if (om.ok && om.data.antal)
      v.notera('omkörningen debiterade om medlemmar',
        `${om.data.antal} fordringar skapades en gång till`, {});
  }

  // Varannan dag efter debiteringen: några betalar.
  if (d > 7 && d % 2 === 0) {
    v.somm('kassor');
    const lista = await v.gor('GET', `/api/avgifter?sasong=${encodeURIComponent(SASONG)}`,
      undefined, { fårMisslyckas: true });
    if (!lista.ok) {
      v.notera('avgiftslistan gick inte att läsa', `${lista.status}: ${lista.data?.fel ?? ''}`, {});
      return;
    }
    const obetalda = lista.data.avgifter.filter((a) => a.status === 'obetald');
    const fore = lista.data.lage;

    for (const a of obetalda.slice(0, 3)) {
      const r = await v.gor('POST', `/api/avgifter/${a.id}/betald`,
        { betalsatt: slump() < 0.7 ? 'swish' : 'kort' }, { fårMisslyckas: true });
      if (!r.ok) {
        // 409 på dubblett är rätt svar och inget fynd.
        if (r.status !== 409)
          v.notera('betalningen gick inte att bokföra', `${r.status}: ${r.data?.fel ?? ''}`,
            { avgift: a.id });
        continue;
      }
      if (!r.data.verifikation?.id)
        v.notera('betalningen bokfördes inte', 'avgiften markerades betald utan verifikation',
          { avgift: a.id });
      // Utestående ska minska med exakt beloppet, inte med något annat.
      const vantat = fore.utestaende_ore - a.belopp_ore;
      if (r.data.lage.utestaende_ore !== vantat)
        v.notera('utestående rörde sig fel',
          `väntade ${vantat}, fick ${r.data.lage.utestaende_ore}`, { avgift: a.id });
      fore.utestaende_ore = r.data.lage.utestaende_ore;
    }
  }

  // Efter förfallodagen: påminnelser. Räknaren ska aldrig gå över taket.
  if (d > 22 && d % 5 === 0) {
    v.somm('kassor');
    const r = await v.gor('POST', '/api/avgifter/paminnelse', { sasong: SASONG },
      { fårMisslyckas: true });
    if (!r.ok) {
      v.notera('påminnelsen föll', `${r.status}: ${r.data?.fel ?? ''}`, {});
      return;
    }
    const over = v.db.prepare(
      'SELECT count(*) AS n FROM medlemsavgift WHERE sasong=? AND paminnelser > 3').get(SASONG);
    if (over.n)
      v.notera('någon fick fler påminnelser än taket',
        `${over.n} avgifter har mer än tre påminnelser`, {});
  }
}

// ---------------------------------------------------------------------------
// Årshjulet
// ---------------------------------------------------------------------------

/**
 * Ordföranden läser årshjulet och kvitterar det som hör henne till.
 *
 * Det som kontrolleras är att hjulet inte ljuger åt något håll: att en
 * härledd punkt verkligen har täckning i registren, att en kvittering
 * håller över en omläsning, och att ingen kan bocka av någon annans
 * arbete.
 */
async function arshjulet(v, d) {
  if (d % 9 !== 4) return;
  v.somm('ordforande');
  const r = await v.gor('GET', '/api/arshjul', undefined, { fårMisslyckas: true });
  if (!r.ok) {
    v.notera('årshjulet gick inte att läsa', `${r.status}: ${r.data?.fel ?? ''}`, {});
    return;
  }

  // En härledd punkt ska bära sitt belägg. "Klar" utan skäl är ett
  // påstående ingen kan granska.
  for (const p of r.data.punkter)
    if (p.harledd && !p.bevis)
      v.notera('en härledd punkt saknar belägg', p.rubrik, { punkt: p.nyckel });

  // Och "nu" ska bara innehålla det som faktiskt brinner.
  for (const p of r.data.nu)
    if (!p.forsenad && !p.snart)
      v.notera('en lugn punkt låg i "nu"', p.rubrik, { punkt: p.nyckel });

  const min = r.data.punkter.find((p) => p.far_kvittera && !p.avslutad);
  if (min) {
    const k = await v.gor('PUT', `/api/arshjul/${min.id}`, { status: 'klar' },
      { fårMisslyckas: true });
    if (!k.ok) {
      v.notera('ordföranden fick inte kvittera sin egen punkt',
        `${k.status}: ${k.data?.fel ?? ''}`, { punkt: min.nyckel });
    } else {
      const om = await v.gor('GET', '/api/arshjul', undefined, { fårMisslyckas: true });
      const efter = om.data?.punkter?.find((p) => p.id === min.id);
      if (efter && efter.status !== 'klar')
        v.notera('kvitteringen höll inte över en omläsning',
          `${min.rubrik} står som ${efter.status}`, { punkt: min.nyckel });
    }
  }

  // En vanlig medlem ska inte kunna bocka av föreningens arbete.
  const annans = r.data.punkter.find((p) => !p.far_kvittera);
  if (annans) {
    const nej = await v.gor('PUT', `/api/arshjul/${annans.id}`, { status: 'klar' },
      { fårMisslyckas: true });
    if (nej.ok)
      v.notera('ordföranden kvitterade en punkt hon inte äger', annans.rubrik,
        { punkt: annans.nyckel });
  }
}

// ---------------------------------------------------------------------------
// Styrelsen
// ---------------------------------------------------------------------------

/**
 * En månadscykel av styrelsearbete.
 *
 * Mötet läggs upp, dagordningen fylls på med det som kommit upp i
 * ärendelistan, kallelsen går ut i tid, mötet hålls, besluten skrivs in,
 * protokollet justeras, och de ansvariga bockar av det de gjort. Det är
 * samma runda varje månad i varje förening som finns, och den är helt
 * manuell överallt.
 *
 * Vad som provas, utöver att inget kastar:
 *
 *   - att kallelsefristen larmar innan den passerat och inte efter
 *   - att ett justerat protokoll inte går att skriva om
 *   - att ett beslut utan ansvarig inte tyst försvinner
 *   - att den ansvarige själv kan följa upp, utan att gå via sekreteraren
 */
/**
 * Snöplaneringen: prognosfönster → pass → förfrågan → ja eller nej.
 *
 * Kedjan görs i steg med flit, och stegen är lätta att få att glida isär:
 * en skickad fråga är inte bemanning, och ett ja som krockar med ett annat
 * pass är inget ja alls. Hela grenen var osimulerad – fönstren lades aldrig,
 * förfrågningarna skickades aldrig, och ingen svarade på dem. Då provades
 * varken kandidatordningen, omgångarna eller invarianten om att en
 * accepterad förfrågan ska ha en bokning bakom sig.
 */
async function snoplaneringen(v, d, idag, p) {
  // --- Säsongens besked, en gång i början ---------------------------------
  if (d === 1) {
    const niva = { tobias: 'garna', per: 'garna', medlem: 'kanske', sara: 'kanske', ingrid: 'vid_brist', emma: 'nej' };
    for (const [who, n] of Object.entries(niva)) {
      v.somm(who);
      await v.gor('PUT', '/api/snoplan/tillganglighet', {
        niva: n,
        nattpass: n === 'garna' ? 1 : 0,
        helger: 1,
        max_pass: n === 'vid_brist' ? 3 : null,
      }, { fårMisslyckas: true });
    }
    v.notera('snöplan: säsongens besked', `${Object.keys(niva).length} svarade`);
  }

  // --- Ett fönster läggs och bemannas -------------------------------------
  // Vardagar, när ingen är i backen. Var sjätte dag räcker: fönstren ska
  // hinna bemannas och besvaras innan nästa kommer.
  if (!p.oppet && d % 6 === 2) {
    v.somm('jonas');
    const snopos = v.db.prepare("SELECT id FROM position WHERE nyckel='snolaggning'").get();
    if (!snopos) return;
    // Natten om tre dygn: kallast då, och långt nog bort att hinna fråga.
    const natt = dag(d + 3);
    const f = await v.gor('POST', '/api/snoplan/fonster', {
      fran: `${natt} 20:00`,
      till: `${dag(d + 4)} 08:00`,
      lagsta_wetbulb: -(4 + Math.floor(slump() * 6)),
      kalla: 'manuell',
      anteckning: 'Lagd i simuleringen',
    }, { fårMisslyckas: true });
    if (!f.ok) return;
    const id = f.data.fonster.id;

    // Förslaget först: hur passen skulle se ut, innan något skrivs.
    const forslag = await v.gor('POST', `/api/snoplan/fonster/${id}/forslag`,
      { passlangd: 6, behov: 2, position_id: snopos.id }, { fårMisslyckas: true });
    if (forslag.ok && !forslag.data.pass?.length)
      v.notera('snöplan: fönster utan pass', `${natt} gav noll pass ur tolv timmar`, forslag.data);

    const bemannat = await v.gor('POST', `/api/snoplan/fonster/${id}/bemanna`,
      { position_id: snopos.id, passlangd: 6, behov: 2 }, { fårMisslyckas: true });
    if (!bemannat.ok) return;
    v.notera('snöplan: fönster bemannat',
      `${bemannat.data.skapade.length} pass, ${bemannat.data.hoppade.length} fanns redan`);

    // Frågan går ut på det första passet. Omgång 1 är de som vill gärna.
    for (const pass of bemannat.data.skapade.slice(0, 2)) {
      const fraga = await v.gor('POST', `/api/snoplan/pass/${pass.id}/forfragan`,
        { omgang: 1 }, { fårMisslyckas: true });
      // "Ingen kvar att fråga" är ett riktigt svar och ingen bugg: alla kan
      // redan stå på något. Det som vore en bugg är ett 500.
      if (!fraga.ok && fraga.status >= 500)
        v.notera('snöplan: förfrågan sprack', `pass ${pass.id} gav ${fraga.status}`, fraga.data);
    }
  }

  // --- Folk svarar --------------------------------------------------------
  // Alla som kan få en fråga måste också kunna svara på den. Kandidat-
  // ordningen sätter den som gjort minst i säsongen först, så listan här
  // ska vara hela gänget – inte bara de flitiga.
  for (const who of ['stefan', 'johan', 'tobias', 'per', 'annika', 'mikael', 'lotta', 'karin', 'medlem', 'sara', 'ingrid']) {
    v.somm(who);
    const mina = await v.gor('GET', '/api/snoplan/mina-forfragningar', undefined, { fårMisslyckas: true });
    if (!mina.ok) continue;
    const oppna = (mina.data.forfragningar || mina.data || []).filter((f) => f.status === 'skickad');
    for (const f of oppna) {
      // Den som sagt "vill gärna" svarar oftast ja. Den som är reserv
      // tvekar. Ett nej är lika viktigt att simulera som ett ja: det är
      // andra omgången som avgör om planeringen håller.
      const ja = ibland(['tobias', 'per', 'stefan', 'annika'].includes(who) ? 0.85 : 0.5);
      const r = await v.gor('POST', `/api/snoplan/forfragningar/${f.id}/svar`,
        { ja, kommentar: ja ? null : 'Kan inte den natten' }, { fårMisslyckas: true });
      // Ett ja som kom för sent dras tillbaka med flit – passet hann bli
      // fullt. Det är inte en bugg, men det ska synas i körningen.
      if (r.ok && ja && r.data.forfragan.status === 'aterkallad')
        v.notera('snöplan: ja kom för sent',
          `${who} svarade ja på pass ${f.pass_id} men platsen var tagen`);
      // I skrivögonblicket ska ett ja alltid ha blivit en bokning. Senare
      // kan den tas bort av den som lägger schemat, så kontrollen görs här
      // och inte som en invariant över databasen.
      //
      // Svaret bär passets läge, och det läses i stället för databasen:
      // läskopplingen hit är en egen WAL-läsare och såg ibland sekunden
      // före, vilket gav falska fynd på bokningar som fanns.
      if (
        r.ok && ja && r.data.forfragan.status === 'accepterad'
        && !(r.data.pass?.bemanning || []).some((b) => b.medlem_id === r.data.forfragan.medlem_id)
      )
        v.notera('snöplan: ja utan bokning',
          `${who} sa ja till pass ${f.pass_id} men står inte i passets bemanning`, r.data);
    }
  }

  // --- Andra omgången, för det som fortfarande saknas ---------------------
  if (!p.oppet && d % 6 === 4) {
    v.somm('annika');
    const brist = await v.gor('GET', '/api/snoplan/underskott', undefined, { fårMisslyckas: true });
    if (!brist.ok) return;
    const luckor = (brist.data.pass || brist.data || []).filter((x) => x.saknas > 0).slice(0, 2);
    for (const l of luckor)
      await v.gor('POST', `/api/snoplan/pass/${l.id}/forfragan`, { omgang: 2 }, { fårMisslyckas: true });
  }
}

/**
 * Uthyrningen: avtal, utlämning och retur.
 *
 * Utrustning som är ute men inte återlämnad är klubbens pengar som står
 * hemma hos någon. Grenen var osimulerad, så varken förseningarna eller
 * bokföringen av hyran provades över en hel säsong.
 */
/**
 * Snöronden: talet in, siffrorna ut.
 *
 * Modulen med appens mest finlirade tolkning hade ingen tråd alls. Den
 * provas här på det som faktiskt sägs ute i backen, och särskilt på
 * snödjupet: att det läses, att det hamnar i mätningen, och att det ALDRIG
 * kopieras från förra ronden – trycken står kvar för att maskinen står
 * ställd likadant, men djupet är det man lägger snö för att ändra.
 */
/**
 * Snöpasset: börjar på kvällen, slutar i gryningen.
 *
 * Säsongen hade ett enda snöpass, det som fröet lade – och ingen avslutade
 * det. Efter sextiofem dygn stod det fortfarande "snöpass pågår" på
 * översikten, och rapporten räknade ett pass på hela vintern. En förening
 * som kör snö tre nätter i veckan har ett pass per natt.
 *
 * Passet läggs kvällen före en morgon med snörond, så att rondens
 * mätningar hamnar i ett pass som pågår.
 */
async function snopassetBorjar(v, d, idag) {
  const imorgon = profilFor(d + 1);
  if (imorgon.oppet || (d + 1) % 3 !== 1) return;
  const pagar = (await v.gor('GET', '/api/sno/pass', undefined, { fårMisslyckas: true })) || [];
  if (Array.isArray(pagar) && pagar.some((x) => x.status === 'pagar')) return;
  v.somm(valj(v.med('anlaggning', ['per', 'jonas', 'tobias'])) ?? 'jonas');
  const r = await v.gor('POST', '/api/sno/pass', {
    start: `${idag} 21:30`,
    anteckning: valj(['Kyla i natt. Lansarna i stora backen först.', 'Kör fläktarna nere vid liften.',
      'Bra våttemperatur. Alla lansar som går.', 'Påbättring inför helgen.']),
  }, { fårMisslyckas: true });
  if (r?.id) v.notera('snöpass: startat', `#${r.id}`);
}

async function snopassetSlutar(v) {
  const alla = (await v.gor('GET', '/api/sno/pass', undefined, { fårMisslyckas: true })) || [];
  if (!Array.isArray(alla)) return;
  for (const x of alla.filter((y) => y.status === 'pagar')) {
    v.somm('jonas');
    await v.gor('PUT', `/api/sno/pass/${x.id}`, { status: 'avslutat' }, { fårMisslyckas: true });
    v.notera('snöpass: avslutat', `#${x.id}`);
  }
}

async function snoronden(v, d, idag, p) {
  if (p.oppet || d % 3 !== 1) return;
  v.somm('jonas');

  // Djupet växer genom säsongen, ungefär som snö gör.
  const djup = 30 + d + Math.floor(slump() * 6);
  const temp = -(3 + Math.floor(slump() * 7));
  const fukt = 55 + Math.floor(slump() * 35);
  const talat = `Minus ${temp * -1} grader, ${fukt} procent fukt, 36 bar vatten `
    + `och 7 bar luft. Snödjupet är ${djup} centimeter vid lansen.`;

  const r = await v.gor('POST', '/api/snorond/tal', { text: talat, kalla: 'mobil' },
    { fårMisslyckas: true });
  if (!r.ok) return;
  const f = r.data.rond?.forslag;
  if (f?.varden?.snodjup !== djup)
    v.notera('snörond: snödjupet lästes inte',
      `sa ${djup} cm, utkastet bär ${f?.varden?.snodjup}`, f?.varden);
  if (r.data.rond?.matning_id != null)
    v.notera('snörond: mätning före bekräftelse',
      `ronden ${r.data.rond.id} bar en mätning redan i utkastet`, r.data.rond);

  const b = await v.gor('POST', `/api/snorond/${r.data.rond.id}/bekrafta`,
    { varden: f.varden, snoplats_id: 1 }, { fårMisslyckas: true });
  if (!b.ok) return;
  // Svarets egen mätning, inte databasen: läskopplingen ser i WAL-läge
  // ibland sekunden före skrivningen.
  if (b.data.matning?.snodjup !== djup)
    v.notera('snörond: snödjupet nådde inte mätningen',
      `${djup} cm sades, ${b.data.matning?.snodjup} sparades`, b.data.matning);

  // --- "Inga avvikelser": trycken följer med, djupet gör det inte --------
  if (d % 9 === 1) {
    const utan = await v.gor('POST', '/api/snorond/tal',
      { text: 'Inga avvikelser, minus 5 grader och 70 procent.' }, { fårMisslyckas: true });
    if (!utan.ok) return;
    const uf = utan.data.rond?.forslag;
    if (uf?.varden?.snodjup != null)
      v.notera('snörond: snödjupet kopierades',
        `förra rondens ${uf.varden.snodjup} cm följde med in i en rond ingen mätt djupet i`,
        { kopierade: uf.kopierade, varden: uf.varden });
    if (uf?.kopierade?.includes('snodjup'))
      v.notera('snörond: snödjupet står som kopierat',
        'djupet räknades som ett driftvärde', uf.kopierade);
  }

  // --- Ett orimligt djup blir en fråga, inte ett värde -------------------
  if (d % 14 === 1) {
    const fel_ = await v.gor('POST', '/api/snorond/tolka',
      { text: 'Snödjupet är 900 centimeter vid starten.' }, { fårMisslyckas: true });
    if (fel_.ok && fel_.data.forslag?.varden?.snodjup != null)
      v.notera('snörond: orimligt djup blev ett värde',
        `900 cm togs emot som ${fel_.data.forslag.varden.snodjup}`, fel_.data.forslag.varden);
  }
}

async function uthyrningen(v, d, idag, p) {
  // Prislistan är grupperad: en post per utrustning och åldersgrupp, med
  // tiderna under sig. Priset man hyr på är `tider[n].id`.
  if (p.oppet) {
    const lista = await v.gor('GET', '/api/uthyrning/prislista', undefined, { fårMisslyckas: true });
    const priser = (lista.data?.grupper || []).flatMap((g) => g.tider || []);
    if (!priser.length) {
      v.notera('uthyrning: tom prislista', 'inget går att hyra', lista.data);
      return;
    }
    // Ett par avtal per öppen dag. Både dagshyror och längre – det är de
    // långa som hinner bli försenade.
    for (let i = 0; i < 1 + Math.floor(slump() * 2); i++) {
      v.somm(valj(['karin', 'helena']));
      const avtal = await v.gor('POST', '/api/uthyrning/avtal', {
        namn: valj(['Gäst Gästsson', 'Familjen Ek', 'Lina Berg', 'Tomas Vik']),
        mobil: '0700000000',
        betalsatt: valj(['swish', 'kort', 'kontant']),
        rader: [{ hyrespris_id: valj(priser).id, antal: 1 + Math.floor(slump() * 2) }],
      }, { fårMisslyckas: true });
      if (!avtal.ok) continue;
      const id = avtal.data.id;
      // SMS stängs av: simuleringen ska inte låtsas skicka något.
      // Returdatumet.
      //
      // Simuleringens dagar räknas framåt från i dag, medan servern räknar
      // försening mot sin riktiga klocka. En hyra med returdatum i
      // simuleringens framtid kan därför aldrig bli försenad, hur länge den
      // än ligger kvar. För att grenen ska provas alls sätts var tionde
      // hyra till ett datum som redan passerat på riktigt – det är den
      // utrustning som stod kvar sedan före säsongen.
      const senast = ibland(0.1) ? dag(-(2 + Math.floor(slump() * 10))) : idag;
      const ute = await v.gor('POST', `/api/uthyrning/avtal/${id}/utlamning`,
        { sms: false, retur_senast: senast }, { fårMisslyckas: true });
      if (!ute.ok) continue;
      // De flesta kommer tillbaka samma dag. Några gör det inte, och det är
      // de som ska synas i kassans lista över försenade.
      if (ibland(0.75))
        await v.gor('POST', `/api/uthyrning/avtal/${id}/retur`, {}, { fårMisslyckas: true });
    }
  }

  // Det som blivit kvar hos någon lämnas tillbaka dagen eller dagarna efter.
  // Förut var det här en halv chans om dagen på högst två avtal, och då
  // växte högen: efter säsongen stod tjugosex hyror som försenade, den
  // äldsta i åttiosju dagar. En uthyrning ringer efter sina skidor.
  {
    v.somm('karin');
    // Bara det som faktiskt skulle ha kommit tillbaka. En veckohyra som
    // lämnas igen dagen efter provar varken förseningen eller brickan –
    // och det var precis vad som hände innan den här raden fanns.
    const kvar = v.db.prepare(
      `SELECT id FROM hyresavtal
        WHERE status IN ('ute','forsenad')
          AND (retur_senast IS NULL OR substr(retur_senast, 1, 10) <= ?)
        ORDER BY utlamnad_tid LIMIT 6`).all(idag);
    for (const a of kvar)
      if (ibland(0.8)) await v.gor('POST', `/api/uthyrning/avtal/${a.id}/retur`, {}, { fårMisslyckas: true });
  }

  // Personalen tittar igenom det som är ute. Listan ska gå att läsa varje
  // dag utan att spricka – den är uthyrningens enda överblick.
  if (d % 4 === 0) {
    v.somm('helena');
    const kassa = await v.gor('GET', '/api/uthyrning/kassa', undefined, { fårMisslyckas: true });
    if (kassa.ok) {
      const ute = (kassa.data.ute || []).filter((a) => a.status === 'ute');
      if (ute.length > 12)
        v.notera('uthyrning: mycket ute', `${ute.length} avtal är ute samtidigt`, { antal: ute.length });
    }
  }
}

// ---------------------------------------------------------------------------
// Anläggningsunderhållet
// ---------------------------------------------------------------------------

/**
 * Jonas sköter maskinerna.
 *
 * Förebyggande underhåll är det som avgör om liften går i februari, och det
 * enda i hela plattformen där en försutten vecka kostar en hel säsong. Här
 * körs hela varvet: årshjulet läses, det som förfallit planeras in, arbetet
 * utförs med drifttimmar och kostnad, reservdelar tas ut ur hyllan, och
 * en kritisk åtgärd prövas mot spärren som kräver ett skäl för att ställas in.
 *
 * Tre regler prövas med flit:
 *
 *   1. En utförd åtgärd ska flytta fram planen – annars förfaller den igen
 *      i morgon och listan blir en lögn.
 *   2. Kritiskt underhåll ska inte gå att ställa in utan motivering.
 *   3. Ett uttag ur reservdelshyllan ska sänka saldot, inte bara logga.
 */
async function underhallet(v, d, idag, p) {
  v.somm('jonas');

  // Varje måndag: vad förfaller den närmaste tiden?
  if (d % 7 === 1) {
    const hjul = await v.gor('GET', '/api/underhall/arshjul', undefined, { fårMisslyckas: true });
    if (hjul.ok) {
      // Svaret bär både `hjul` (månader med poster under sig) och `poster`,
      // den platta listan. Den platta räcker för att se eftersläpningen.
      const forfallna = (hjul.data.poster || []).filter((x) => x.datum && x.datum <= idag);
      if (forfallna.length > 8)
        v.notera('underhåll: eftersläpning',
          `${forfallna.length} planer har passerat sitt datum`, { antal: forfallna.length });
    }
  }

  // Det som förfallit planeras in som en åtgärd.
  if (d % 3 === 0) {
    const planer = await v.gor('GET', '/api/underhall/planer', undefined, { fårMisslyckas: true });
    // `nasta` är en datumsträng; `forfall` är objektet bakom den.
    const forfallna = (planer.data?.planer || [])
      .filter((pl) => pl.status === 'godkand' && pl.nasta && pl.nasta <= dag(d + 7));
    for (const pl of forfallna.slice(0, 2)) {
      const finns = v.db.prepare(
        "SELECT id FROM serviceatgard WHERE serviceplan_id=? AND status IN ('planerad','pagar')").get(pl.id);
      if (finns) continue;
      await v.gor('POST', '/api/underhall/atgarder', {
        serviceplan_id: pl.id,
        planerad: pl.nasta < idag ? idag : pl.nasta,
      }, { fårMisslyckas: true });
    }
  }

  // Och det som är planerat utförs – eller ställs in.
  const attGora = v.db.prepare(
    `SELECT a.id, a.serviceplan_id, a.utrustning_id, a.namn, p2.kritisk, p2.intervalltyp
       FROM serviceatgard a LEFT JOIN serviceplan p2 ON p2.id=a.serviceplan_id
      WHERE a.status='planerad' AND a.planerad <= ? ORDER BY a.planerad LIMIT 2`).all(idag);

  for (const a of attGora) {
    // En kritisk åtgärd ställs aldrig in utan skäl – men simuleringen
    // prövar med flit att göra det, för spärren är hela poängen.
    if (a.kritisk && ibland(0.15)) {
      const utan = await v.gor('POST', `/api/underhall/atgarder/${a.id}/installd`, {},
        { fårMisslyckas: true });
      if (utan.ok)
        v.notera('underhåll: kritiskt inställt utan skäl',
          `${a.namn} ställdes in utan motivering`, utan.data);
      continue;
    }
    if (!a.kritisk && ibland(0.1)) {
      await v.gor('POST', `/api/underhall/atgarder/${a.id}/installd`,
        { anteckning: 'Skjuts till vårservicen' }, { fårMisslyckas: true });
      continue;
    }

    // Drifttimmarna räknas upp: det är de som styr nästa förfall för de
    // planer som mäts i drifttimmar, och utan påfyllning förfaller de aldrig.
    const u = a.utrustning_id
      ? v.db.prepare('SELECT drifttimmar FROM utrustning WHERE id=?').get(a.utrustning_id)
      : null;
    const timmar = u ? Math.round(((u.drifttimmar || 0) + 20 + slump() * 60) * 10) / 10 : undefined;

    // Planen läses över API:t, inte ur `v.db`: läskopplingen ser i WAL-läge
    // ibland sekunden före skrivningen, och det är provets fel och inte
    // appens. Samma väg före och efter, så jämförelsen är rättvis.
    const planen = async () => {
      if (!a.serviceplan_id) return null;
      const r = await v.gor('GET', '/api/underhall/planer', undefined, { fårMisslyckas: true, tyst: true });
      return (r.data?.planer || []).find((p) => p.id === a.serviceplan_id) ?? null;
    };
    const fore = await planen();

    const gjort = await v.gor('POST', `/api/underhall/atgarder/${a.id}/utford`, {
      utford: idag,
      arbetstimmar: Math.round((0.5 + slump() * 4) * 10) / 10,
      kostnad_ore: Math.floor(slump() * 400000),
      drifttimmar: timmar,
      anteckning: valj(['Allt rent', 'Bytte filter', 'Smörjde lager', 'Justerade remmen']),
    }, { fårMisslyckas: true });

    if (gjort.ok && a.serviceplan_id) {
      const efter = await planen();
      // Står planen stilla med flit säger rutten det själv: en service som
      // bokförs bakåt i tiden får inte dra tillbaka nästa förfall, och då
      // kommer en varning i svaret. Det är avsett och inget fynd.
      if (efter && efter.senast_utford === fore?.senast_utford && !gjort.data?.varning)
        v.notera('underhåll: planen flyttades inte fram',
          `${a.namn} utfördes men planen står kvar på ${efter.senast_utford}`,
          { plan: a.serviceplan_id, fore: fore?.senast_utford, efter: efter.senast_utford });
    }

    // En utförd åtgärd ska inte gå att utföra igen.
    const igen = await v.gor('POST', `/api/underhall/atgarder/${a.id}/utford`, { utford: idag },
      { fårMisslyckas: true });
    if (igen.ok)
      v.notera('underhåll: dubbelt utförd',
        `${a.namn} gick att rapportera utförd två gånger`, igen.data);
  }

  // Reservdelshyllan: ett uttag ska sänka saldot.
  if (ibland(0.25)) {
    const delar = await v.gor('GET', '/api/underhall/reservdelar', undefined, { fårMisslyckas: true });
    // Saldokolumnen heter `lager`. `antal` är uttagets storlek, inte hyllans.
    const med = (delar.data?.reservdelar || []).filter((r) => (r.lager ?? 0) > 0);
    if (med.length) {
      const r = valj(med);
      const ut = await v.gor('POST', `/api/underhall/reservdelar/${r.id}/uttag`,
        { antal: 1, anteckning: 'Till service' }, { fårMisslyckas: true });
      if (ut.ok) {
        // Svarets egen rad, inte databasen. `v.db` är en annan koppling och
        // ser i WAL-läge ibland sekunden före skrivningen – den läsningen
        // larmade om ett uttag som hade gått igenom, och det är provet som
        // hade fel. Det här är dessutom det värde klienten faktiskt visar.
        const efter = ut.data?.reservdel?.lager;
        if (efter === undefined)
          v.notera('underhåll: uttaget svarade utan reservdel',
            `${r.namn}: inget reservdel-fält i svaret`, ut.data);
        else if (efter >= r.lager)
          v.notera('underhåll: uttaget sänkte inte saldot',
            `${r.namn}: ${r.lager} före, ${efter} efter`, { fore: r.lager, efter });
      }
    }
  }

  // Högbelastning: service ska inte planeras mitt i sportlovet. Perioden
  // läggs en gång, och sedan läses samordningen för att se att den hörsammas.
  if (d === 5) {
    await v.gor('POST', '/api/underhall/perioder', {
      namn: 'Sportlovet', fran: dag(40), till: dag(48),
      anteckning: 'Full drift, inget planerat underhåll',
    }, { fårMisslyckas: true });
  }

  // Kostnaderna ska gå att läsa – de är underlaget för nästa års budget.
  if (d % 14 === 0)
    await v.gor('GET', '/api/underhall/kostnader', undefined, { fårMisslyckas: true });
}

// ---------------------------------------------------------------------------
// Träningen
// ---------------------------------------------------------------------------

/**
 * Tränaren och barnen.
 *
 * Träningen är det klubben finns för, och den enda modulen där samma person
 * förekommer vecka efter vecka. Närvaron är dessutom underlaget för
 * kommunens aktivitetsstöd, så en närvaro som inte räknas är pengar klubben
 * inte får.
 *
 * Två regler prövas:
 *
 *   1. Närvaron på ett tillfälle ska gå att ändra utan att dubbleras.
 *   2. Stödunderlaget ska räkna samma närvaro som tillfället visar.
 */
async function traningen(v, d, idag, p) {
  v.somm('tranare');

  // Säsongens träningsfönster läggs ut dag 1 och gäller tre månader fram.
  // Fröets tillfällen ligger alla bakåt i tiden, så utan det här steget
  // fanns det ingenting att pricka av någon dag i simuleringen.
  if (d === 1) {
    for (const grupp of [2, 3, 4, 5]) {
      await v.gor('POST', '/api/traning/tillfallen/serie', {
        grupp_id: grupp,
        fran: dag(1), till: dag(90),
        veckodagar: [1, 3],
        start: '17:30', slut: '19:00',
        plats: 'Vårdkasbacken',
      }, { fårMisslyckas: true });
    }
    return;
  }

  // Träningen går på vardagskvällar, inte på helgen.
  //
  // `p.oppet` betyder att backen är öppen för allmänheten, och den står
  // bara på lördag och söndag. Klubbträningen ligger tisdag och torsdag
  // 17:30 med liften igång för medlemmarna – alltså precis de dagar då
  // `oppet` är falskt. Första versionen stod `if (!p.oppet) return` här,
  // och då prickades inte ett enda av simuleringens hundra tillfällen av.

  // Rutten svarar med en naken array, inte ett objekt.
  const lista = await v.gor('GET', `/api/traning/tillfallen?fran=${idag}&till=${idag}`,
    undefined, { fårMisslyckas: true });
  const dagens = Array.isArray(lista.data) ? lista.data : [];
  if (!dagens.length) return;

  // Alla gruppers tillfällen prickas av, inte två av fyra. Aktivitetsstödet
  // räknar per grupp, och en grupp som aldrig prickas av syns inte i det.
  for (const t of dagens) {
    const ett = await v.gor('GET', `/api/traning/tillfallen/${t.id}`, undefined, { fårMisslyckas: true });
    // Gruppens medlemmar är redan förifyllda som obockade när tillfället
    // skapades – tränaren ska bara pricka av.
    const forifyllda = ett.data?.deltagare || [];
    if (!forifyllda.length) {
      v.notera('träning: ingen att pricka av',
        `tillfälle ${t.id} (${t.grupp || 'utan grupp'}) har inga förifyllda deltagare`, ett.data);
      continue;
    }

    // Ungefär fyra av fem kommer. Resten är sjuka eller har prov.
    const narvaro = forifyllda.map((m) => ({
      medlem_id: m.medlem_id,
      roll: m.roll,
      narvarande: ibland(0.8),
    }));
    const satt = await v.gor('PUT', `/api/traning/tillfallen/${t.id}/narvaro`, { narvaro },
      { fårMisslyckas: true });
    if (!satt.ok) continue;

    const bockade = narvaro.filter((n) => n.narvarande).length;
    const visade = (satt.data.deltagare || []).filter((x) => x.narvarande).length;
    if (visade !== bockade)
      v.notera('träning: avprickningen tog inte',
        `${bockade} bockades, ${visade} kom tillbaka`, { bockade, visade });

    // Tränaren råkar spara två gånger. Då får det inte bli dubbla rader –
    // underlaget till aktivitetsstödet är pengar klubben får eller inte får.
    await v.gor('PUT', `/api/traning/tillfallen/${t.id}/narvaro`, { narvaro },
      { fårMisslyckas: true });
    const dubbla = v.db.prepare(
      'SELECT medlem_id, count(*) n FROM narvaro WHERE tillfalle_id=? GROUP BY medlem_id HAVING n > 1'
    ).all(t.id);
    if (dubbla.length)
      v.notera('träning: dubbel närvaro',
        `tillfälle ${t.id} har ${dubbla.length} medlemmar med flera närvarorader`, dubbla.slice(0, 3));
  }

  // Ett tillfälle ställs in ibland – snöstorm eller sportlov. Bockarna står
  // ofta kvar, och det är i sin ordning: det är stödunderlaget som ska
  // räkna bort tillfället, inte närvarolistan som ska rensas.
  if (ibland(0.12) && dagens.length) {
    const t = valj(dagens);
    const installt = await v.gor('PUT', `/api/traning/tillfallen/${t.id}`,
      { installt: true, anteckning: 'Inställt: för hård vind i backen' }, { fårMisslyckas: true });
    if (installt.ok) {
      v.somm('kassor');
      const stod = await v.gor('GET', `/api/traning/stod?fran=${t.datum}&till=${t.datum}`,
        undefined, { fårMisslyckas: true });
      const rad = (stod.data?.tillfallen || []).find((x) => x.id === t.id);
      if (rad?.godkand)
        v.notera('träning: inställt men godkänt',
          `tillfälle ${t.id} är inställt men räknas som sammankomst mot kommunen`, rad);
      v.somm('tranare');
    }
  }

  // Aktivitetsstödet läses en gång i månaden: underlaget ska inte räkna
  // fler närvarande än som faktiskt prickats av.
  if (d % 30 === 7) {
    v.somm('kassor');
    const stod = await v.gor('GET', '/api/traning/stod', undefined, { fårMisslyckas: true });
    if (stod.ok) {
      const raknat = v.db.prepare('SELECT count(*) n FROM narvaro WHERE narvarande=1').get().n;
      const rader = stod.data.rader || stod.data.sammanstallning || stod.data.grupper || [];
      const iStodet = rader.reduce((a, r) => a + (r.narvaro ?? r.deltagare ?? r.antal ?? 0), 0);
      if (iStodet > raknat)
        v.notera('träning: stödet räknar fler än som var där',
          `${iStodet} i underlaget mot ${raknat} avprickade`, { iStodet, raknat });
    }
  }
}

// ---------------------------------------------------------------------------
// Evenemangen
// ---------------------------------------------------------------------------

/**
 * Klubbmästerskapet, bussen till Åre och knytkalaset.
 *
 * Evenemang är det enda stället där anmälan, platsbegränsning, reservkö och
 * en avgift möts i samma flöde. Tre regler prövas:
 *
 *   1. Platserna ska ta slut. Den som anmäler sig efter att de gjort det
 *      ska bli reserv, inte anmäld.
 *   2. En avbokning ska flytta upp första reserven – annars åker bussen
 *      halvtom medan folk står i kö.
 *   3. En betald avgift ska inte gå att betala igen.
 */
async function evenemangen(v, d, idag, p) {
  // Ett evenemang per tre veckor, med fler anmälda än platser.
  if (d % 21 === 2) {
    v.somm('annika');
    const skapat = await v.gor('POST', '/api/evenemang', {
      slag: valj(['tavling', 'aktivitet', 'lager']),
      namn: valj(['Klubbmästerskapet', 'Bussen till Åre', 'Knytkalas i stugan']),
      plats: 'Vårdkasbacken',
      start: `${dag(d + 14)} 10:00`,
      sista_anmalan: dag(d + 10),
      avgift_ore: valj([0, 15000, 25000]),
      platser: 6,
      beskrivning: 'Anmälan via Backis.',
    }, { fårMisslyckas: true });
    if (!skapat.ok) v.notera('evenemang: gick inte att lägga upp', skapat.data?.fel ?? '', skapat.data);
    return;
  }

  const oppna = v.db.prepare(
    "SELECT id, namn, platser, avgift_ore FROM evenemang WHERE status='oppet' AND start >= ? ORDER BY id DESC LIMIT 1"
  ).all(idag)[0];
  if (!oppna) return;

  // Folk anmäler sig under veckorna före.
  if (ibland(0.6)) {
    const vem = valj(['medlem', 'sara', 'ingrid', 'johan', 'tobias', 'emma', 'helena', 'mikael', 'per']);
    v.somm(vem);
    const anmalan = await v.gor('POST', `/api/evenemang/${oppna.id}/anmalan`, {},
      { fårMisslyckas: true });

    if (anmalan.ok && oppna.platser != null) {
      // Platserna ska ta slut. Den som kommer efteråt ska bli reserv.
      const anmalda = v.db.prepare(
        "SELECT count(*) n FROM evenemangsanmalan WHERE evenemang_id=? AND status='anmald'").get(oppna.id).n;
      if (anmalda > oppna.platser)
        v.notera('evenemang: fler anmälda än platser',
          `${oppna.namn}: ${anmalda} anmälda på ${oppna.platser} platser`,
          { evenemang: oppna.id, anmalda, platser: oppna.platser });
    }

    // Avgiften betalas med plånboken, och ska inte gå att betala två gånger.
    if (anmalan.ok && oppna.avgift_ore) {
      const min = v.db.prepare(
        `SELECT a.id FROM evenemangsanmalan a JOIN medlem m ON m.id=a.medlem_id
          WHERE a.evenemang_id=? AND m.anvandarnamn=? AND a.betald_tid IS NULL`).get(oppna.id, vem);
      if (min) {
        const betalt = await v.gor('POST', `/api/evenemang/${oppna.id}/anmalan/${min.id}/betald`,
          { betalsatt: 'planbok' }, { fårMisslyckas: true });
        if (betalt.ok) {
          const igen = await v.gor('POST', `/api/evenemang/${oppna.id}/anmalan/${min.id}/betald`,
            { betalsatt: 'planbok' }, { fårMisslyckas: true });
          if (igen.ok)
            v.notera('evenemang: dubbelbetalning',
              `${oppna.namn} gick att betala två gånger för samma anmälan`, igen.data);
        }
      }
    }
  }

  // Och någon hoppar av. Då ska första reserven flyttas upp.
  if (ibland(0.15)) {
    const reserv = v.db.prepare(
      "SELECT count(*) n FROM evenemangsanmalan WHERE evenemang_id=? AND status='reserv'").get(oppna.id).n;
    const rad = v.db.prepare(
      `SELECT a.id, m.anvandarnamn FROM evenemangsanmalan a JOIN medlem m ON m.id=a.medlem_id
        WHERE a.evenemang_id=? AND a.status='anmald' AND a.betald_tid IS NULL
        ORDER BY a.id LIMIT 1`).get(oppna.id);
    if (rad && reserv) {
      v.somm(rad.anvandarnamn);
      const bort = await v.gor('DELETE', `/api/evenemang/${oppna.id}/anmalan/${rad.id}`, undefined,
        { fårMisslyckas: true });
      if (bort.ok) {
        const kvar = v.db.prepare(
          "SELECT count(*) n FROM evenemangsanmalan WHERE evenemang_id=? AND status='reserv'").get(oppna.id).n;
        if (kvar >= reserv)
          v.notera('evenemang: reserven flyttades inte upp',
            `${oppna.namn}: ${reserv} reserver före avbokningen, ${kvar} efter`,
            { evenemang: oppna.id, fore: reserv, efter: kvar });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Samåkningen
// ---------------------------------------------------------------------------

/**
 * Vem kör och vem åker med.
 *
 * Fyra mil enkel väg till Kläppen och ett tjugotal familjer: samåkningen
 * är den modul som sparar mest pengar per rad kod i hela Backis. Den har
 * också den känsligaste listan i systemet – vem som åker vart med vem –
 * och därför prövas integriteten varje gång en resa läses:
 *
 *   1. Numret syns för föraren och för dem som sitter i bilen. Inte för
 *      den som råkar titta på listan.
 *   2. Bilen ska inte gå att fylla över.
 *   3. En inställd resa tar inte emot fler passagerare.
 */
async function samakningen(v, d, idag, p) {
  const forare = ['sara', 'ingrid', 'helena', 'per', 'mikael'];
  const akande = ['medlem', 'johan', 'emma', 'tobias', 'annika', 'lotta'];

  // En resa läggs upp inför veckoslutet, oftast knuten till ett evenemang.
  if (d % 7 === 4 || ibland(0.08)) {
    const vem = valj(forare);
    v.somm(vem);
    const lage = await v.gor('GET', '/api/samakning');
    if (!lage.ok) return;
    const evenemang = (lage.data.evenemang || [])[0] ?? null;

    const skapad = await v.gor('POST', '/api/samakning', {
      evenemang_id: evenemang?.id ?? null,
      fran: valj(['Härnösand, Coop Maxi', 'Älandsbro, macken', 'Centrum, busstationen']),
      avresa: `${dag(d + 2)} 06:30`,
      platser: 2 + Math.floor(slump() * 3),
      bil: valj(['Volvo V70, takbox', 'Passat kombi', 'Transit, nio platser']),
      anteckning: ibland(0.3) ? 'Plats för skidor i boxen, pulka får inte plats.' : null,
    }, { fårMisslyckas: true });
    if (!skapad.ok) {
      v.notera('samåkning: gick inte att erbjuda plats', skapad.data?.fel ?? '', skapad.data);
      return;
    }

    // Resan ska stå på den som faktiskt kör, och hen ska se sitt eget nummer.
    if (skapad.data.jag_kor !== true)
      v.notera('samåkning: föraren känns inte igen',
        `${vem} lade upp resan men jag_kor var ${skapad.data.jag_kor}`, skapad.data);
    return;
  }

  // Slumpa vilken resa som rörs. Att alltid ta den nyaste lät de äldre ligga
  // orörda, och det är i en resa som legat uppe en vecka som platserna tar
  // slut och någon hoppar av.
  const oppna = v.db.prepare(
    `SELECT s.id, s.platser, s.fran, m.anvandarnamn AS forare
       FROM samakning s JOIN medlem m ON m.id=s.forare_id
      WHERE s.status='oppen' AND date(s.avresa) >= date(?) ORDER BY s.id`
  ).all(idag);
  if (!oppna.length) return;
  const resa = valj(oppna);

  // Regel 1: den som varken kör eller åker med ser inget telefonnummer.
  // Prövas varje gång, för det är den regel som tyst slutar gälla när
  // någon lägger till ett fält i berika().
  const utomstaende = akande.find((a) => a !== resa.forare) ?? 'medlem';
  v.somm(utomstaende);
  const sedd = await v.gor('GET', `/api/samakning/${resa.id}`);
  const akerMed = sedd.ok && Boolean(sedd.data.min_plats);
  if (sedd.ok && !akerMed && sedd.data.forare_telefon)
    v.notera('samåkning: telefonnumret läcker',
      `${utomstaende} åker inte med men såg förarens nummer`,
      { samakning: resa.id, som: utomstaende });
  if (sedd.ok && !akerMed && (sedd.data.passagerare || []).some((q) => q.telefon))
    v.notera('samåkning: passagerarnas nummer läcker',
      `${utomstaende} såg numren till dem som sitter i bilen`, { samakning: resa.id });

  // Någon bokar plats.
  if (ibland(0.7)) {
    const vem = valj(akande.filter((a) => a !== resa.forare));
    v.somm(vem);
    const fore = await v.gor('GET', `/api/samakning/${resa.id}`);
    if (!fore.ok) return;
    const bokning = await v.gor('POST', `/api/samakning/${resa.id}/plats`,
      { pastigning: ibland(0.4) ? valj(['Älandsbro', 'Kattastrand', 'vid macken']) : null },
      { fårMisslyckas: true });

    // Regel 2: bilen tar inte fler än den har platser.
    if (bokning.ok && fore.data.fullt)
      v.notera('samåkning: bilen fylldes över',
        `${vem} fick plats i en bil som redan var full`, { samakning: resa.id });
    if (!bokning.ok && !fore.data.fullt && bokning.status !== 409)
      v.notera('samåkning: avslag utan skäl',
        `${vem} nekades plats i en bil med ${fore.data.platser_kvar} lediga: ${bokning.status} ${bokning.data?.fel ?? ''}`,
        { samakning: resa.id });

    // Och den som nu sitter i bilen ska ha fått numret att ringa om bussen
    // blir sen. Det är hela poängen med att uppgiften finns.
    if (bokning.ok && !bokning.data.forare_telefon) {
      const harNummer = v.db.prepare(
        'SELECT telefon FROM medlem WHERE anvandarnamn=?').get(resa.forare)?.telefon;
      if (harNummer)
        v.notera('samåkning: passageraren fick inget nummer',
          `${vem} sitter i ${resa.forare}s bil men ser inte numret`, { samakning: resa.id });
    }
  }

  // Någon hoppar av. Platsen ska bli ledig igen.
  if (ibland(0.15)) {
    const plats = v.db.prepare(
      `SELECT sp.id, m.anvandarnamn FROM samakningsplats sp JOIN medlem m ON m.id=sp.medlem_id
        WHERE sp.samakning_id=? AND sp.status='bokad' ORDER BY sp.id DESC LIMIT 1`).get(resa.id);
    if (plats) {
      v.somm(plats.anvandarnamn);
      const bort = await v.gor('DELETE', `/api/samakning/${resa.id}/plats/${plats.id}`,
        undefined, { fårMisslyckas: true });
      if (bort.ok && bort.data.min_plats)
        v.notera('samåkning: platsen blev kvar',
          `${plats.anvandarnamn} avbokade men står kvar i bilen`, { samakning: resa.id });
    }
  }

  // Och ibland ställs resan in. Då ska de som bokat gå att nå, och ingen
  // ny ska kunna kliva på.
  if (ibland(0.12)) {
    const bokade = v.db.prepare(
      "SELECT count(*) n FROM samakningsplats WHERE samakning_id=? AND status='bokad'").get(resa.id).n;
    v.somm(resa.forare);
    const installd = await v.gor('DELETE', `/api/samakning/${resa.id}`, undefined,
      { fårMisslyckas: true });
    if (installd.ok) {
      if (installd.data.passagerare_att_meddela !== bokade)
        v.notera('samåkning: fel antal att meddela',
          `${bokade} satt i bilen, svaret sade ${installd.data.passagerare_att_meddela}`,
          { samakning: resa.id });
      v.somm(valj(akande.filter((a) => a !== resa.forare)));
      const sent = await v.gor('POST', `/api/samakning/${resa.id}/plats`, {}, { fårMisslyckas: true });
      if (sent.ok)
        v.notera('samåkning: plats i en inställd resa',
          'Resan var inställd men tog emot en ny passagerare', { samakning: resa.id });
    }
  }
}

// ---------------------------------------------------------------------------
// Incidenterna
// ---------------------------------------------------------------------------

/**
 * Olyckor och tillbud.
 *
 * Modulen med systemets hårdaste krav: händelsen ska gå att följa upp i
 * efterhand, personuppgifterna ska bara synas för en snäv krets, och varje
 * läsning ska lämna ett spår. Tre löften som prövas här varje gång en
 * incident öppnas, för de är lätta att bryta av misstag i en kodrad som
 * handlar om något annat.
 *
 * Vem som har vilken behörighet frågas servern om, aldrig rollnamnet.
 * `annika` heter backansvarig men bär uppdraget ordförande, och `sara` heter
 * vanlig medlem men är med i Liftansvariga – båda kommer åt incidenter på
 * vägar som inte syns i persongalleriet. Se `Varld.kartlaggBehorigheter()`.
 */
async function incidenterna(v, d, idag, p) {
  // Den som inte har behörigheten ska inte komma in alls. Prövas en gång i
  // veckan, med någon som faktiskt saknar den.
  const obehorig = v.utan('incident', ['sara', 'medlem', 'ingrid', 'johan', 'emma', 'tobias', 'kiosk'])[0];
  if (d % 7 === 3 && obehorig) {
    v.somm(obehorig);
    const smyg = await v.gor('GET', '/api/incidenter', undefined, { fårMisslyckas: true });
    if (smyg.ok)
      v.notera('behörighetshål', `${obehorig} läste incidentlistan utan behörigheten incident`, smyg.data);
    else if (smyg.status !== 403)
      v.notera('fel avslag', `${obehorig}s incidentlista gav ${smyg.status}, väntade 403`, smyg.data);
  }

  // Något händer i backen. Oftast i helgen när folk åker, men en
  // arbetsskada på en snöläggare kommer mitt i veckan.
  if (ibland(p.oppet ? 0.25 : 0.06)) {
    const vem = valj(v.med('incident', ['annika', 'per', 'jonas', 'sara']));
    if (!vem) return;
    v.somm(vem);
    // Personuppgifterna är det som gör incidentmodulen svår, så händelser med
    // en skadad människa ska vara vanliga i simuleringen – annars prövas
    // gallringen och den snäva kretsen aldrig.
    const gast = ibland(p.oppet ? 0.8 : 0.4);
    const skapad = await v.gor('POST', '/api/incidenter', {
      slag: gast ? valj(['gastincident', 'tillbud']) : valj(['arbetsskada', 'driftavvikelse', 'tillbud']),
      tid: `${idag} ${10 + Math.floor(slump() * 6)}:${valj(['05', '20', '40'])}`,
      plats: valj(['Nedfarten vid mellanstationen', 'Avstigningen', 'Barnbacken', 'Lansgatan']),
      beskrivning: valj([
        'Åkare tappade kontrollen i det ojämna partiet och föll omkull.',
        'Lampa lossnade från stolpen och föll ner på pisten.',
        'Snöläggare halkade på isen vid lans 4 vid påkoppling.',
        'Barn klev av liften för tidigt och fastnade med jackan.',
      ]),
      forhallanden: valj(['Hård pist, −8 grader', 'Nysnö, dimma', 'Blidväder, blöt snö']),
      insatser: valj(['Första hjälpen på plats, åkte hem själv', 'Ambulans tillkallad', 'Pisten spärrades av']),
      // Personuppgifterna skrivs av den som var på plats, också när hen
      // inte får läsa tillbaka dem. Det är avsiktligt: den som bär båren
      // vet namnet, den som för registret behöver inte vara samma person.
      ...(gast ? {
        person_namn: valj(['Lisa Andersson', 'Ove Nyström', 'Hanna Berg']),
        person_kontakt: '070-0000000',
        person_alder: 8 + Math.floor(slump() * 40),
        skada: valj(['Stukad handled', 'Skrubbsår på knät', 'Slog i huvudet, hjälm på']),
        vittnen: 'Liftvärden vid avstigningen',
      } : {}),
    }, { fårMisslyckas: true });

    if (!skapad.ok) {
      v.notera('incident: gick inte att rapportera', skapad.data?.fel ?? '', skapad.data);
      return;
    }
    const id = skapad.data.incident?.id;

    // Händelsen ska också stå i driftjournalen – utan personuppgifter, för
    // den läser fler än de som får se namnet.
    const journal = v.db.prepare(
      'SELECT text FROM driftpost WHERE incident_id=?').all(id);
    if (!journal.length)
      v.notera('incident: ingen journalrad',
        `Incident ${id} rapporterades men står inte i driftjournalen`, { incident: id });
    else if (gast && journal.some((r) => /Lisa|Ove|Hanna/.test(r.text || '')))
      v.notera('incident: personnamn i driftjournalen',
        `Incident ${id} skrev den skadades namn i journalen`, { incident: id, journal });
    return;
  }

  // Den med personuppgifter är den intressanta: det är kring den alla regler
  // sitter. Finns ingen sådan duger vilken ogallrad som helst.
  const ogallrade = v.db.prepare(
    `SELECT id, slag, status, arende_id, person_namn, beskrivning FROM incident
      WHERE gallrad IS NULL ORDER BY id DESC LIMIT 12`).all();
  if (!ogallrade.length) return;
  const medPerson = ogallrade.filter((i) => i.person_namn);
  const senaste = valj(medPerson.length && ibland(0.75) ? medPerson : ogallrade);

  // Regel: personuppgifterna är dolda för den som inte har behörigheten,
  // och varje läsning lämnar ett spår. Båda prövas i samma anrop.
  const trangSyn = v.utan('incident_person', v.med('incident', ['per', 'sara', 'annika', 'jonas']))[0];
  const atkomstFore = v.db.prepare(
    'SELECT count(*) n FROM incidentatkomst WHERE incident_id=?').get(senaste.id).n;
  let trang = { ok: false };
  if (trangSyn) {
    v.somm(trangSyn);
    trang = await v.gor('GET', `/api/incidenter/${senaste.id}`, undefined, { fårMisslyckas: true });
    if (trang.ok && senaste.person_namn && trang.data.incident?.person_namn === senaste.person_namn)
      v.notera('incident: personuppgift läckte',
        `${trangSyn} har incident men inte incident_person och läste ändå namnet i incident ${senaste.id}`,
        { incident: senaste.id });
    if (trang.ok && trang.data.atkomst)
      v.notera('incident: åtkomstloggen läckte',
        `${trangSyn} saknar incident_person men fick se vem som läst incident ${senaste.id}`,
        { incident: senaste.id });
    const atkomstEfter = v.db.prepare(
      'SELECT count(*) n FROM incidentatkomst WHERE incident_id=?').get(senaste.id).n;
    if (trang.ok && atkomstEfter <= atkomstFore)
      v.notera('incident: läsningen lämnade inget spår',
        `Incident ${senaste.id} lästes men åtkomstloggen stod still på ${atkomstFore}`,
        { incident: senaste.id });
  }

  // Och den som har behörigheten ser uppgifterna – annars går
  // uppföljningen inte att göra alls.
  const vidSyn = v.med('incident_person', ['jonas', 'annika', 'ordforande'])[0];
  if (senaste.person_namn && vidSyn) {
    v.somm(vidSyn);
    const vid = await v.gor('GET', `/api/incidenter/${senaste.id}`);
    if (vid.ok && vid.data.incident?.person_namn !== senaste.person_namn)
      v.notera('incident: uppgiften syns inte för den som ska följa upp',
        `Anläggningsansvarig såg "${vid.data.incident?.person_namn}" i incident ${senaste.id}`,
        { incident: senaste.id });
    if (vid.ok && !vid.data.atkomst)
      v.notera('incident: åtkomstloggen syns inte',
        'Den som ansvarar för uppgifterna ska se vem som läst dem', { incident: senaste.id });
  }

  // Listvägen. Den som har behörigheten läser hela listan – om namnen följer
  // med dit lämnar läsningen inget spår, och löftet om spårbar åtkomst är
  // brutet för den väg som visar flest uppgifter på en gång.
  if (d % 5 === 2) {
    const sparFore = v.db.prepare('SELECT count(*) n FROM incidentatkomst').get().n;
    v.somm(vidSyn ?? 'jonas');
    const lista = await v.gor('GET', '/api/incidenter');
    const sparEfter = v.db.prepare('SELECT count(*) n FROM incidentatkomst').get().n;
    const medNamn = lista.ok
      ? (lista.data.incidenter || []).filter((i) => i.person_namn && i.person_namn !== '[skyddad uppgift]')
      : [];
    if (medNamn.length && sparEfter <= sparFore)
      v.notera('incident: listan visar namn utan spår',
        `${medNamn.length} personnamn lästes via listan utan att åtkomstloggen växte`,
        { antal: medNamn.length });
  }

  // Ett åtgärdsärende ur incidenten. Personuppgifter får aldrig följa med
  // in i ärendekön, som halva föreningen läser.
  if (!senaste.arende_id && ibland(0.4)) {
    v.somm(valj(v.med('incident', ['annika', 'jonas', 'per'])) ?? 'jonas');
    const arende = await v.gor('POST', `/api/incidenter/${senaste.id}/arende`, {
      titel: valj(['Jämna ut partiet vid mellanstationen', 'Byt lampan på stolpe 7',
        'Sanda avstigningen', 'Se över jackfastnandet vid liften']),
    }, { fårMisslyckas: true });
    if (arende.ok && senaste.person_namn) {
      const text = JSON.stringify(arende.data.arende);
      if (text.includes(senaste.person_namn))
        v.notera('incident: personnamn i ärendekön',
          `Ärendet ur incident ${senaste.id} bär den skadades namn`, { incident: senaste.id });
    }
    // Och bara ett ärende per incident.
    if (arende.ok) {
      const igen = await v.gor('POST', `/api/incidenter/${senaste.id}/arende`,
        { titel: 'Samma sak igen' }, { fårMisslyckas: true });
      if (igen.ok)
        v.notera('incident: två ärenden ur samma incident',
          `Incident ${senaste.id} fick ett ärende till`, { incident: senaste.id });
    }
  }

  // Uppföljningen: granskad, sedan uppföljd, sedan avslutad.
  if (ibland(0.3) && senaste.status !== 'avslutad') {
    const nasta = { rapporterad: 'granskad', granskad: 'uppfoljd', uppfoljd: 'avslutad' }[senaste.status];
    v.somm(valj(v.med('incident', ['annika', 'jonas', 'per'])) ?? 'jonas');
    await v.gor('PATCH', `/api/incidenter/${senaste.id}`, { status: nasta }, { fårMisslyckas: true });
  }

  // Backansvarig får inte röra personuppgifterna, inte ens dem hon själv
  // skrev in. Prövas en gång i veckan.
  if (d % 7 === 6 && senaste.person_namn && trangSyn) {
    v.somm(trangSyn);
    const forsok = await v.gor('PATCH', `/api/incidenter/${senaste.id}`,
      { skada: 'Ändrat av fel person' }, { fårMisslyckas: true });
    if (forsok.ok)
      v.notera('behörighetshål',
        `${trangSyn} saknar incident_person men ändrade personuppgifterna i incident ${senaste.id}`,
        { incident: senaste.id });
    else if (forsok.status !== 403)
      v.notera('fel avslag', `Ändringen gav ${forsok.status}, väntade 403`, forsok.data);
  }

  // Gallringslistan ska gå att öppna. Rutten ligger efter /:id i
  // ruttlistan, och i det här huset avgör ordningen vilken som svarar.
  if (d % 11 === 4 && vidSyn) {
    v.somm(vidSyn);
    const kommande = await v.gor('GET', '/api/incidenter/gallring/kommande', undefined,
      { fårMisslyckas: true });
    if (!kommande.ok)
      v.notera('incident: gallringslistan svarar inte',
        `GET /api/incidenter/gallring/kommande gav ${kommande.status}: ${kommande.data?.fel ?? ''}`,
        kommande.data);
    else if (!Array.isArray(kommande.data.kommande))
      v.notera('incident: gallringslistan gav fel form',
        'Väntade { kommande: [] }', kommande.data);
  }

  // Och en gallring på riktigt: en felskriven incident där uppgifterna ska
  // bort men händelsen stå kvar.
  if (d % 9 === 7 && senaste.person_namn && vidSyn) {
    v.somm(vidSyn);
    const gallrad = await v.gor('POST', `/api/incidenter/${senaste.id}/gallra`, {},
      { fårMisslyckas: true });
    if (gallrad.ok) {
      const efter = v.db.prepare('SELECT * FROM incident WHERE id=?').get(senaste.id);
      if (efter.person_namn || efter.skada || efter.vittnen)
        v.notera('incident: gallringen tog inte allt',
          `Incident ${senaste.id} bär kvar personuppgifter efter gallring`, { incident: senaste.id });
      if (!efter.beskrivning)
        v.notera('incident: gallringen tog beskrivningen',
          `Incident ${senaste.id} förlorade händelsen, inte bara uppgifterna`, { incident: senaste.id });
      // Och en gallrad incident går inte att ändra.
      const andra = await v.gor('PATCH', `/api/incidenter/${senaste.id}`,
        { insatser: 'Efterhandskonstruktion' }, { fårMisslyckas: true });
      if (andra.ok)
        v.notera('incident: gallrad incident gick att ändra',
          `Incident ${senaste.id} ändrades efter gallring`, { incident: senaste.id });
    }
  }
}

// ---------------------------------------------------------------------------
// Driftjournalen
// ---------------------------------------------------------------------------

/**
 * Vad som hände i backen.
 *
 * Journalen är ingen egen sanning – den pekar på ronden, mätningen, ärendet
 * eller incidenten där uppgiften bor. Dess hela värde ligger i att en
 * bekräftad post är dokumentation och ett utkast inte är det. Därför prövas
 * gränsen mellan de två varje vecka:
 *
 *   1. Det en människa skriver själv är bekräftat direkt.
 *   2. Det talvägen skapar är ett utkast tills någon godkänt det, också när
 *      AI:n inte svarade alls.
 *   3. En bekräftad post går inte att ta bort. Ett utkast gör det.
 *   4. Mätvärden ur tal sparas som manuellt rapporterade, aldrig som
 *      sensordata – och orimliga siffror kastas i stället för att justeras.
 */
async function journalen(v, d, idag, p) {
  const skrivare = v.med('anlaggning', ['annika', 'per', 'jonas', 'tobias']);
  if (!skrivare.length) return;

  // Någon skriver en rad om dagen. Det är så journalen faktiskt används:
  // kort, ofta, och av den som står där.
  if (ibland(0.8)) {
    const vem = valj(skrivare);
    v.somm(vem);
    const utrustning = v.db.prepare('SELECT id, namn FROM utrustning WHERE aktiv=1').all();
    const trabb = utrustning.length ? valj(utrustning) : null;
    const skapad = await v.gor('POST', '/api/drift/journal', {
      slag: valj(['observation', 'atgard', 'matning']),
      text: valj([
        'Skottade av avstigningen, isbildning efter nattens blidväder.',
        'Smorde vajerrullarna på stolpe 3–7.',
        'Lansen vid barnbacken låter annorlunda, värt att lyssna på i morgon.',
        'Bytte lampan i stolpe 7. Den nya lyser snett, justeras senare.',
      ]),
      utrustning_id: trabb?.id ?? null,
      kalla: valj(['webb', 'mobil']),
    }, { fårMisslyckas: true });

    if (!skapad.ok) {
      v.notera('journal: gick inte att skriva', skapad.data?.fel ?? '', skapad.data);
      return;
    }
    // Regel 1: det en människa skrivit själv är dokumentation på en gång.
    if (!skapad.data.post?.bekraftad)
      v.notera('journal: egen text blev utkast',
        `${vem} skrev en post själv men den sparades obekräftad`, skapad.data.post);
    if (skapad.data.post?.utkast)
      v.notera('journal: utkastflaggan stämmer inte',
        'Posten är bekräftad men märkt som utkast', skapad.data.post);
  }

  // Talvägen. AI och tal-till-text är avstängda i simuleringen, och det är
  // precis det intressanta fallet: liftvärden som pratar in något i
  // mobilen ska få sitt transkript sparat som utkast även när ingen modell
  // svarar. Att tappa rapporten för att gatewayen är nere vore värre än
  // att spara den otolkad.
  if (d % 4 === 1) {
    const vem = valj(skrivare);
    v.somm(vem);
    const talat = await v.gor('POST', '/api/drift/tal', {
      text: 'Lufttemperaturen är minus sex komma fem och fukten sjuttiotvå procent vid lans fyra. '
        + 'Slangen läcker lite vid kopplingen.',
      kalla: 'mobil',
    }, { fårMisslyckas: true });

    if (!talat.ok) {
      v.notera('journal: talvägen svarade inte',
        `${talat.status}: ${talat.data?.fel ?? ''}`, talat.data);
    } else {
      const post = talat.data.post;
      // Regel 2: ett utkast, aldrig dokumentation.
      if (post?.bekraftad)
        v.notera('journal: talet bekräftade sig själv',
          'En talad rapport sparades som bekräftad utan att någon läst den', post);
      if (!post?.transkript)
        v.notera('journal: transkriptet tappades',
          'Talvägen svarade men sparade ingen text', post);
      // Och den ska räknas i notisen, annars ligger den obemärkt för evigt.
      const notiser = await v.gor('GET', '/api/notiser');
      if (notiser.ok && !(notiser.data.journal > 0))
        v.notera('journal: utkastet syns inte i notiserna',
          `Det finns obekräftade poster men notisen säger ${notiser.data.journal}`,
          { journal: notiser.data.journal });
    }
  }

  // Någon granskar ett utkast. Det är här dokumentationen blir till.
  const utkast = v.db.prepare(
    `SELECT d.id, d.av_id, d.transkript, m.anvandarnamn
       FROM driftpost d LEFT JOIN medlem m ON m.id=d.av_id
      WHERE d.bekraftad IS NULL ORDER BY d.id LIMIT 5`).all();

  if (utkast.length && ibland(0.6)) {
    const u = valj(utkast);
    const agare = u.anvandarnamn;

    // Regel: bara rapportören eller backansvarig får godkänna. Prövas när
    // det finns någon som varken är den ena eller den andra.
    // Spärren mäter rollNIVÅ, inte behörighet, och nivån kan ha höjts av en
    // grupp sedan dagens karta lästes. Alltså frågas den färskt – annars
    // rapporteras den som nyss blev backansvarig som ett behörighetshål.
    if (d % 7 === 2) {
      for (const kandidat of ['medlem', 'sara', 'ingrid', 'johan', 'emma']) {
        if (kandidat === agare) continue;
        if ((await v.nivaNu(kandidat)) >= 3) continue;   // RANG.backansvarig
        v.somm(kandidat);
        const smyg = await v.gor('POST', `/api/drift/journal/${u.id}/bekrafta`, {},
          { fårMisslyckas: true });
        if (smyg.ok)
          v.notera('behörighetshål',
            `${kandidat} är varken rapportör eller backansvarig men bekräftade `
              + `${agare ?? 'en'}s journalpost`, { post: u.id });
        else if (smyg.status !== 403)
          v.notera('fel avslag',
            `${kandidat}s bekräftelse gav ${smyg.status}, väntade 403`, smyg.data);
        break;
      }
    }

    v.somm(agare ?? valj(skrivare));
    // Regel 4: en orimlig siffra ska kastas, inte sparas och inte justeras.
    // Minus trehundra grader är ingen mätning, det är ett tappat minustecken.
    const bekraftad = await v.gor('POST', `/api/drift/journal/${u.id}/bekrafta`, {
      text: u.transkript || 'Granskat och godkänt.',
      matvarden: { lufttemp: -6.5, luftfukt: 72, vattentryck: 300 },
    }, { fårMisslyckas: true });

    if (bekraftad.ok) {
      const post = bekraftad.data.post;
      if (!post.bekraftad)
        v.notera('journal: bekräftelsen fastnade',
          `Post ${u.id} svarade 200 men står fortfarande som utkast`, post);

      if (post.matning_id) {
        // `v.db` är en egen WAL-läsare och ligger ibland en sekund efter
        // skrivningen. En rad som inte syns än är en tajmingsak, inte ett
        // fynd – men en rad som syns MED fel innehåll är det. Skilj på dem,
        // annars rapporteras "i databasen står undefined" en gång per säsong.
        const mat = v.db.prepare('SELECT * FROM matning WHERE id=?').get(post.matning_id) ?? null;
        if (mat === null) {
          // Läsaren hann inte med. Kontrollen görs om nästa gång någon
          // bekräftar ett utkast, vilket sker ett par gånger i veckan.
        } else {
        if (mat?.vattentryck != null)
          v.notera('journal: orimligt mätvärde sparades',
            `300 bar vattentryck gick igenom som ${mat.vattentryck}`, { matning: post.matning_id });
        if (mat?.lufttemp !== -6.5)
          v.notera('journal: mätvärdet ändrades',
            `Rapporterade −6,5 °C, i databasen står ${mat?.lufttemp}`, { matning: post.matning_id });
        // Våttemperaturen ska härledas när luft och fukt finns men den själv
        // saknas – det är den siffra snöläggningen faktiskt styr på.
        if (mat && mat.wetbulb == null)
          v.notera('journal: våttemperaturen härleddes inte',
            'Lufttemp och fukt fanns men wetbulb lämnades tom', { matning: post.matning_id });
        // Och den får aldrig se ut som sensordata.
        if (mat && mat.av_id == null)
          v.notera('journal: muntlig mätning utan avsändare',
            'En talad mätning ska bära den som bekräftade, inte stå som sensor',
            { matning: post.matning_id });
        }
      }

      // Regel 3: en bekräftad post är dokumentation.
      const bort = await v.gor('DELETE', `/api/drift/journal/${u.id}`, undefined,
        { fårMisslyckas: true });
      if (bort.ok)
        v.notera('journal: bekräftad post gick att ta bort',
          `Post ${u.id} raderades efter att ha blivit dokumentation`, { post: u.id });
      else if (bort.status !== 409)
        v.notera('fel avslag', `Borttagning av bekräftad post gav ${bort.status}, väntade 409`,
          bort.data);

      // Och den bekräftas inte två gånger.
      const igen = await v.gor('POST', `/api/drift/journal/${u.id}/bekrafta`, {},
        { fårMisslyckas: true });
      if (igen.ok)
        v.notera('journal: dubbel bekräftelse',
          `Post ${u.id} bekräftades en andra gång`, { post: u.id });
    }
  }

  // Utkastfiltret ska svara på frågan "vad ligger och väntar på mig".
  if (d % 6 === 3) {
    v.somm(valj(skrivare));
    const bara = await v.gor('GET', '/api/drift/journal?utkast=ja');
    if (bara.ok && (bara.data.poster || []).some((q) => q.bekraftad))
      v.notera('journal: utkastfiltret släpper igenom bekräftade',
        'GET /api/drift/journal?utkast=ja gav poster som redan är dokumentation',
        { antal: bara.data.poster.length });
    const klara = await v.gor('GET', '/api/drift/journal?utkast=nej');
    if (klara.ok && (klara.data.poster || []).some((q) => !q.bekraftad))
      v.notera('journal: det bekräftade filtret släpper igenom utkast',
        'GET /api/drift/journal?utkast=nej gav obekräftade poster',
        { antal: klara.data.poster.length });
  }

  // Utrustningens hela liv: ronder, fel, journal och mönstret i det som
  // återkommer. Det är vyn som avgör om en lans ska lagas eller bytas.
  if (d % 5 === 0) {
    const trabb = v.db.prepare('SELECT id, namn FROM utrustning WHERE aktiv=1 ORDER BY id').all();
    if (trabb.length) {
      const u = valj(trabb);
      v.somm(valj(v.med('anlaggning', ['jonas', 'annika', 'per'])) ?? 'jonas');
      const hist = await v.gor('GET', `/api/drift/utrustning/${u.id}`, undefined,
        { fårMisslyckas: true });
      if (!hist.ok)
        v.notera('journal: utrustningshistoriken svarar inte',
          `${u.namn}: ${hist.status} ${hist.data?.fel ?? ''}`, { utrustning: u.id });
      else for (const falt of ['utrustning', 'komponenter', 'arenden', 'ronder', 'journal'])
        if (hist.data[falt] === undefined)
          v.notera('journal: historiken saknar en del',
            `${falt} fattas i svaret för ${u.namn}`, { utrustning: u.id, falt });
    }
  }
}

// ---------------------------------------------------------------------------
// Enheterna
// ---------------------------------------------------------------------------

/**
 * Väderstationen och givarlådorna.
 *
 * Enhetssidan läser en extern tjänst (Feeder) som simuleringen med flit inte
 * har. Det är hela provet: en klubb utan väderstation, eller en vars station
 * ligger nere, ska få ett begripligt besked och en sida som ändå fungerar –
 * registret och givarna läses ju ur vår egen databas.
 *
 * En 500 med en miljövariabel i klartext är inget besked. Det är en krasch
 * som råkar ha text.
 */
async function enheterna(v, d, idag, p) {
  if (d % 3 !== 1) return;
  const vem = valj(v.med('anlaggning', ['jonas', 'annika', 'per'])) ?? 'jonas';
  v.somm(vem);

  // Simuleringen kör utan väderstation, så 503 är det riktiga svaret här.
  // Det som vore fel är en 500, eller ett 503 utan något en människa kan
  // göra något av.
  const lista = await v.gor('GET', '/api/enheter', undefined, { fårMisslyckas: true });
  if (lista.status >= 500 && lista.status !== 503)
    v.notera('enheter: källan nere ger serverfel',
      `GET /api/enheter gav ${lista.status}: ${lista.data?.fel ?? ''} – `
        + 'en otillgänglig extern tjänst ska svara 503 med ett besked, inte 500',
      lista.data);
  else if (lista.status === 503 && !/väderstation|svarar inte/i.test(String(lista.data?.fel ?? '')))
    v.notera('enheter: 503 utan besked',
      `Svaret säger bara "${lista.data?.fel ?? ''}"`, lista.data);
  else if (lista.ok && lista.data.kallan === undefined)
    v.notera('enheter: svaret säger inte hur färskt det är',
      '"uppdaterad" utan "kallan" går inte att skilja från en cachad hämtning',
      { uppdaterad: lista.data.uppdaterad });

  // Och felmeddelandet får inte bära namnet på en miljövariabel. Det säger
  // ingenting till den som läser och något till den som letar.
  const text = JSON.stringify(lista.data ?? '');
  if (/HAK_FEEDER|_TOKEN|Bearer/.test(text))
    v.notera('enheter: konfigurationen läcker ut',
      'Felmeddelandet till klienten nämner en miljövariabel', lista.data);

  // Givarna ligger i vår egen databas och ska svara även när Feeder inte gör
  // det – det är då man behöver se vilket värde backen faktiskt styr på.
  const givare = await v.gor('GET', '/api/givare', undefined, { fårMisslyckas: true });
  if (!givare.ok)
    v.notera('enheter: givarna föll med källan',
      `GET /api/givare gav ${givare.status} fastän registret är vårt eget`, givare.data);
}

// ---------------------------------------------------------------------------
// Projektsidan: den som inte är insatt, och svaret hen ska få
// ---------------------------------------------------------------------------

/**
 * Projektsidan har en egenskap ingen annan sida i huset har: den läses
 * **utan inloggning**, från internet. Allt annat i Backis ligger bakom en
 * session. Därför simuleras den i två skepnader – den utloggade läsaren
 * och medlemmen – och det som provas är främst vad som skiljer dem åt.
 *
 * Idén är sidans andra halva. Den som lämnar något ska få ett svar, och
 * svaret är det enda som gör att nästa person orkar lämna något.
 */
async function projekten(v, d, idag) {
  // --- Den utloggade läsaren ---------------------------------------------
  if (d % 4 === 0) {
    const sida = await v.anrop('GET', '/api/projekt', undefined, { som: null });
    if (!sida.ok) {
      v.notera('projektsidan stängde ute den utloggade',
        `GET /api/projekt gav ${sida.status}: ${sida.data?.fel ?? ''} – sidan är öppen med flit`, {});
      return;
    }
    if (sida.data.inloggad || sida.data.kan_lamna)
      v.notera('projektsidan tror att den utloggade är inloggad',
        'inloggad/kan_lamna ska vara falska utan session',
        { inloggad: sida.data.inloggad, kan_lamna: sida.data.kan_lamna });
    if (sida.data.far_andra)
      v.notera('projektsidan erbjöd redigering utan inloggning', 'far_andra var sant', {});

    // Och delarna, en i taget. Namnet på den som lämnat en idé, och svaret
    // till hen, hör inte till en sida som nås från internet.
    for (const del of (sida.data.delar || []).slice(0, 3)) {
      const r = await v.anrop('GET', `/api/projekt/del/${del.nyckel}`, undefined, { som: null });
      if (!r.ok) continue;
      for (const i of r.data.ideer || []) {
        if (i.skapad_av != null || i.skapad_av_id != null)
          v.notera('projektsidan bar namn till den utloggade',
            'En idé på den öppna sidan visade vem som lämnat den',
            { del: del.nyckel, ide: i.id, skapad_av: i.skapad_av });
        if (i.anteckning != null)
          v.notera('projektsidan bar styrelsens svar till den utloggade',
            'Svaret på en idé lästes utan inloggning', { del: del.nyckel, ide: i.id });
        if (i.ljudfil != null)
          v.notera('projektsidan bar inspelningen',
            'Ljudfilen bär rösten och ska inte lämnas ut med listan', { ide: i.id });
      }
    }
  }

  // --- Medlemmen lämnar en idé -------------------------------------------
  if (d % 5 === 2) {
    const vem = valj(['medlem', 'sara', 'ingrid', 'tobias', 'emma']);
    v.somm(vem);
    const sida = await v.gor('GET', '/api/projekt', undefined, { fårMisslyckas: true });
    if (!sida.ok) return;
    if (!sida.data.kan_lamna)
      v.notera('medlemmen fick inte lämna en idé',
        `${vem} är inloggad men kan_lamna är falskt`, {});
    const del = valj(sida.data.delar || []);
    if (!del) return;
    const r = await v.gor('POST', '/api/ideer', {
      text: `Dag ${d}: ${valj([
        'Det här borde gå att göra från mobilen.',
        'Jag hittar inte knappen för det här.',
        'Kan man se det här utan att logga in?',
        'Den här delen fungerar bra, behåll den.',
      ])}`,
      kategori: 'ovrigt',
      projektdel_id: del.id,
      rubrik: del.rubrik,
    }, { fårMisslyckas: true });
    if (!r.ok)
      v.notera('idén gick inte att lämna',
        `${vem} på delen ${del.nyckel}: ${r.status} ${r.data?.fel ?? ''}`, r.data);

    // Och en medlem utan behörigheten `projekt` flyttar inte delen.
    if (!v.far(vem, 'projekt')) {
      const nej = await v.anrop('PUT', `/api/projekt/del/${del.nyckel}`, { status: 'i_drift' });
      if (nej.ok)
        v.notera('projektdelen gick att ändra av vem som helst',
          `${vem} saknar behörigheten projekt men satte status`, { del: del.nyckel });
      else if (nej.status !== 403)
        v.notera('fel avslag på projektdel',
          `Väntade 403, fick ${nej.status}: ${nej.data?.fel ?? ''}`, { del: del.nyckel });
    }
  }

  // --- Den som äger sidan svarar och flyttar läget ------------------------
  if (d % 9 === 4) {
    const vem = valj(v.med('projekt', ['lotta', 'annika', 'ordforande'])) ?? 'lotta';
    v.somm(vem);

    // Obesvarade idéer på projektsidan, äldst först. Ett svar som dröjer en
    // månad är inget svar.
    const obesvarade = v.db.prepare(
      `SELECT i.id, i.projektdel_id, p.nyckel
         FROM ide i JOIN projektdel p ON p.id=i.projektdel_id
        WHERE i.projektdel_id IS NOT NULL AND (i.anteckning IS NULL OR i.anteckning='')
        ORDER BY i.id LIMIT 2`).all();
    for (const i of obesvarade) {
      const r = await v.gor('POST', `/api/projekt/ide/${i.id}/svar`, {
        svar: 'Tack – vi tar med det till nästa styrelsemöte.',
        status: 'granskad',
      }, { fårMisslyckas: true });
      if (!r.ok) {
        v.notera('svaret på idén gick inte att skriva',
          `${vem}: ${r.status} ${r.data?.fel ?? ''}`, { ide: i.id });
        continue;
      }
      // Svaret ska synas för den som lämnade idén, annars är det inget svar.
      const del = await v.gor('GET', `/api/projekt/del/${i.nyckel}`, undefined, { fårMisslyckas: true });
      const sedd = (del.data?.ideer || []).find((x) => x.id === i.id);
      if (sedd && !sedd.anteckning)
        v.notera('svaret syntes inte på sidan',
          'Idén svarades på men delen visar inget svar', { ide: i.id, del: i.nyckel });
    }

    // Och läget flyttas framåt. Statusen sätts en gång när delen sås och
    // kunde innan dess aldrig ändras – rutten fanns, ingen knapp ledde dit.
    const ORDNING = ['ide', 'planerad', 'byggs', 'provas', 'i_drift'];
    const kandidat = v.db.prepare(
      "SELECT nyckel, status FROM projektdel WHERE aktiv=1 AND status <> 'i_drift' ORDER BY ordning LIMIT 1")
      .all()[0];
    if (kandidat) {
      const nasta = ORDNING[ORDNING.indexOf(kandidat.status) + 1] || 'i_drift';
      const r = await v.gor('PUT', `/api/projekt/del/${kandidat.nyckel}`, {
        status: nasta,
        planerad_start: dag(d - 20),
        planerad_klar: dag(d + 30),
        ...(nasta === 'i_drift' ? { driftsatt: idag } : {}),
        beslutad: true,
      }, { fårMisslyckas: true });
      if (!r.ok)
        v.notera('projektdelens läge gick inte att flytta',
          `${vem}: ${r.status} ${r.data?.fel ?? ''}`, { del: kandidat.nyckel, nasta });
      else if (r.data.status !== nasta)
        v.notera('statusen tog inte',
          `Bad om ${nasta}, fick ${r.data.status}`, { del: kandidat.nyckel });
    }

    // Tidplanen ska gå att läsa, och säga om datumen är beslutade.
    const plan = await v.gor('GET', '/api/projekt/tidplan', undefined, { fårMisslyckas: true });
    if (plan.ok && plan.data.beslutad === undefined)
      v.notera('tidplanen säger inte om den är beslutad',
        'En plan utan det ordet läses som ett löfte', {});
  }
}

async function styrelsen(v, d, idag) {
  const cykel = d % 30;

  // Dag 1 i cykeln: mötet läggs upp, 21 dagar fram. Då är fristen god.
  if (cykel === 1) {
    v.somm('lotta');
    const m = await v.gor('POST', '/api/moten', {
      datum: dag(d + 21), start: '18:30', plats: 'Klubbstugan',
    }, { fårMisslyckas: true });
    if (!m.ok) {
      v.notera('sekreteraren fick inte lägga upp ett möte',
        `${m.status}: ${m.data?.fel ?? ''}`, {});
      return;
    }
    if (!(m.data.punkter || []).length)
      v.notera('tom dagordning', 'Ett nytt styrelsemöte fick ingen standarddagordning', { mote: m.data.id });

    // Det som är öppet i backen hör hemma på dagordningen. Ett ärende som
    // ligger kvar i tre månader är precis vad styrelsen ska se.
    const gamla = v.db.prepare(
      `SELECT id, titel FROM arende WHERE status IN ('ny','bekraftad','pagar')
        ORDER BY prioritet, id LIMIT 2`).all();
    for (const a of gamla)
      await v.gor('POST', `/api/moten/${m.data.id}/punkter`, {
        rubrik: a.titel, slag: 'beslut', arende_id: a.id,
        underlag: 'Ur ärendelistan.',
      }, { fårMisslyckas: true });

    await v.gor('POST', `/api/moten/${m.data.id}/kalla-styrelsen`, {}, { fårMisslyckas: true });
  }

  // Dag 8: kallelsen går ut. 14 dagar kvar, fristen är 7 – ska gå igenom.
  if (cykel === 8) {
    v.somm('lotta');
    const m = kommandeMote(v, idag);
    if (m) {
      const ut = await v.gor('POST', `/api/moten/${m.id}/kallelse`, {}, { fårMisslyckas: true });
      if (!ut.ok)
        v.notera('kallelsen gick inte ut',
          `Med 14 dagar kvar och 7 dagars frist: ${ut.status} ${ut.data?.fel ?? ''}`, { mote: m.id });
      else if (ut.data.sen)
        v.notera('fristen räknas fel',
          'Kallelsen märktes som sen trots fjorton dagars framförhållning', { mote: m.id });
    }
  }

  // Dag 22: mötet hålls. Anteckningar, beslut, och så justeras det.
  if (cykel === 22) {
    v.somm('lotta');
    const m = v.db.prepare(
      "SELECT id FROM mote WHERE status IN ('planerat','kallat') AND datum <= ? ORDER BY datum LIMIT 1")
      .all(idag)[0];
    if (!m) return;
    const helt = await v.gor('GET', `/api/moten/${m.id}`, undefined, { fårMisslyckas: true });
    if (!helt.ok) return;

    await v.gor('PUT', `/api/moten/${m.id}`, { status: 'genomfort' }, { fårMisslyckas: true });

    // Anteckning under varje punkt, och ett beslut under varje
    // beslutspunkt – annars vägras justeringen, med flit.
    const ansvariga = v.db.prepare(
      "SELECT id FROM medlem WHERE anvandarnamn IN ('jonas','annika','karin','mikael')").all();
    for (const punkt of helt.data.punkter) {
      await v.gor('PUT', `/api/moten/punkter/${punkt.id}`, {
        anteckning: `Punkten föredrogs och diskuterades (dag ${d}).`,
      }, { fårMisslyckas: true });
      if (punkt.slag !== 'beslut') continue;
      await v.gor('POST', `/api/moten/${m.id}/beslut`, {
        // Punkten måste med: ett beslut som inte hänger på sin punkt
        // lämnar beslutspunkten tom, och då vägras justeringen. Den
        // första körningen missade det här och fick precis det felet.
        punkt_id: punkt.id,
        rubrik: punkt.rubrik,
        text: `Styrelsen beslutar att gå vidare med ${punkt.rubrik.toLowerCase()}.`,
        rostning: 'enhälligt',
        ansvarig_id: valj(ansvariga).id,
        deadline: dag(d + 25),
      }, { fårMisslyckas: true });
    }

    // Justeraren får inte vara sekreteraren. Hela poängen med justeringen.
    const annan = v.db.prepare(
      "SELECT id FROM medlem WHERE anvandarnamn='mikael'").all()[0];
    if (annan) await v.gor('PUT', `/api/moten/${m.id}`, { justerare_id: annan.id }, { fårMisslyckas: true });

    const just = await v.gor('POST', `/api/moten/${m.id}/justera`, {}, { fårMisslyckas: true });
    if (!just.ok)
      v.notera('protokollet gick inte att justera', `${just.status}: ${just.data?.fel ?? ''}`, { mote: m.id });
    else {
      // Och nu ska det vara omöjligt att skriva om.
      const om = await v.gor('PUT', `/api/moten/${m.id}`, { plats: 'Någon annanstans' }, { fårMisslyckas: true });
      if (om.ok)
        v.notera('justerat protokoll gick att ändra',
          'Ett justerat protokoll ska inte gå att skriva om', { mote: m.id });
    }
  }

  // Varje vecka: de ansvariga bockar av det de gjort. Det är den enda
  // mekanism som gör beslutslistan sann, och den som oftast glöms.
  if (d % 7 === 3) {
    for (const vem of ['jonas', 'annika', 'karin', 'mikael']) {
      v.somm(vem);
      const lista = await v.gor('GET', '/api/moten/beslut', undefined, { fårMisslyckas: true });
      if (!lista.ok) continue;
      const mina = (lista.data.beslut || []).filter((b) => b.ansvarig === namnFor(v, vem));
      for (const b of mina) {
        if (!ibland(0.4)) continue;
        const r = await v.gor('PUT', `/api/moten/beslut/${b.id}`, {
          status: ibland(0.6) ? 'klart' : 'pagar',
          uppfoljning: 'Åtgärdat.',
        }, { fårMisslyckas: true });
        if (!r.ok)
          v.notera('den ansvarige fick inte följa upp sitt beslut',
            `${vem}: ${r.status} ${r.data?.fel ?? ''}`, { beslut: b.id });
      }
    }
  }

  // Ordföranden läser listan inför varje möte. Ett beslut utan ansvarig
  // står inte i någons lista, och det ska synas i hennes siffror.
  if (d % 30 === 20) {
    v.somm('annika');
    const lista = await v.gor('GET', '/api/moten/beslut', undefined, { fårMisslyckas: true });
    if (lista.ok) {
      const utan = (lista.data.beslut || []).filter((b) => !b.ansvarig_id);
      if (utan.length)
        v.notera('beslut utan ansvarig',
          `${utan.length} beslut ligger öppna utan att någon äger dem`,
          { exempel: utan.slice(0, 3).map((b) => b.rubrik) });
    }
  }

  // Den som fått ett beslut på sig äger uppföljningen – men inte lydelsen.
  // Mikael är ledamot: han ser hela protokollet och ska bocka av sitt eget
  // uppdrag, men vad styrelsen beslutade formulerar han inte om för att
  // uppgiften blev obekväm. Spärren fanns inte: `egen` hoppade över
  // skrivkravet och lydelsen var bara låst av justeringen.
  if (d % 11 === 5) {
    v.somm('mikael');
    const lista = await v.gor('GET', '/api/moten/beslut', undefined, { fårMisslyckas: true });
    const mina = (lista.data?.beslut || []).filter((b) => b.ansvarig === namnFor(v, 'mikael'));
    if (mina.length) {
      const b = valj(mina);
      for (const [falt, varde] of [['rubrik', 'Något helt annat'], ['belopp_ore', 1], ['utfall', 'avslag']]) {
        const r = await v.anrop('PUT', `/api/moten/beslut/${b.id}`, { [falt]: varde });
        if (r.ok)
          v.notera('lydelsen gick att skriva om',
            `Den ansvarige ändrade beslutets ${falt} utan att föra protokollet`,
            { beslut: b.id, falt, varde });
        else if (r.status !== 403)
          v.notera('fel avslag på lydelseändring',
            `Väntade 403, fick ${r.status}: ${r.data?.fel ?? ''}`, { beslut: b.id, falt });
      }
      // Men uppföljningen ska gå igenom, i samma andetag.
      const upp = await v.gor('PUT', `/api/moten/beslut/${b.id}`, {
        status: 'pagar', uppfoljning: 'Påbörjat, återkommer.',
      }, { fårMisslyckas: true });
      if (!upp.ok)
        v.notera('den ansvarige fick inte följa upp sitt beslut',
          `mikael: ${upp.status} ${upp.data?.fel ?? ''}`, { beslut: b.id });
    }
  }

  // Ett förslag avslås ibland i efterhand – protokollet rättas innan det
  // justeras. Då ska beslutet sluta vara en uppgift. Gjorde det inte:
  // POST satte avskrivet på utfallet, PUT gjorde det inte, och avslagna
  // förslag låg kvar i beslutslistan som något någon skulle göra.
  if (d % 17 === 9) {
    v.somm('lotta');
    const oppna = v.db.prepare(
      `SELECT b.id FROM beslut b JOIN mote m ON m.id=b.mote_id
        WHERE b.status='oppet' AND b.utfall='bifall' AND m.status <> 'justerat' LIMIT 1`).all();
    if (oppna.length) {
      const r = await v.gor('PUT', `/api/moten/beslut/${oppna[0].id}`, { utfall: 'avslag' },
        { fårMisslyckas: true });
      if (r.ok && r.data.status !== 'avskrivet')
        v.notera('avslaget beslut bevakas som uppgift',
          `Utfallet är avslag men statusen står kvar som ${r.data.status}`, { beslut: oppna[0].id });
      if (r.ok && !r.data.varning)
        v.notera('avskrivningen sades inte ut',
          'Statusen ändrades av utfallet utan att svaret nämnde det', { beslut: oppna[0].id });
    }
  }
}

/** Nästa möte som ännu inte hållits. */
const kommandeMote = (v, idag) =>
  v.db.prepare(
    "SELECT id, datum FROM mote WHERE status IN ('planerat','kallat') AND datum >= ? ORDER BY datum LIMIT 1")
    .all(idag)[0];

/** Namnet bakom ett användarnamn, för att matcha beslutslistans `ansvarig`. */
const namnFor = (v, anvandarnamn) =>
  v.db.prepare('SELECT namn FROM medlem WHERE anvandarnamn=?').all(anvandarnamn)[0]?.namn;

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

  await kioskenStangerDagen(v);
}

/**
 * Fiket arbetar av kön.
 *
 * Utan det här steget sålde simuleringen i nittio dygn utan att någonsin
 * laga eller lämna ut något. Luckan visade till slut 369 beställningar att
 * laga, den äldsta tvåtusen timmar gammal, och sidan som ska vara dagens
 * arbetsyta var obrukbar. Det var inte fel i Backis – det var en
 * simulering som bara spelade halva kiosken.
 *
 * Gårdagens och äldre beställningar lämnar kön helt: en kanelbulle från i
 * förrgår är hämtad eller avbruten, aldrig "tillagas". Dagens får ligga
 * kvar till en del, för en lucka mitt i passet har alltid några på gång.
 */
async function kioskenStangerDagen(v) {
  v.somm('kiosk');
  const kassa = await v.gor('GET', '/api/fik/kassa');
  const oppna = kassa.data?.oppna || [];
  const idag = kassa.data?.datum;
  for (const o of oppna) {
    const gammal = String(o.skapad || '').slice(0, 10) !== idag;
    if (!gammal && ibland(0.4)) continue;        // några är på gång i luckan
    // Den som inte betalat när hen hämtar betalar i luckan.
    const betalsatt = o.betald_tid ? undefined
      : (o.betalsatt && o.betalsatt !== 'ej_betald' ? o.betalsatt : valj(['kontant', 'swish', 'kort']));
    // Några hämtas aldrig. Det händer, och de ska gå att skilja från de
    // som står kvar för att ingen rört dem.
    const slut = gammal && ibland(0.05) ? 'avbruten' : 'hamtad';
    await v.gor('PUT', `/api/fik/kassa/order/${o.id}`,
      slut === 'avbruten' ? { status: 'avbruten' } : { status: 'hamtad', betalsatt },
      { fårMisslyckas: true });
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
  await v.gor('POST', `/api/utlagg/${u.data.id}/godkann`, {}, { fårMisslyckas: true });
  if (ibland(0.7)) await v.gor('POST', `/api/utlagg/${u.data.id}/betala`, {}, { fårMisslyckas: true });
}

async function arendena(v, p) {
  if (ibland(0.3)) {
    v.somm(valj(['annika', 'per', 'tobias']));
    await v.gor('POST', '/api/arenden', {
      rubrik: valj(['Liften låter', 'Lampa trasig vid nedfarten', 'Snökanon 3 startar inte']),
      beskrivning: 'Upptäckt under ronden.',
      prioritet: valj(['lag', 'normal', 'hog']),
    }, { fårMisslyckas: true });
  }
  await arendenaArbetasAv(v);
}

/**
 * Någon tar hand om det som anmälts.
 *
 * Simuleringen anmälde fel i nittio dygn och lagade aldrig ett enda.
 * Ärendesidan visade till slut åttiotre nya ärenden och åtta avslutade,
 * vilket inte säger något om Backis utan om en simulering som bara spelade
 * halva arbetet. En förening som fungerar stänger det den öppnar.
 */
async function arendenaArbetasAv(v) {
  v.somm('jonas');
  const lista = await v.gor('GET', '/api/arenden?status=ny', undefined, { fårMisslyckas: true });
  const nya = (lista.data?.arenden || lista.data || []).filter((a) => a.status === 'ny');
  // Två om dagen: kön ska krympa utan att en dag ser ut som en storstädning.
  for (const a of nya.slice(0, 2)) {
    const vem = valj(['jonas', 'annika', 'per']);
    v.somm(vem);
    await v.gor('PUT', `/api/arenden/${a.id}`, { status: 'pagar', ansvarig_id: null }, { fårMisslyckas: true });
    await v.gor('POST', `/api/arenden/${a.id}/handelse`, { text: 'Tittat på det. Går att laga med det vi har.' }, { fårMisslyckas: true });
    if (ibland(0.7))
      await v.gor('PUT', `/api/arenden/${a.id}`, { status: 'stangd' }, { fårMisslyckas: true });
  }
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
