// Frö: grunddata för HAK:s backe. Kör med --nollstall för att börja om.
//
// Nollställningen tar bort hela databasfilen och bygger upp den på nytt.
// Bokföringen går med flit inte att tömma rad för rad – verifikationer och
// behandlingshistorik har triggrar som vägrar både UPDATE och DELETE.
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const nollstall = process.argv.includes('--nollstall');

/**
 * Lösenordet grunddatats konton får.
 *
 * Står som en konstant och inte inskrivet på raden, för att det ska gå
 * att se på ett ställe vad en färsk databas har för dörr. Det är ett
 * DEMOLÖSENORD: det står i ett publikt repo, och en förening med
 * riktiga medlemmar ska byta det innan matrikeln fylls i – se
 * scripts/satt-losen.mjs.
 */
const GRUNDLOSEN = process.env.HAK_GRUNDLOSEN || 'hak2027';

// Fröet kan läggas i vilken förening som helst: --forening <nyckel>.
const valdForening = (() => {
  const i = process.argv.indexOf('--forening');
  return i > 0 ? process.argv[i + 1] : null;
})();
const { forening: hamtaForening, standardforening } = await import('./foreningar.mjs');
const foreningen = valdForening ? hamtaForening(valdForening) : standardforening();
if (!foreningen) {
  console.error(`Föreningen ${valdForening} finns inte. Se npm run foreningar.`);
  process.exit(1);
}
const sokvag = foreningen.databas;
console.log(`Förening: ${foreningen.namn} (${sokvag})`);

if (nollstall && sokvag !== ':memory:') {
  for (const fil of [sokvag, `${sokvag}-wal`, `${sokvag}-shm`])
    if (existsSync(fil)) {
      rmSync(fil);
      console.log(`Tog bort ${fil}`);
    }
}

const dbmodul = await import('./db.mjs');
const { ROT } = dbmodul;
const handtag = dbmodul.oppna(sokvag);
const { alla, en, kor, spara, transaktion } = dbmodul;
const db = handtag;

// Allt som följer körs i föreningens skal, så att varje skrivning hamnar i
// dess databas även när plattformen bär flera.
const { medSkal } = dbmodul;
const iForeningen = (fn) => medSkal({ db: handtag, forening: foreningen }, fn);
const { hasha } = await import('./auth.mjs');
const { passSlag, plusDagar, veckodag } = await import('./tid.mjs');
const { CHECKLISTMALLAR } = await import('./checklistdata.mjs');
const { standardperiod } = await import('./jour.mjs');
const { stampel } = await import('./tid.mjs');

const fanns = en('SELECT count(*) AS n FROM medlem').n;
if (fanns && !nollstall) {
  console.log(`Databasen har redan ${fanns} medlemmar. Kör med --nollstall för att skriva om.`);
  process.exit(0);
}

const IDAG = new Date().toLocaleDateString('sv-SE');

iForeningen(() => transaktion(() => {
  // ---------- Medlemmar ----------
  const medlemmar = [
    ['jonas', 'Jonas Lindqvist', 'anlaggningsansvarig', 'jonas@example.com', 0, []],
    ['medlem', 'Medlem Medlemsson', 'medlem', 'medlem@example.com', null, []],
    ['hugo', 'Hugo Wikström', 'admin', 'proj@nattviken.com', 0, []],
    ['annika', 'Annika Sund', 'backansvarig', 'annika@example.com', null, ['backansvarig', 'stora-backen', 'lilla-backen']],
    ['per', 'Per Åkerlund', 'backansvarig', 'per@example.com', null, ['backansvarig', 'snolaggning', 'stora-backen']],
    ['karin', 'Karin Holm', 'medlem', 'karin@example.com', null, ['fik', 'uthyrning']],
    ['stefan', 'Stefan Berg', 'medlem', 'stefan@example.com', null, ['snolaggning', 'stora-backen', 'bandet']],
    ['lotta', 'Lotta Nyberg', 'medlem', 'lotta@example.com', null, ['fik']],
    ['mikael', 'Mikael Ek', 'medlem', 'mikael@example.com', null, ['uthyrning', 'bandet']],
    ['sara', 'Sara Lund', 'medlem', 'sara@example.com', null, []],
    ['tobias', 'Tobias Nord', 'medlem', 'tobias@example.com', null, ['snolaggning', 'lilla-backen']],
    ['emma', 'Emma Dahl', 'medlem', 'emma@example.com', null, ['fik', 'bandet']],
    ['johan', 'Johan Vikner', 'medlem', 'johan@example.com', null, ['stora-backen', 'lilla-backen']],
    ['helena', 'Helena Strand', 'medlem', 'helena@example.com', 12, ['fik', 'uthyrning']],
    ['anders', 'Anders Molin', 'medlem', 'anders@example.com', null, ['snolaggning', 'bandet']],
    ['ingrid', 'Ingrid Sjöberg', 'medlem', 'ingrid@example.com', null, []],
    // Funktionskonton: en inloggning per uppdrag i klubben.
    ['ordforande', 'Ordförande', 'anlaggningsansvarig', 'ordforande@example.com', 0, []],
    ['kassor', 'Kassör', 'medlem', 'kassor@example.com', 0, []],
    ['admin', 'Administratör', 'admin', 'admin@example.com', 0, []],
    ['kiosk', 'Kiosken', 'medlem', 'kiosk@example.com', 0, ['fik']],
    ['uthyrning', 'Skiduthyrningen', 'medlem', 'uthyrning@example.com', 0, ['uthyrning']],
    ['tranare', 'Tränare U10', 'tranare', 'u10@example.com', 0, []],
    ['freeski', 'Tränare Freeski', 'tranare', 'freeski@example.com', 0, []],
    ['fis', 'Tränare FIS', 'tranare', 'fis@example.com', 0, []],
  ];
  // Funktionskontona är inloggningar, inte människor: de ska inte
  // debiteras medlemsavgift. Listan är de åtta sista raderna ovan.
  const FUNKTIONSKONTON = new Set([
    'ordforande', 'kassor', 'admin', 'kiosk', 'uthyrning', 'tranare', 'freeski', 'fis',
  ]);
  const mid = {};
  for (const [i, [anv, namn, roll, epost, kvot, komp]] of medlemmar.entries())
    mid[anv] = spara('medlem', {
      anvandarnamn: anv, namn, roll, epost,
      losenordshash: hasha(GRUNDLOSEN),
      kvot_timmar: kvot,
      kategori: FUNKTIONSKONTON.has(anv) ? 'funktion' : 'aktiv',
      kompetens: JSON.stringify(komp),
      // Påhittade nummer i 070-serien, så att "ring den som har bandet"
      // går att visa. Byts mot riktiga när matrikeln fylls i.
      telefon: `070-${String(1000000 + i * 1111).slice(0, 3)} ${String(10 + i).slice(0, 2)} ${String(40 + i).slice(0, 2)}`,
    });

  // ---------- Områden ----------
  const omr = {};
  for (const [i, [namn, slag]] of [
    ['Stora backen', 'backe'], ['Lilla backen', 'backe'], ['Bandet', 'lift'],
    ['Stora liften', 'lift'], ['Teknikliften', 'lift'], ['Lilla liften', 'lift'],
    ['Fiket', 'byggnad'], ['Skiduthyrningen', 'byggnad'],
    ['Pumphuset', 'byggnad'],
  ].entries())
    omr[namn] = spara('omrade', { namn, slag, ordning: i });

  // ---------- Utrustning ----------
  const utr = {};
  const laggTill = (namn, typ, omrade, placering, extra = {}) =>
    (utr[namn] = spara('utrustning', {
      namn, typ, omrade_id: omr[omrade], placering,
      ordning: Object.keys(utr).length, ...extra,
    }));
  // Maskinerna. Namnen säger vad de är – inte var de står; det är
  // positionernas sak.
  laggTill('Fläkt 1', 'flakt', 'Stora backen', null, {
    munstycken: 24, tillverkare: 'Snökraft', modell: 'FK-200', serienummer: 'SK-4411',
  });
  laggTill('Fläkt 2', 'flakt', 'Stora backen', null, {
    munstycken: 24, tillverkare: 'Snökraft', modell: 'FK-200', serienummer: 'SK-4412',
  });
  laggTill('Fläkt 3', 'flakt', 'Lilla backen', null, {
    munstycken: 18, tillverkare: 'Snökraft', modell: 'FK-180', serienummer: 'SK-3307',
  });
  // Klubbens tio Lenkokanoner, numrerade som maskiner.
  for (let i = 1; i <= 10; i++)
    laggTill(`Lenko ${i}`, 'flakt', null, null, {
      munstycken: 21, tillverkare: 'Lenko', serienummer: `LK-${2200 + i}`,
    });

  // Lansarna av olika fabrikat. Flera av samma sort, numrerade var för sig.
  for (let i = 1; i <= 4; i++)
    laggTill(`V3-lans ${i}`, 'lans', null, null, { munstycken: 12, modell: 'V3' });
  for (let i = 1; i <= 3; i++)
    laggTill(`Nessy ${i}`, 'lans', null, null, { munstycken: 12, modell: 'Nessy Land' });
  for (let i = 1; i <= 2; i++)
    laggTill(`Innosnow Cobra ${i}`, 'lans', null, null, {
      munstycken: 10, tillverkare: 'Innosnow', modell: 'Cobra',
    });
  laggTill('Pumpstation 1', 'pumpstation', 'Pumphuset', 'Pumphuset, huvudpump');
  laggTill('Kompressor 1', 'kompressor', 'Pumphuset', 'Pumphuset, tryckluft');
  laggTill('Stora liften', 'lift', 'Stora liften', 'Släplift, 420 m');
  laggTill('Teknikliften', 'lift', 'Teknikliften', 'Släplift, teknikbacken');
  laggTill('Lilla liften', 'lift', 'Lilla liften', 'Släplift, lilla backen');
  laggTill('Transportbandet', 'band', 'Bandet', 'Nedre delen av lilla backen');
  laggTill('Pistmaskin', 'pistmaskin', 'Stora backen', 'Garaget');

  // ---------- Positioner i backen ----------
  // Platsen är fast: vattenuttaget, elen och slangdragningen hör till den.
  // Maskinen som står där byts mellan säsonger och ibland mitt i.
  const plats = {};
  const laggPlats = (nummer, namn, slag, omrade, placering, extra = {}) =>
    (plats[namn] = spara('snoplats', {
      nummer, namn, slag, omrade_id: omr[omrade], placering,
      ordning: Object.keys(plats).length, ...extra,
    }));

  for (let i = 1; i <= 8; i++)
    laggPlats(i, `Lans ${i}`, 'lans', 'Stora backen', `Stora backen, ${i * 120} m från toppen`, {
      meter_fran_topp: i * 120, vattenuttag: `V${i}`, elanslutning: `E${i}`,
    });
  for (let i = 9; i <= 12; i++)
    laggPlats(i, `Lans ${i}`, 'lans', 'Lilla backen', `Lilla backen, position ${i - 8}`, {
      meter_fran_topp: (i - 8) * 90, vattenuttag: `V${i}`, elanslutning: `E${i}`,
    });
  for (let i = 1; i <= 6; i++)
    laggPlats(i, `Fläktplats ${i}`, 'flakt', i <= 4 ? 'Stora backen' : 'Lilla backen',
      i <= 4 ? `Stora backen, fläktläge ${i}` : `Lilla backen, fläktläge ${i - 4}`,
      { vattenuttag: `FV${i}`, elanslutning: `FE${i}` });

  // Uppställningen just nu. Lansplatserna 1–9 är besatta, resten står tomma
  // tills snöläggningen drar i gång på allvar.
  const stallUppFro = (platsnamn, maskinnamn, dagarSedan) =>
    spara('uppstallning', {
      snoplats_id: plats[platsnamn],
      utrustning_id: utr[maskinnamn],
      fran: `${plusDagar(IDAG, -dagarSedan)} 09:00`,
      av_id: mid.per,
    });

  for (const [platsnamn, maskinnamn, dagar] of [
    ['Lans 1', 'V3-lans 1', 40], ['Lans 2', 'Nessy 1', 40], ['Lans 3', 'V3-lans 2', 40],
    ['Lans 5', 'V3-lans 3', 38], ['Lans 6', 'Innosnow Cobra 1', 38],
    ['Lans 7', 'V3-lans 4', 35], ['Lans 8', 'Nessy 3', 35], ['Lans 9', 'Innosnow Cobra 2', 35],
    ['Fläktplats 1', 'Lenko 1', 45], ['Fläktplats 2', 'Lenko 2', 45],
    ['Fläktplats 3', 'Lenko 3', 45], ['Fläktplats 4', 'Fläkt 1', 45],
    ['Fläktplats 5', 'Lenko 4', 42], ['Fläktplats 6', 'Fläkt 3', 42],
  ])
    stallUppFro(platsnamn, maskinnamn, dagar);

  // Lans 4 hade V3-lansen först och fick en Nessy i stället. Historiken är
  // poängen: felen på V3:an följer med den till lans 7, medan läckaget i
  // kopplingen stannar på lans 4.
  spara('uppstallning', {
    snoplats_id: plats['Lans 4'], utrustning_id: utr['V3-lans 4'],
    fran: `${plusDagar(IDAG, -60)} 09:00`, till: `${plusDagar(IDAG, -38)} 09:00`, av_id: mid.per,
  });
  spara('uppstallning', {
    snoplats_id: plats['Lans 4'], utrustning_id: utr['Nessy 2'],
    fran: `${plusDagar(IDAG, -38)} 09:00`, av_id: mid.per,
  });

  // ---------- Checklistor ----------
  let mallordning = 0;
  // Punkt: [text, svarstyp, enhet, hjalptext, obligatorisk, sakerhetskritisk]
  const mall = (namn, omfattning, nyckel, intervall, beskrivning, punkter, position_nyckel = null, extra = {}) => {
    const id = spara('checklistmall', {
      namn, omfattning, intervall, beskrivning, position_nyckel,
      utrustningstyp: omfattning === 'utrustningstyp' ? nyckel : null,
      omrade_id: omfattning === 'omrade' ? omr[nyckel] : null,
      rondtyp: extra.rondtyp || null,
      platsslag: extra.platsslag || null,
      kraver_kvittens: extra.kvittens ? 1 : 0,
      ordning: mallordning++,
    });
    for (const [i, p] of punkter.entries())
      spara('checklistpunkt', {
        mall_id: id, ordning: i, text: p[0],
        svarstyp: p[1] || 'bock', enhet: p[2] || null,
        hjalptext: p[3] || null, obligatorisk: p[4] === false ? 0 : 1,
        sakerhetskritisk: p[5] === true ? 1 : 0,
      });
    return id;
  };

  // Rutinerna bor i checklistdata.mjs, delade med migreringsskriptet:
  // en förening som redan är i drift ska kunna få de nya listorna utan
  // att databasen nollställs.
  for (const m of CHECKLISTMALLAR)
    mall(m.namn, m.omfattning, m.nyckel, m.intervall, m.beskrivning, m.punkter,
         m.position_nyckel, m.extra);

  // ---------- Positioner ----------
  const pos = {};
  for (const [i, [nyckel, namn, kortnamn, farg, kravs]] of [
    ['backansvarig', 'Backansvarig', 'BACK', '#d98b45', 'backansvarig'],
    ['stora-backen', 'Stora backen', 'STOR', '#5b8ac6', null],
    ['lilla-backen', 'Lilla backen', 'LILL', '#67a97f', null],
    ['bandet', 'Bandet', 'BAND', '#8e7cc3', null],
    ['fik', 'Fiket', 'FIK', '#c96d8b', null],
    ['uthyrning', 'Skiduthyrning', 'UTH', '#4fa3a5', null],
    ['snolaggning', 'Snöläggning', 'SNÖ', '#6c8ebf', null],
    ['extra', 'Extra resurs', 'EXTRA', '#8a8f98', null],
  ].entries())
    pos[nyckel] = spara('position', { nyckel, namn, kortnamn, farg, ordning: i, kravs_roll: kravs });

  // ---------- Säsong ----------
  spara('sasong', {
    namn: '2026/27', start: '2026-10-01', slut: '2027-04-30',
    kvot_timmar: 20, kvot_nattpass: 2, aktiv: 1,
  });

  // ---------- Pass: fem veckor framåt ----------
  const nyttPass = (datum, start, slut, nyckel, behov, anteckning = null) =>
    spara('pass', {
      datum, start, slut, position_id: pos[nyckel], behov,
      slag: passSlag(start, slut), publicerad: 1, anteckning,
      vikt: passSlag(start, slut) === 'natt' ? 1.5 : 1,
    });

  for (let d = 0; d < 35; d++) {
    const datum = plusDagar(IDAG, d);
    const dag = veckodag(datum);
    const helg = dag >= 5;
    // Snöläggning körs natt, hela veckan under kalla perioder.
    nyttPass(datum, '22:00', '02:00', 'snolaggning', 2, 'Nattpass snöläggning');
    nyttPass(datum, '06:00', '10:00', 'snolaggning', 1, 'Morgontillsyn lansar och fläktar');
    if (helg) {
      nyttPass(datum, '09:00', '13:00', 'backansvarig', 1);
      nyttPass(datum, '13:00', '17:00', 'backansvarig', 1);
      nyttPass(datum, '09:30', '13:30', 'stora-backen', 2);
      nyttPass(datum, '13:30', '17:00', 'stora-backen', 2);
      nyttPass(datum, '09:30', '13:30', 'lilla-backen', 1);
      nyttPass(datum, '13:30', '17:00', 'lilla-backen', 1);
      nyttPass(datum, '09:30', '13:30', 'bandet', 1);
      nyttPass(datum, '13:30', '17:00', 'bandet', 1);
      nyttPass(datum, '09:00', '13:30', 'fik', 2);
      nyttPass(datum, '13:30', '17:30', 'fik', 2);
      nyttPass(datum, '09:00', '13:30', 'uthyrning', 1);
      nyttPass(datum, '13:30', '17:30', 'uthyrning', 1);
      nyttPass(datum, '10:00', '15:00', 'extra', 1, 'Vid behov');
    } else if (dag >= 1 && dag <= 4) {
      // Kvällsåkning tisdag–fredag.
      nyttPass(datum, '17:00', '21:00', 'backansvarig', 1);
      nyttPass(datum, '17:00', '21:00', 'stora-backen', 1);
      nyttPass(datum, '17:00', '21:00', 'lilla-backen', 1);
      nyttPass(datum, '17:00', '21:00', 'fik', 1);
      nyttPass(datum, '17:00', '21:00', 'bandet', 1);
    }
  }

  // ---------- Några bokningar, så rutnätet inte är tomt ----------
  const passFor = (datum, nyckel) =>
    alla('SELECT * FROM pass WHERE datum=? AND position_id=? ORDER BY start', datum, pos[nyckel]);
  const boka = (datum, nyckel, anv, i = 0, status = 'bokad') => {
    const p = passFor(datum, nyckel)[i];
    if (p) spara('bokning', { pass_id: p.id, medlem_id: mid[anv], status, kalla: 'sjalv' });
  };
  for (let d = 0; d < 14; d++) {
    const datum = plusDagar(IDAG, d);
    const dag = veckodag(datum);
    if (dag >= 5) {
      boka(datum, 'backansvarig', d % 2 ? 'annika' : 'per');
      boka(datum, 'fik', 'karin');
      boka(datum, 'fik', 'lotta', 1);
      boka(datum, 'uthyrning', 'mikael');
      boka(datum, 'stora-backen', 'johan');
    }
    if (d % 3 === 0) boka(datum, 'snolaggning', 'stefan');
    if (d % 4 === 0) boka(datum, 'snolaggning', 'tobias', 1);
  }

  // ---------- Otillgänglighet ----------
  spara('otillganglighet', { medlem_id: mid.sara, fran: plusDagar(IDAG, 3), till: plusDagar(IDAG, 10), orsak: 'Bortrest' });
  spara('otillganglighet', { medlem_id: mid.emma, fran: plusDagar(IDAG, 1), till: plusDagar(IDAG, 2), orsak: 'Jobbresa' });

  // ---------- Genomförda insatser ----------
  for (const [anv, timmar, slag, bes] of [
    ['annika', 8, 'arbetsdag', 'Höstarbetsdag: röjning och stolpflytt'],
    ['per', 10, 'snolaggning', 'Förberedelse pumphus och slangdragning'],
    ['karin', 4, 'arbetsdag', 'Städning fik'],
    ['stefan', 6, 'snolaggning', 'Slangdragning stora backen'],
    ['johan', 4, 'arbetsdag', 'Målning av liftstolpar'],
    ['mikael', 5, 'arbetsdag', 'Service av hyrskidor'],
  ])
    spara('insats', { medlem_id: mid[anv], datum: plusDagar(IDAG, -12), timmar, slag, beskrivning: bes });

  // ---------- Snöpass och mätningar ----------
  const snopassId = spara('snopass', {
    start: `${plusDagar(IDAG, -1)} 21:30`, ansvarig_id: mid.per, status: 'pagar',
    anteckning: 'Första kylan. Kör lans 1–5 och fläktplats 1.',
  });
  // Mätningen görs på en position. Maskinen som står där hämtas ur
  // uppställningen, precis som API:et gör.
  const matning = (timmarBak, platsnamn, temp, fukt, flode, extra = {}) => {
    const t = stampel(new Date(Date.now() - timmarBak * 3.6e6));
    const platsrad = en('SELECT * FROM snoplats WHERE id=?', plats[platsnamn]);
    const star_dar = en(
      'SELECT utrustning_id FROM uppstallning WHERE snoplats_id=? AND till IS NULL',
      plats[platsnamn]
    );
    spara('matning', {
      tid: t, snopass_id: snopassId,
      snoplats_id: plats[platsnamn],
      utrustning_id: star_dar?.utrustning_id ?? null,
      omrade_id: platsrad.omrade_id,
      lufttemp: temp, luftfukt: fukt, vattenflode: flode,
      vattentryck: extra.vattentryck ?? 32, lufttryck: extra.lufttryck ?? 7.2,
      barometer: extra.barometer ?? 1012, vind_styrka: extra.vind ?? 2.5,
      vind_riktning: extra.riktning ?? 'NV', snokvalitet: extra.kvalitet ?? 'normal',
      snodjup: extra.snodjup ?? null,
      anteckning: extra.anteckning ?? null, av_id: mid[extra.av || 'per'],
    });
  };
  // Sista talet är snödjupet vid lansen. Det växer genom natten – det är
  // hela anledningen att lägga snö, och serien ska gå att läsa som den
  // berättelsen.
  const serie = [
    [14, -4.5, 72, 6.2, 34], [12, -5.2, 70, 6.6, 37], [10, -6.1, 66, 7.1, 41],
    [8, -7.4, 61, 7.6, 46], [6, -8.2, 58, 7.8, 52], [4, -7.1, 63, 7.4, 57],
    [2, -5.8, 69, 6.8, 60], [1, -4.9, 74, 6.3, 62],
  ];
  for (const [h, temp, fukt, flode, djup] of serie) {
    matning(h, 'Lans 1', temp, fukt, flode, { snodjup: djup });
    matning(h, 'Lans 3', temp + 0.2, fukt - 1, flode - 0.4, { snodjup: djup - 6 });
    matning(h, 'Fläktplats 1', temp - 0.1, fukt, flode * 3.4,
      { vattentryck: 28, kvalitet: 'torr', av: 'stefan', snodjup: djup + 9 });
  }
  matning(0.5, 'Lans 5', -3.9, 78, 5.4, { kvalitet: 'blot', anteckning: 'Blir blöt snö, drar ner vattnet', av: 'stefan' });

  // ---------- Jourens täckning ----------
  //
  // Vad jouren ska täcka, inte vem som går den. Vem är en fråga om riktiga
  // människor med riktiga telefonnummer, och de kommer från miljön vid
  // uppstart – se sakerstallJour() i server/api/jour.mjs.
  //
  // Dygnet runt medan snön läggs: snöläggningen går om nätterna, och går
  // något sönder klockan tre måste någon gå att nå. Däremellan står backen
  // stilla på natten och jouren är en dagtidsfråga.
  const installning = (nyckel, varde, beskrivning) => spara('installning', { nyckel, varde, beskrivning });
  const period = standardperiod();
  installning('jour_produktion_fran', period.produktion_fran, 'Snöläggningens produktionsperiod börjar – då har jouren dygnet runt');
  installning('jour_produktion_till', period.produktion_till, 'Snöläggningens produktionsperiod slutar');
  installning('jour_dagtid', period.dagtid, 'Jourens täckning utanför produktionsperioden');

  // ---------- Ärenden ----------
  const arende = (titel, data) => {
    const id = spara('arende', {
      titel, skapad_av_id: mid[data.av || 'annika'],
      beskrivning: data.beskrivning, typ: data.typ || 'fel',
      prioritet: data.prioritet || 3, allvarlighet: data.allvarlighet || 'begransar',
      status: data.status || 'ny',
      utrustning_id: data.utrustning ? utr[data.utrustning] : null,
      snoplats_id: data.plats ? plats[data.plats] : null,
      omrade_id: data.omrade ? omr[data.omrade] : null,
      tilldelad_id: data.tilldelad ? mid[data.tilldelad] : null,
      komponent_id: data.komponent ? komp[data.komponent] : null,
      kostnad_ore: data.kostnad_ore || null,
      driftpaverkan: data.driftpaverkan || null,
      deadline: data.deadline || null,
    });
    spara('arendehandelse', { arende_id: id, av_id: mid[data.av || 'annika'], slag: 'kommentar', text: 'Ärendet skapades' });
    if (data.kommentar)
      spara('arendehandelse', { arende_id: id, av_id: mid[data.tilldelad || 'per'], slag: 'kommentar', text: data.kommentar });
    return id;
  };
  // Komponenter och leverantörer: fel ska kunna sättas på backventilen, inte
  // bara på kanonen, annars går återkommande fel inte att se.
  const lev = {};
  for (const [namn, kontakt, telefon, epost] of [
    ['Snökraft AB', 'Reservdelar snökanoner', '060-12 34 56', 'delar@snokraft.test'],
    ['Liftservice Nord', 'Besiktning och lifttillbehör', '0611-22 33 44', 'service@liftnord.test'],
    ['Härnösands Rör', 'Vatten och ventiler', '0611-55 66 77', 'order@harnorör.test'],
  ])
    lev[namn] = spara('leverantor', { namn, kontakt, telefon, epost });

  const komp = {};
  const komponent = (utrustning, namn, slag, leverantor, artikelnummer = null) => {
    const id = spara('komponent', {
      utrustning_id: utr[utrustning], namn, slag,
      leverantor_id: leverantor ? lev[leverantor] : null,
      artikelnummer,
      ordning: Object.keys(komp).length,
    });
    komp[`${utrustning}/${namn}`] = id;
    return id;
  };
  for (const kanon of ['Fläkt 1', 'Fläkt 2', 'Fläkt 3']) {
    komponent(kanon, 'Huvudaggregat', 'motor', 'Snökraft AB');
    komponent(kanon, 'Vattenventil', 'ventil', 'Härnösands Rör', 'HV-22');
    komponent(kanon, 'Luftventil', 'ventil', 'Härnösands Rör', 'HL-18');
    komponent(kanon, 'Backventil', 'ventil', 'Härnösands Rör', 'HB-15');
    komponent(kanon, 'Vattenfilter', 'filter', 'Snökraft AB', 'SF-90');
    komponent(kanon, 'Nukleatorer', 'ovrigt', 'Snökraft AB');
    komponent(kanon, 'Elskåp och kabel', 'el', null);
  }
  for (const lans of ['V3-lans 1', 'V3-lans 2', 'V3-lans 3', 'V3-lans 4',
    'Nessy 1', 'Nessy 2', 'Nessy 3', 'Innosnow Cobra 1', 'Innosnow Cobra 2']) {
    komponent(lans, 'Munstycksring', 'ovrigt', 'Snökraft AB');
    komponent(lans, 'Koppling mot stamledning', 'ovrigt', 'Härnösands Rör', 'HK-40');
    komponent(lans, 'Dräneringsventil', 'ventil', 'Härnösands Rör');
  }
  for (const lift of ['Stora liften', 'Teknikliften', 'Lilla liften']) {
    komponent(lift, 'Drivstation', 'motor', 'Liftservice Nord');
    komponent(lift, 'Nödstoppskrets', 'el', 'Liftservice Nord', 'LN-STOP-2');
    komponent(lift, 'Lina och block', 'ovrigt', 'Liftservice Nord');
    komponent(lift, 'Brytpinnar', 'ovrigt', 'Liftservice Nord', 'LN-BP-6');
  }
  for (let i = 1; i <= 10; i++) {
    komponent(`Lenko ${i}`, 'Huvudaggregat', 'motor', 'Snökraft AB');
    komponent(`Lenko ${i}`, 'Vattenventil', 'ventil', 'Härnösands Rör', 'HV-22');
    komponent(`Lenko ${i}`, 'Vattenfilter', 'filter', 'Snökraft AB', 'SF-90');
    komponent(`Lenko ${i}`, 'Nukleatorer', 'ovrigt', 'Snökraft AB');
    komponent(`Lenko ${i}`, 'Elskåp och kabel', 'el', null);
  }
  komponent('Transportbandet', 'Nödstopp nedre', 'el', 'Liftservice Nord');
  komponent('Transportbandet', 'Bandmatta', 'ovrigt', 'Liftservice Nord');
  komponent('Pumpstation 1', 'Huvudpump', 'motor', 'Härnösands Rör');
  komponent('Pumpstation 1', 'Filterhus', 'filter', 'Härnösands Rör', 'HF-120');
  komponent('Kompressor 1', 'Kompressorpaket', 'motor', 'Snökraft AB');

  // Felet sitter på positionen: det är vattenuttaget som läcker, inte
  // lansen som råkar stå där.
  arende('Läckage i kopplingen vid lans 4', {
    beskrivning: 'Vatten sprutar ur kopplingen mot stamledningen. Positionen är avstängd.',
    typ: 'fel', prioritet: 1, allvarlighet: 'driftstopp', status: 'pagar',
    plats: 'Lans 4', omrade: 'Stora backen', tilldelad: 'per', av: 'stefan',
    driftpaverkan: 'Lans 4 ur drift, produktionen flyttad till lans 5–6',
    kommentar: 'Ny packning beställd, kommer på torsdag.',
  });
  arende('Nödstopp i nedre änden av bandet trögt', {
    beskrivning: 'Går att trycka in men fjädrar inte tillbaka. Säkerhetsrisk.',
    typ: 'risk', prioritet: 1, allvarlighet: 'sakerhetsrisk', status: 'bekraftad',
    utrustning: 'Transportbandet', omrade: 'Bandet', tilldelad: 'annika',
    komponent: 'Transportbandet/Nödstopp nedre',
    driftpaverkan: 'Bandet körs inte förrän nödstoppet är bytt',
  });
  arende('Fläkt 2 oscillerar inte i hela rörelsen', {
    beskrivning: 'Stannar ungefär 20 grader för tidigt åt höger.',
    typ: 'fel', prioritet: 2, allvarlighet: 'begransar', status: 'ny',
    utrustning: 'Fläkt 2', omrade: 'Stora backen', av: 'stefan',
  });
  arende('Kylen i fiket håller inte temperaturen', {
    beskrivning: 'Visade +9 °C vid öppning. Termometer kontrollerad.',
    typ: 'fel', prioritet: 2, allvarlighet: 'begransar', status: 'vantar',
    omrade: 'Fiket', tilldelad: 'karin', av: 'lotta',
  });
  arende('Skylt om avspärrning vid lans 7 saknas', {
    beskrivning: 'Blåste bort. Behöver ny skylt och buntband.',
    typ: 'brist', prioritet: 3, allvarlighet: 'kosmetisk', status: 'ny',
    plats: 'Lans 7', omrade: 'Stora backen',
  });
  arende('Önskemål: fler krokar i uthyrningen', {
    beskrivning: 'Pjäxor hamnar på golvet när det är kö.',
    typ: 'forbattring', prioritet: 4, allvarlighet: 'kosmetisk', status: 'ny',
    omrade: 'Skiduthyrningen', av: 'mikael',
  });
  const stangt = arende('Belysningen i lilla backen blinkade', {
    beskrivning: 'Glappkontakt i stolpe 3.',
    typ: 'fel', prioritet: 2, allvarlighet: 'begransar', status: 'stangd',
    omrade: 'Lilla backen', tilldelad: 'per',
  });
  kor(
    `UPDATE arende SET skapad=?, stangd=?, uppdaterad=? WHERE id=?`,
    `${plusDagar(IDAG, -9)} 18:00`, `${plusDagar(IDAG, -6)} 12:00`, `${plusDagar(IDAG, -6)} 12:00`, stangt
  );

  // ---------- Fel som återkommer ----------
  // Fyra fel på samma backventil under två säsonger. Det är den här
  // historiken som gör att mönstervyn har något att visa – och som i
  // verkligheten är argumentet för att byta hela ventilen.
  for (const [dagarSedan, kostnad, text] of [
    [412, 48000, 'Backventilen på Fläkt 2 läcker tillbaka vid avstängning'],
    [341, 52000, 'Backventilen på Fläkt 2 läcker igen efter 70 drifttimmar'],
    [96, 61500, 'Backventilen på Fläkt 2 läcker, tredje gången'],
    [24, 61500, 'Backventilen på Fläkt 2 läcker på nytt'],
  ]) {
    const id = arende(text, {
      beskrivning: 'Samma ventil som tidigare. Byttes mot ny av samma modell.',
      typ: 'fel', prioritet: 2, allvarlighet: 'driftstopp', status: 'stangd',
      utrustning: 'Fläkt 2', omrade: 'Stora backen', tilldelad: 'per', av: 'stefan',
      komponent: 'Fläkt 2/Backventil', kostnad_ore: kostnad,
    });
    kor(
      `UPDATE arende SET skapad=?, stangd=?, uppdaterad=? WHERE id=?`,
      `${plusDagar(IDAG, -dagarSedan)} 09:00`,
      `${plusDagar(IDAG, -dagarSedan + 3)} 15:00`,
      `${plusDagar(IDAG, -dagarSedan + 3)} 15:00`,
      id
    );
  }

  // ---------- Driftjournal ----------
  // Journalen får en vecka bakåt, så att Jonas ser hur den läses.
  const journalpost = (dagarSedan, klocka, slag, av, text, extra = {}) =>
    spara('driftpost', {
      tid: `${plusDagar(IDAG, -dagarSedan)} ${klocka}`,
      skapad: `${plusDagar(IDAG, -dagarSedan)} ${klocka}`,
      slag, av_id: mid[av], text,
      utrustning_id: extra.utrustning ? utr[extra.utrustning] : null,
      snoplats_id: extra.plats ? plats[extra.plats] : null,
      komponent_id: extra.komponent ? komp[extra.komponent] : null,
      omrade_id: extra.omrade ? omr[extra.omrade] : null,
      kalla: extra.kalla || 'mobil',
      bekraftad: `${plusDagar(IDAG, -dagarSedan)} ${klocka}`,
      bekraftad_av_id: mid[av],
      transkript: extra.transkript || null,
    });

  journalpost(6, '07:40', 'rond', 'annika', 'Lift – före öppning, kvitterad driftklar',
    { utrustning: 'Stora liften', omrade: 'Stora liften' });
  journalpost(5, '22:15', 'atgard', 'stefan',
    'Avisade munstyckena på lans 9 och 10. Snön blev torr igen efteråt.',
    { plats: 'Lans 9', omrade: 'Lilla backen',
      transkript: 'Jag har gått snöronden, lans nio och tio hade isat igen lite men jag avisade dem, allt annat såg bra ut' });
  journalpost(4, '06:20', 'observation', 'per',
    'Ovant ljud från drivstationen vid uppstart. Försvann efter ett par minuter – håll ögonen på den.',
    { utrustning: 'Stora liften', komponent: 'Stora liften/Drivstation', omrade: 'Stora liften' });
  journalpost(3, '23:50', 'matning', 'stefan', 'Mätning vid lans 4: wetbulb −6,2, trycket stabilt',
    { plats: 'Lans 4', omrade: 'Stora backen' });
  journalpost(2, '08:05', 'atgard', 'per',
    'Bytte backventilen på Fläkt 2 igen. Fjärde gången – vi behöver titta på hela ventilhuset.',
    { utrustning: 'Fläkt 2', komponent: 'Fläkt 2/Backventil', omrade: 'Stora backen' });
  journalpost(1, '16:30', 'observation', 'annika',
    'Isfläck vid påstigningen på bandet. Sandade och spärrade av tills det tinat.',
    { utrustning: 'Transportbandet', omrade: 'Bandet' });

  // ---------- En incident, så att uppföljningen går att visa ----------
  const inc = spara('incident', {
    tid: `${plusDagar(IDAG, -4)} 14:20`,
    slag: 'gastincident',
    plats: 'Teknikbacken, ojämnt parti nedanför mellanstationen',
    omrade_id: omr['Lilla backen'],
    beskrivning:
      'Skidåkare tappade balansen i det ojämna partiet och ramlade. Backpersonalen hjälpte ner personen till fiket.',
    uppgiven_orsak: 'Åkaren uppgav att hen inte sett gropen.',
    forhallanden: '−3 °C, nysnö ovanpå hård pist, god sikt',
    insatser: 'Första hjälpen på plats, åkte ner med pulka, anhörig kontaktad av åkaren själv.',
    personal: 'Annika Ask (backansvarig), Lotta Lund (fiket)',
    person_alder: 14,
    skada: 'Ont i axeln, åkte själv till vårdcentralen',
    rapporterad_av_id: mid.annika,
    uppfoljning_av_id: mid.jonas,
    status: 'granskad',
    gallras: plusDagar(IDAG, 365 * 3),
  });
  spara('driftpost', {
    tid: `${plusDagar(IDAG, -4)} 14:20`,
    slag: 'incident', av_id: mid.annika, incident_id: inc,
    omrade_id: omr['Lilla backen'],
    text: 'gastincident rapporterad – Teknikbacken, ojämnt parti nedanför mellanstationen',
    bekraftad: `${plusDagar(IDAG, -4)} 14:25`,
    bekraftad_av_id: mid.annika,
    kalla: 'mobil',
  });

  // ---------- Underhåll: serviceplaner, årshjul och reservdelar ----------
  const plan = (namn, utrustning, data) =>
    spara('serviceplan', {
      utrustning_id: utr[utrustning],
      komponent_id: data.komponent ? komp[data.komponent] : null,
      namn,
      instruktion: data.instruktion || null,
      intervalltyp: data.typ,
      intervall: data.intervall ?? null,
      manad: data.manad ?? null,
      kompetens: data.kompetens || null,
      kritisk: data.kritisk ? 1 : 0,
      status: 'godkand',
      godkand_av_id: mid.jonas,
      godkand_tid: `${plusDagar(IDAG, -200)} 10:00`,
      senast_utford: data.senast ? plusDagar(IDAG, -data.senast) : null,
      senast_timmar: data.senast_timmar ?? null,
      av_id: mid.jonas,
    });

  plan('Byt vattenfilter', 'Fläkt 1', {
    typ: 'drifttimmar', intervall: 500, senast_timmar: 1200, komponent: 'Fläkt 1/Vattenfilter',
    instruktion: 'Stäng vattnet, lossa filterhuset, byt insats, lufta.',
  });
  plan('Byt vattenfilter', 'Fläkt 2', {
    typ: 'drifttimmar', intervall: 500, senast_timmar: 900, komponent: 'Fläkt 2/Vattenfilter',
  });
  plan('Smörj oscillationslagret', 'Fläkt 1', { typ: 'manader', intervall: 3, senast: 100 });
  plan('Smörj oscillationslagret', 'Fläkt 2', { typ: 'manader', intervall: 3, senast: 20 });
  for (const [lift, senast] of [['Stora liften', 350], ['Teknikliften', 320], ['Lilla liften', 300]]) {
    plan('Årlig liftbesiktning', lift, {
      typ: 'sasong', manad: 11, kritisk: 1, kompetens: 'behörig lifttekniker', senast,
      instruktion: 'Besiktning enligt tillverkarens anvisning. Protokollet laddas upp som dokument.',
    });
    plan('Kontroll av lina och block', lift, {
      typ: 'manader', intervall: 1, kritisk: 1, senast: 45, komponent: `${lift}/Lina och block`,
    });
  }
  plan('Service av kompressor', 'Kompressor 1', {
    typ: 'drifttimmar', intervall: 1000, senast_timmar: 3100, kompetens: 'kyltekniker',
  });
  plan('Rengöring av filterhus', 'Pumpstation 1', {
    typ: 'manader', intervall: 6, senast: 150, komponent: 'Pumpstation 1/Filterhus',
  });
  plan('Genomgång efter säsong', 'Pistmaskin', { typ: 'sasong', manad: 4, senast: 190 });
  plan('Kontroll efter varje driftstopp', 'Transportbandet', {
    typ: 'handelse', instruktion: 'Gås igenom innan bandet startas om.',
  });

  // Drifttimmar, så att de timbaserade planerna har något att räkna på.
  for (const [namn, timmar] of [
    ['Fläkt 1', 1640], ['Fläkt 2', 1180], ['Kompressor 1', 3820],
    ['Stora liften', 7400], ['Teknikliften', 4120], ['Lilla liften', 2980],
  ])
    kor('UPDATE utrustning SET drifttimmar=? WHERE id=?', timmar, utr[namn]);

  // Ett par utförda arbeten, så kostnadsuppföljningen inte är tom.
  for (const [namn, utrustning, dagarSedan, kostnad, timmar] of [
    ['Smörj oscillationslagret', 'Fläkt 2', 20, 0, 1],
    ['Rengöring av filterhus', 'Pumpstation 1', 150, 180000, 4],
    ['Årlig liftbesiktning', 'Stora liften', 350, 1450000, 8],
  ]) {
    const p = en('SELECT id FROM serviceplan WHERE namn=? AND utrustning_id=?', namn, utr[utrustning]);
    const a = spara('serviceatgard', {
      serviceplan_id: p?.id ?? null,
      utrustning_id: utr[utrustning],
      namn,
      planerad: plusDagar(IDAG, -dagarSedan),
      utford: plusDagar(IDAG, -dagarSedan),
      status: 'utford',
      av_id: mid.jonas,
      utford_av_id: mid.per,
      arbetstimmar: timmar,
      kostnad_ore: kostnad,
    });
    void a;
  }

  spara('hogbelastning', {
    namn: 'Jul och nyår', fran: `${IDAG.slice(0, 4)}-12-22`, till: `${Number(IDAG.slice(0, 4)) + 1}-01-07`,
    anteckning: 'Backen går för fullt. Planerat underhåll läggs före eller efter.',
  });
  spara('hogbelastning', {
    namn: 'Sportlovet', fran: `${Number(IDAG.slice(0, 4)) + 1}-02-22`, till: `${Number(IDAG.slice(0, 4)) + 1}-03-01`,
  });

  const del = (namn, data) => {
    const id = spara('reservdel', {
      namn,
      artikelnummer: data.artikelnummer || null,
      leverantor_id: lev[data.leverantor] ?? null,
      enhet: data.enhet || 'st',
      pris_ore: data.pris ?? null,
      pris_datum: data.pris ? plusDagar(IDAG, -60) : null,
      lager: data.lager ?? 0,
      minlager: data.minlager ?? 0,
      placering: data.placering || null,
    });
    for (const k of data.passar || [])
      spara('reservdelspassning', { reservdel_id: id, utrustning_id: utr[k[0]], komponent_id: k[1] ? komp[`${k[0]}/${k[1]}`] : null });
    return id;
  };

  const filter = del('Vattenfilter FK-200', {
    artikelnummer: 'SF-90', leverantor: 'Snökraft AB', pris: 25000, lager: 3, minlager: 2,
    placering: 'Hyllan i pumphuset',
    passar: [
      ['Fläkt 1', 'Vattenfilter'], ['Fläkt 2', 'Vattenfilter'], ['Fläkt 3', 'Vattenfilter'],
      ...Array.from({ length: 10 }, (_, i) => [`Lenko ${i + 1}`, 'Vattenfilter']),
    ],
  });
  const backventil = del('Backventil HB-15', {
    artikelnummer: 'HB-15', leverantor: 'Härnösands Rör', pris: 61500, lager: 1, minlager: 2,
    placering: 'Pumphuset, lådan',
    passar: [['Fläkt 2', 'Backventil']],
  });
  del('Brytpinne till lift', {
    artikelnummer: 'LN-BP-6', leverantor: 'Liftservice Nord', pris: 8900, lager: 12, minlager: 6,
    placering: 'Liftkuren',
    passar: [['Stora liften', 'Brytpinnar'], ['Teknikliften', 'Brytpinnar'], ['Lilla liften', 'Brytpinnar']],
  });
  del('Packning kopplingar 2 tum', {
    artikelnummer: 'HK-40P', leverantor: 'Härnösands Rör', pris: 4500, lager: 20, minlager: 10,
    enhet: 'st', placering: 'Verkstaden',
  });

  for (const [delId, antal, dagarSedan] of [[filter, 1, 150], [filter, 1, 20], [backventil, 1, 24], [backventil, 1, 96]])
    spara('reservdelsuttag', {
      reservdel_id: delId, antal, pris_ore: delId === filter ? 25000 : 61500,
      tid: `${plusDagar(IDAG, -dagarSedan)} 10:00`, av_id: mid.per,
    });

  // ---------- Snöplanering: vad medlemmarna sagt om säsongen ----------
  const sasongId = en('SELECT id FROM sasong WHERE aktiv=1')?.id;
  if (sasongId) {
    const svar = [
      ['stefan', 'garna', 1, 1, null], ['per', 'garna', 1, 1, 3], ['annika', 'garna', 1, 1, null],
      ['karin', 'kanske', 0, 1, 2], ['mikael', 'kanske', 1, 0, null], ['lotta', 'vid_brist', 0, 1, 1],
      ['johan', 'kanske', 1, 1, null], ['elin', 'vid_brist', 0, 0, 1],
    ];
    for (const [namn, niva, natt, helg, tak] of svar)
      if (mid[namn])
        spara('tillganglighet', {
          medlem_id: mid[namn], sasong_id: sasongId, niva, nattpass: natt, helger: helg, max_pass: tak,
          kommentar: niva === 'vid_brist' ? 'Hör av er om det kniper' : null,
        });
  }

  // ---------- Kioskens sortiment ----------
  // Priser är klubbens egna och ska stämmas av mot kassan före säsongsstart.
  let artikelordning = 0;
  const artikel = (namn, kategori, kronor, emoji, beskrivning = null, giltighet = {}) =>
    spara('artikel', {
      namn, kategori, pris_ore: Math.round(kronor * 100), emoji, beskrivning,
      ordning: artikelordning++,
      ...giltighet,
    });

  for (const [namn, kronor, emoji, bes] of [
    ['Varmkorv med bröd', 30, '🌭', null],
    ['Varmkorv med bröd och mos', 45, '🌭', 'Potatismos och rostad lök'],
    ['Dubbel varmkorv', 50, '🌭', 'Två korvar, ett bröd'],
    ['Varm macka ost och skinka', 55, '🥪', 'Grillad i kontaktgrill'],
    ['Toast special', 65, '🥪', 'Skinka, ost, ananas'],
    ['Billys panpizza', 45, '🍕', 'Original eller kebab'],
    ['Nudlar', 35, '🍜', 'Kyckling eller grönsak'],
    ['Dagens soppa med bröd', 60, '🥣', 'Fråga i luckan vilken sort'],
  ])
    artikel(namn, 'mat', kronor, emoji, bes);

  for (const [namn, kronor, emoji, bes] of [
    ['Kaffe', 25, '☕', null],
    ['Te', 25, '🍵', null],
    ['Varm choklad', 30, '🍫', null],
    ['Varm choklad med grädde', 35, '🍫', null],
    ['Läsk 33 cl', 25, '🥤', null],
    ['Vatten 50 cl', 20, '💧', null],
    ['Energidryck', 35, '⚡', null],
    ['Saft', 15, '🧃', null],
  ])
    artikel(namn, 'dryck', kronor, emoji, bes);

  for (const [namn, kronor, emoji, bes] of [
    ['Kanelbulle', 25, '🥐', null],
    ['Chokladboll', 20, '🍪', null],
    ['Våffla med sylt och grädde', 45, '🧇', 'Serveras lördag och söndag'],
    ['Mazarin', 25, '🧁', null],
  ])
    artikel(namn, 'fika', kronor, emoji, bes);

  for (const [namn, kronor, emoji] of [
    ['Lösgodis 100 g', 20, '🍬'],
    ['Chokladbit', 20, '🍫'],
    ['Chips', 25, '🥔'],
    ['Glass', 25, '🍦'],
  ])
    artikel(namn, 'godis', kronor, emoji, null);

  // Giltigheten står på artikeln: ett dagkort och ett säsongskort är samma
  // rad i en order och helt olika saker i backen. Se server/liftkort.mjs.
  // Eftermiddags- och kvällskort är dagkort här – de gäller resten av dagen,
  // och att spärra dem före 13.30 är en prisfråga i kassan och inte något
  // liftkontrollen ska avgöra åt den som redan betalat.
  for (const [namn, kronor, bes, giltighet] of [
    ['Dagkort vuxen', 270, '18–64 år', { giltighet_slag: 'dag' }],
    ['Dagkort ungdom/senior', 250, '8–17 år och 65+', { giltighet_slag: 'dag' }],
    ['Eftermiddagskort vuxen', 140, 'Efter kl 13.30', { giltighet_slag: 'dag' }],
    ['Eftermiddagskort ungdom/senior', 120, 'Efter kl 13.30', { giltighet_slag: 'dag' }],
    ['Kvällskort vuxen', 180, null, { giltighet_slag: 'dag' }],
    ['Kvällskort ungdom/senior', 155, null, { giltighet_slag: 'dag' }],
    ['Barnbacken', 150, 'Gäller barnbacken hela dagen', { giltighet_slag: 'dag' }],
    ['Barnbacken efter 13.30 och kväll', 90, null, { giltighet_slag: 'dag' }],
    ['Veckokort vuxen', 1100, 'Sju dagar i rad', { giltighet_slag: 'period', giltighet_dagar: 7 }],
    ['Veckokort ungdom/senior', 950, 'Sju dagar i rad', { giltighet_slag: 'period', giltighet_dagar: 7 }],
    ['Klippkort 10 dagar', 2200, 'Tio åkdagar, ett klipp per dag', { giltighet_slag: 'klipp', klipp: 10 }],
    ['Säsongskort vuxen', 3200, 'Hela säsongen ut', { giltighet_slag: 'sasong' }],
    ['Säsongskort ungdom/senior', 2600, 'Hela säsongen ut', { giltighet_slag: 'sasong' }],
  ])
    artikel(namn, 'liftkort', kronor, '🎟️', bes, giltighet);

  // ---------- Uthyrningens prislista ----------
  // Hämtad från harnosandsalpina.se/skiduthyrningen. Stäm av före säsongen.
  let hyresordning = 0;
  const TIDER = ['halvdag', 'heldag', 'tvadagar', 'tredagar', 'vecka'];
  const hyra = (grupp, namn, aldersgrupp, kronor) =>
    TIDER.forEach((tid, i) =>
      spara('hyrespris', {
        grupp, namn, aldersgrupp, tid,
        pris_ore: Math.round(kronor[i] * 100),
        ordning: hyresordning++,
      })
    );

  hyra('paket', 'Paket slalom/snowboard', 'vuxen', [170, 220, 330, 550, 880]);
  hyra('paket', 'Paket slalom/snowboard', 'ungdom', [110, 170, 220, 330, 660]);
  hyra('paket', 'Paket slalom/snowboard', 'barn', [90, 110, 200, 280, 440]);
  hyra('utrustning', 'Skidor eller snowboard', 'vuxen', [110, 170, 220, 330, 660]);
  hyra('utrustning', 'Skidor eller snowboard', 'ungdom', [90, 110, 170, 280, 440]);
  hyra('utrustning', 'Skidor eller snowboard', 'barn', [60, 90, 130, 220, 330]);
  hyra('utrustning', 'Pjäxor eller boots', 'alla', [70, 90, 150, 200, 275]);
  hyra('tillbehor', 'Hjälm', 'alla', [50, 60, 80, 100, 120]);
  hyra('tillbehor', 'Stavar', 'alla', [50, 60, 80, 100, 120]);
  hyra('tillbehor', 'Skidglasögon', 'alla', [50, 60, 80, 100, 120]);

  // ---------- Föreningen: sektioner, grupper och uppdrag ----------
  const sektion = {};
  for (const [i, [nyckel, namn, beskrivning]] of [
    ['alpint', 'Alpint', 'Träning och tävling i slalom, storslalom och super-G'],
    ['freeride', 'Freeride', 'Friåkning, hopp och park'],
    ['minialpina', 'Minialpina', 'Skidlek och första kurvorna för de yngsta'],
    ['anlaggning', 'Anläggning', 'Backen, liftarna och snöläggningen'],
  ].entries())
    sektion[nyckel] = spara('sektion', { nyckel, namn, beskrivning, ordning: i });

  const grupp = {};
  for (const [i, [namn, sekt, aldersspann, dag, tid]] of [
    ['Minialpina 4–6 år', 'minialpina', '4–6 år', 'Söndag', '10:00–11:30'],
    ['U8', 'alpint', '7–8 år', 'Tisdag och söndag', '17:30–19:30'],
    ['U10', 'alpint', '9–10 år', 'Tisdag och torsdag', '17:30–19:30'],
    ['U12', 'alpint', '11–12 år', 'Tisdag, torsdag och lördag', '17:30–19:30'],
    ['U14/U16', 'alpint', '13–16 år', 'Måndag, onsdag och lördag', '17:30–20:00'],
    ['Freeridegruppen', 'freeride', '13 år och uppåt', 'Fredag', '17:00–20:00'],
    ['Freeski', 'freeride', '13 år och uppåt', 'Lördag', '10:00–13:00'],
    ['FIS', 'alpint', '16 år och uppåt', 'Måndag, onsdag och lördag', '17:00–20:00'],
  ].entries())
    grupp[namn] = spara('traningsgrupp', {
      namn, sektion_id: sektion[sekt], aldersspann, dag, tid, ordning: i,
    });

  // Tränare och aktiva i grupperna.
  const iGrupp = (gruppnamn, anv, roll = 'aktiv') =>
    spara('gruppmedlem', { grupp_id: grupp[gruppnamn], medlem_id: mid[anv], roll });
  iGrupp('U12', 'annika', 'tranare');
  iGrupp('U12', 'johan', 'hjalptranare');
  iGrupp('U10', 'per', 'tranare');
  iGrupp('U8', 'karin', 'tranare');
  iGrupp('Minialpina 4–6 år', 'lotta', 'tranare');
  iGrupp('Freeridegruppen', 'stefan', 'tranare');
  iGrupp('U14/U16', 'per', 'tranare');

  // Uppdrag: styrelse, tränare och volontärer.
  const uppdrag = (anv, slag, extra = {}) =>
    spara('uppdrag', { medlem_id: mid[anv], slag, fran: '2026-09-01', ...extra });
  uppdrag('annika', 'ordforande');
  uppdrag('karin', 'kassor');
  uppdrag('lotta', 'sekreterare');
  uppdrag('mikael', 'ledamot');
  uppdrag('emma', 'suppleant');
  uppdrag('jonas', 'anlaggningsansvarig');
  uppdrag('per', 'backansvarig');
  uppdrag('stefan', 'sektionsansvarig', { sektion_id: sektion.freeride });
  uppdrag('tobias', 'volontar');
  uppdrag('anders', 'volontar');
  uppdrag('ingrid', 'revisor');
  uppdrag('ordforande', 'ordforande');
  uppdrag('kassor', 'kassor');
  uppdrag('kiosk', 'volontar');
  uppdrag('uthyrning', 'volontar');
  iGrupp('U10', 'tranare', 'tranare');
  iGrupp('Freeski', 'freeski', 'tranare');
  iGrupp('FIS', 'fis', 'tranare');
  uppdrag('freeski', 'sektionsansvarig', { sektion_id: sektion.freeride });

  // Kassören och tränarna ska komma åt sina delar.
  kor("UPDATE medlem SET roll='tranare' WHERE anvandarnamn IN ('lotta','stefan','johan')");

  // ---------- Behörighetsgrupper ----------
  // Klubbens egna samlingar av tillträden. De finns för att rollen är en
  // enda nivå medan verkligheten är att samma person kör pistmaskin på
  // kvällen och sitter i styrelsen på tisdagen.
  //
  // Grupperna är märkta `inbyggd`: de hör till uppsättningen och går att
  // stänga av men inte att ta bort, så att en klubb aldrig råkar radera
  // bort sin egen behörighetsuppsättning.
  const tilltradesgrupp = (nyckel, namn, beskrivning, { roll_golv = null, behorigheter = [], ytor = [], medlemmar = [], ordning = 0 }) => {
    const id = spara('behorighetsgrupp', {
      nyckel, namn, beskrivning, roll_golv, inbyggd: 1, ordning,
    });
    for (const b of behorigheter) kor('INSERT INTO gruppbehorighet (grupp_id, behorighet) VALUES (?, ?)', id, b);
    for (const y of ytor) kor('INSERT INTO gruppyta (grupp_id, yta) VALUES (?, ?)', id, y);
    for (const anv of medlemmar)
      if (mid[anv])
        kor(
          'INSERT INTO grupptillhorighet (grupp_id, medlem_id, fran, av_id) VALUES (?, ?, ?, ?)',
          id, mid[anv], '2026-09-01', mid.jonas ?? null
        );
    return id;
  };

  tilltradesgrupp('snoganget', 'Snögänget', 'Kör snöläggningen: lansar, pumpstation och mätningar', {
    behorigheter: ['anlaggning'],
    ytor: ['back'],
    medlemmar: ['jonas', 'per', 'tobias', 'anders'],
    ordning: 1,
  });
  tilltradesgrupp('backlaget', 'Backlaget', 'Dagens drift: ronder, ärenden och bemanning', {
    behorigheter: ['anlaggning', 'bemanning'],
    ytor: ['back'],
    medlemmar: ['per', 'johan', 'tobias'],
    ordning: 2,
  });
  // Liftarna är säkerhetskritiska. Gruppen ger ett rollgolv, för den som
  // kvitterar en lift driftklar måste kunna stänga ett säkerhetsärende.
  tilltradesgrupp('liftansvariga', 'Liftansvariga', 'Ansvarar för liftarnas dagliga kontroll och kvittens', {
    roll_golv: 'backansvarig',
    behorigheter: ['anlaggning', 'incident'],
    ytor: ['anlaggning', 'back'],
    medlemmar: ['jonas', 'per'],
    ordning: 3,
  });
  tilltradesgrupp('kioskvardar', 'Kioskvärdarna', 'Står i fiket och uthyrningen', {
    behorigheter: ['kassa', 'uthyrning'],
    ytor: ['kiosk', 'uthyrning'],
    medlemmar: ['kiosk', 'uthyrning', 'emma', 'anders'],
    ordning: 4,
  });
  tilltradesgrupp('tranarlaget', 'Tränarlaget', 'Håller träning, för närvaro och söker aktivitetsstöd', {
    behorigheter: ['traning'],
    ytor: ['traning'],
    medlemmar: ['annika', 'per', 'karin', 'lotta', 'stefan', 'johan', 'tranare', 'freeski', 'fis'],
    ordning: 5,
  });
  // Personuppgifter om skadade gäster är en snävare krets än incidenterna
  // i stort. Egen grupp, med flit.
  tilltradesgrupp('incidentgruppen', 'Incidentgruppen', 'Följer upp olyckor och tillbud, inklusive personuppgifter', {
    behorigheter: ['incident', 'incident_person'],
    medlemmar: ['jonas', 'annika'],
    ordning: 6,
  });

  // ---------- Matrikeln ----------
  const matrikel = {
    jonas: ['1972-03-14', 'ledare', 'Storgatan 4', '871 30', 'Härnösand'],
    medlem: ['1988-07-02', 'aktiv', 'Skolgatan 11', '871 31', 'Härnösand'],
    annika: ['1979-11-23', 'ledare', 'Brännavägen 8', '871 33', 'Härnösand'],
    per: ['1975-01-30', 'ledare', 'Murbergsvägen 2', '871 60', 'Härnösand'],
    karin: ['1983-05-19', 'ledare', 'Nybrogatan 9', '871 31', 'Härnösand'],
    stefan: ['1990-09-08', 'aktiv', 'Gånsviksvägen 14', '871 62', 'Härnösand'],
    lotta: ['1986-02-11', 'ledare', 'Köpmangatan 3', '871 31', 'Härnösand'],
    mikael: ['1981-12-05', 'aktiv', 'Hamngatan 21', '871 30', 'Härnösand'],
    sara: ['1995-06-27', 'aktiv', 'Nattviksgatan 6', '871 45', 'Härnösand'],
    tobias: ['1992-04-16', 'aktiv', 'Varvsgatan 2', '871 45', 'Härnösand'],
    emma: ['1993-08-30', 'aktiv', 'Franzéngatan 5', '871 31', 'Härnösand'],
    johan: ['1984-10-12', 'ledare', 'Bergsgatan 17', '871 33', 'Härnösand'],
    helena: ['1998-01-25', 'aktiv', 'Södra Vägen 44', '871 52', 'Härnösand'],
    anders: ['1968-03-03', 'stod', 'Tullportsgatan 7', '871 30', 'Härnösand'],
    ingrid: ['1961-07-21', 'heders', 'Brunnshusgatan 12', '871 31', 'Härnösand'],
    hugo: ['1980-05-05', 'aktiv', null, null, 'Härnösand'],
  };
  let medlemsnummer = 1000;
  for (const [anv, [fodelsedatum, kategori, adress, postnummer, ort]] of Object.entries(matrikel)) {
    const m = en('SELECT * FROM medlem WHERE anvandarnamn=?', anv);
    if (!m) continue;
    const delar = m.namn.split(' ');
    kor(
      `UPDATE medlem SET medlemsnummer=?, fornamn=?, efternamn=?, fodelsedatum=?, kategori=?,
         adress=?, postnummer=?, ort=?, intradesdatum=?, samtycke_bild=1, samtycke_tid=datetime('now','localtime')
       WHERE id=?`,
      String(++medlemsnummer), delar[0], delar.slice(1).join(' '), fodelsedatum, kategori,
      adress, postnummer, ort, '2020-09-01', m.id
    );
  }

  // Några barn i grupperna, utan inloggning – de är bara medlemmar.
  const barn = [
    ['Elsa Sund', '2014-04-12', 'U12', 'annika'],
    ['Viggo Sund', '2016-08-03', 'U10', 'annika'],
    ['Alma Åkerlund', '2015-02-20', 'U12', 'per'],
    ['Noel Holm', '2017-11-11', 'U8', 'karin'],
    ['Tuva Berg', '2013-06-30', 'U14/U16', 'stefan'],
    ['Liv Nyberg', '2019-03-09', 'Minialpina 4–6 år', 'lotta'],
    ['Melker Ek', '2015-09-17', 'U12', 'mikael'],
    ['Signe Dahl', '2016-01-28', 'U10', 'emma'],
    ['Ville Vikner', '2012-05-14', 'U14/U16', 'johan'],
    ['Ester Lund', '2018-07-07', 'Minialpina 4–6 år', 'sara'],
    ['Hugo Molin', '2014-10-02', 'U12', 'anders'],
    ['Maja Strand', '2015-12-19', 'U12', 'helena'],
    ['Olle Sjöberg', '2016-03-22', 'U10', 'ingrid'],
    ['Wilma Nord', '2016-06-08', 'U10', 'tobias'],
    ['Edvin Holm', '2017-02-14', 'U8', 'karin'],
    ['Nova Berg', '2017-09-26', 'U8', 'stefan'],
    ['Alvin Dahl', '2018-04-30', 'U8', 'emma'],
    ['Saga Vikner', '2013-01-17', 'U14/U16', 'johan'],
    ['Leo Åkerlund', '2012-11-05', 'U14/U16', 'per'],
    ['Iris Sund', '2011-08-23', 'U14/U16', 'annika'],
    ['Folke Ek', '2019-05-12', 'Minialpina 4–6 år', 'mikael'],
    ['Stina Lund', '2020-02-29', 'Minialpina 4–6 år', 'sara'],
    ['Milo Nyberg', '2013-07-18', 'Freeridegruppen', 'lotta'],
    ['Ruth Molin', '2011-04-04', 'Freeridegruppen', 'anders'],
    ['Nils Sund', '2010-02-08', 'FIS', 'annika'],
    ['Agnes Åkerlund', '2009-10-21', 'FIS', 'per'],
    ['Hampus Berg', '2008-12-02', 'FIS', 'stefan'],
    ['Tindra Holm', '2010-07-15', 'Freeski', 'karin'],
    ['Loke Nord', '2011-09-29', 'Freeski', 'tobias'],
    ['Juni Dahl', '2012-03-18', 'Freeski', 'emma'],
  ];
  for (const [namn, fodelsedatum, gruppnamn, forelder] of barn) {
    const foraldern = en('SELECT * FROM medlem WHERE anvandarnamn=?', forelder);
    const delar = namn.split(' ');
    const id = spara('medlem', {
      anvandarnamn: `${delar[0].toLowerCase()}${fodelsedatum.slice(2, 4)}`,
      namn,
      fornamn: delar[0],
      efternamn: delar.slice(1).join(' '),
      fodelsedatum,
      kategori: 'aktiv',
      roll: 'medlem',
      kvot_timmar: 0,
      losenordshash: hasha(Math.random().toString(36).slice(2)),
      kompetens: '[]',
      medlemsnummer: String(++medlemsnummer),
      intradesdatum: '2024-09-01',
      malsman_namn: foraldern?.namn ?? null,
      malsman_telefon: foraldern?.telefon ?? null,
      malsman_epost: foraldern?.epost ?? null,
      ort: 'Härnösand',
      samtycke_bild: 1,
    });
    spara('gruppmedlem', { grupp_id: grupp[gruppnamn], medlem_id: id, roll: 'aktiv' });
  }

  // ---------- Träningstillfällen med närvaro ----------
  const grupptranare = (gruppnamn) =>
    alla(
      "SELECT medlem_id FROM gruppmedlem WHERE grupp_id=? AND roll IN ('tranare','hjalptranare')",
      grupp[gruppnamn]
    );
  const gruppaktiva = (gruppnamn) =>
    alla("SELECT medlem_id FROM gruppmedlem WHERE grupp_id=? AND roll='aktiv'", grupp[gruppnamn]);

  for (const gruppnamn of ['U8', 'U10', 'U12', 'U14/U16', 'Minialpina 4–6 år', 'Freeridegruppen', 'Freeski', 'FIS']) {
    for (let v = 1; v <= 6; v++) {
      const datum = plusDagar(IDAG, -v * 7 + 1);
      const id = spara('traningstillfalle', {
        grupp_id: grupp[gruppnamn],
        datum,
        start: '17:30',
        slut: '19:30',
        plats: 'Vårdkasbacken',
        slag: 'traning',
        rubrik: `${gruppnamn} träning`,
        av_id: mid.annika,
      });
      for (const l of grupptranare(gruppnamn))
        spara('narvaro', { tillfalle_id: id, medlem_id: l.medlem_id, roll: 'ledare', narvarande: 1 });
      for (const a of gruppaktiva(gruppnamn))
        spara('narvaro', { tillfalle_id: id, medlem_id: a.medlem_id, roll: 'deltagare', narvarande: v % 5 === 0 ? 0 : 1 });
    }
  }

  // ---------- Såld fika och uthyrning några dagar bakåt ----------
  const artiklar = alla('SELECT * FROM artikel WHERE kategori IN (\'mat\',\'dryck\',\'fika\',\'godis\')');
  const hyrpaket = alla("SELECT * FROM hyrespris WHERE grupp='paket'");
  let ordernr = 0;
  for (let d = 7; d >= 1; d--) {
    const datum = plusDagar(IDAG, -d);
    for (let o = 0; o < 3 + (d % 3); o++) {
      const valda = artiklar.filter(() => Math.random() < 0.25).slice(0, 3);
      if (!valda.length) continue;
      const belopp = valda.reduce((a, x) => a + x.pris_ore, 0);
      const betalsatt = o % 3 === 0 ? 'kontant' : o % 3 === 1 ? 'swish' : 'kort';
      const id = spara('kundorder', {
        nummer: `K${++ordernr}`,
        kanal: o % 2 ? 'kassa' : 'qr',
        status: 'hamtad',
        belopp_ore: belopp,
        betalsatt,
        betald_tid: `${datum} 12:0${o}`,
        skapad: `${datum} 12:0${o}`,
        uppdaterad: `${datum} 12:3${o}`,
        hamtad_tid: `${datum} 12:3${o}`,
        av_id: mid.karin,
      });
      for (const x of valda)
        spara('orderrad', { order_id: id, artikel_id: x.id, namn: x.namn, styckpris_ore: x.pris_ore, antal: 1 });
    }
    // En uthyrning om dagen.
    const paket = hyrpaket[d % hyrpaket.length];
    const hid = spara('hyresavtal', {
      nummer: `U${d}`,
      namn: ['Familjen Lind', 'Erik Dahl', 'Moa Sjöberg', 'Team Åkerlund'][d % 4],
      status: 'aterlamnad',
      belopp_ore: paket.pris_ore * 2,
      betalsatt: 'kort',
      betald_tid: `${datum} 10:15`,
      utlamnad_tid: `${datum} 10:20`,
      retur_tid: `${datum} 16:05`,
      skapad: `${datum} 10:10`,
      av_id: mid.mikael,
    });
    spara('hyresrad', { avtal_id: hid, hyrespris_id: paket.id, namn: `${paket.namn} · heldag`, pris_ore: paket.pris_ore, antal: 2, aterlamnad: 1 });
  }

  // ---------- Medlemsavgifter ----------
  //
  // Taxan först, för det är ordningen arbetet sker i: årsmötet beslutar
  // vad en medlem ska betala, och debiteringen räknar sedan ut resten.
  // Ungdomstaxan har en åldersgräns, så att sidan visar att den smalare
  // regeln går före kategorins allmänna.
  const SASONG = '2026/27';
  const FORFALL = '2026-11-30';
  for (const t of [
    { kategori: 'aktiv', benamning: 'Aktiv vuxen', belopp_ore: 45000 },
    { kategori: 'aktiv', benamning: 'Aktiv ungdom', belopp_ore: 25000, max_alder: 20 },
    { kategori: 'stod', benamning: 'Stödmedlem', belopp_ore: 20000 },
    { kategori: 'familj', benamning: 'Familjemedlem', belopp_ore: 70000 },
    { kategori: 'ledare', benamning: 'Ledare, avgiftsfri', belopp_ore: 0 },
    { kategori: 'heders', benamning: 'Hedersmedlem, avgiftsfri', belopp_ore: 0 },
  ]) spara('avgiftstaxa', { sasong: SASONG, forfallodag: FORFALL, max_alder: null, ...t });

  for (const m of alla("SELECT id, kategori, fodelsedatum FROM medlem WHERE aktiv=1 AND kategori NOT IN ('system','funktion')")) {
    const ung = m.fodelsedatum && m.fodelsedatum > '2006-10-01';
    const belopp = m.kategori === 'stod' ? 20000
      : m.kategori === 'familj' ? 70000
        : ['heders', 'ledare'].includes(m.kategori) ? 0
          : ung ? 25000 : 45000;
    // Obetalda var fjärde, och av dem har två redan fått påminnelser –
    // annars syns aldrig hur indrivningen ser ut halvvägs in i säsongen.
    const obetald = m.id % 4 === 0 && belopp > 0;
    spara('medlemsavgift', {
      medlem_id: m.id,
      sasong: SASONG,
      belopp_ore: belopp,
      forfallodag: FORFALL,
      status: belopp === 0 ? 'eftergiven' : obetald ? 'obetald' : 'betald',
      anteckning: belopp === 0 ? 'Avgiftsfri enligt taxan' : null,
      betald_tid: belopp === 0 || obetald ? null : `${plusDagar(IDAG, -40)} 12:00`,
      betalsatt: belopp === 0 || obetald ? null : 'swish',
      paminnelser: obetald && m.id % 8 === 0 ? 2 : obetald ? 1 : 0,
      paminnelse_tid: obetald ? `${plusDagar(IDAG, -10)} 07:30` : null,
    });
  }

  // ---------- Läger, tävlingar och aktiviteter ----------
  // Blandningen är med flit: ett läger med avgift och platsbegränsning som
  // hunnit bli fullt, en tävling med öppen anmälan, ett årsmöte utan
  // avgift, och ett genomfört läger bakåt i tiden. Utan den blandningen
  // går det inte att se att reservkö, sista anmälningsdag och avgiftsfria
  // evenemang alla fungerar.
  const evenemangsid = {};
  const laggEvenemang = (nyckel, rad) => (evenemangsid[nyckel] = spara('evenemang', { av_id: mid.annika, ...rad }));

  laggEvenemang('klappen', {
    slag: 'lager',
    namn: 'Träningsläger Kläppen',
    plats: 'Kläppen, Sälen',
    start: plusDagar(IDAG, 24),
    slut: plusDagar(IDAG, 27),
    sista_anmalan: plusDagar(IDAG, 10),
    avgift_ore: 240000,
    platser: 12,
    beskrivning:
      'Fyra dagar i Kläppen med U12 och U14/U16. Avgiften täcker boende, liftkort och ledare. ' +
      'Resan sker med egna bilar – lägg upp eller boka plats under Samåkning.',
    sektion_id: sektion.alpint,
    ansvarig_id: mid.annika,
    status: 'oppet',
  });
  laggEvenemang('kretstavling', {
    slag: 'tavling',
    namn: 'Kretstävling slalom, Vårdkasbacken',
    plats: 'Vårdkasbacken',
    start: `${plusDagar(IDAG, 13)} 10:00`,
    slut: `${plusDagar(IDAG, 13)} 15:00`,
    sista_anmalan: plusDagar(IDAG, 9),
    avgift_ore: 15000,
    platser: null,
    beskrivning: 'Två åk. Besiktning från 08:30, första start 10:00. Klubben behöver fyra portvakter.',
    sektion_id: sektion.alpint,
    ansvarig_id: mid.per,
    status: 'oppet',
  });
  laggEvenemang('arsmote', {
    slag: 'mote',
    namn: 'Årsmöte Härnösands Alpina',
    plats: 'Klubbstugan, Vårdkasbacken',
    start: `${plusDagar(IDAG, 41)} 18:30`,
    avgift_ore: 0,
    platser: null,
    beskrivning: 'Kallelse och handlingar läggs ut under Föreningen senast två veckor före.',
    ansvarig_id: mid.jonas,
    status: 'oppet',
  });
  laggEvenemang('barmark', {
    slag: 'lager',
    namn: 'Barmarksläger Härnösand',
    plats: 'Högsjö IP',
    start: plusDagar(IDAG, -38),
    slut: plusDagar(IDAG, -36),
    sista_anmalan: plusDagar(IDAG, -52),
    avgift_ore: 45000,
    platser: 20,
    ansvarig_id: mid.lotta,
    status: 'genomfort',
  });

  // Anmälningarna. Kläppen tar tolv och vi skriver in fjorton, så de två
  // sista hamnar i reservkön – precis som de ska.
  const anmal = (evenemang, anvandarnamn, { status = 'anmald', betald = false, behov = null } = {}) => {
    const m = mid[anvandarnamn] ?? en('SELECT id FROM medlem WHERE namn=?', anvandarnamn)?.id;
    if (!m) return null;
    return spara('evenemangsanmalan', {
      evenemang_id: evenemangsid[evenemang],
      medlem_id: m,
      status,
      behov,
      betald_tid: betald ? `${plusDagar(IDAG, -3)} 19:14` : null,
      betalsatt: betald ? 'swish' : null,
    });
  };

  const klappenlista = ['Elsa Sund', 'Alma Åkerlund', 'Tuva Berg', 'Melker Ek', 'Ville Vikner',
    'Hugo Molin', 'Maja Strand', 'Signe Dahl', 'annika', 'per', 'stefan', 'lotta'];
  for (const [i, namn] of klappenlista.entries())
    anmal('klappen', namn, { betald: i < 7, behov: namn === 'Alma Åkerlund' ? 'Glutenfritt' : null });
  // Två i kön.
  anmal('klappen', 'Noel Holm', { status: 'reserv' });
  anmal('klappen', 'Viggo Sund', { status: 'reserv' });

  for (const namn of ['Tuva Berg', 'Ville Vikner', 'Melker Ek', 'johan'])
    anmal('kretstavling', namn, { betald: namn !== 'johan' });
  for (const namn of ['jonas', 'annika', 'per', 'karin', 'mikael', 'ingrid', 'anders'])
    anmal('arsmote', namn);
  for (const namn of ['Elsa Sund', 'Alma Åkerlund', 'Noel Holm', 'lotta'])
    anmal('barmark', namn, { betald: true });

  // ---------- Samåkning ----------
  // Tre bilar till Kläppen och en till tävlingen, med olika fyllnadsgrad.
  const samak = (rad, passagerare = []) => {
    const id = spara('samakning', rad);
    for (const namn of passagerare) {
      const m = mid[namn] ?? en('SELECT id FROM medlem WHERE namn=?', namn)?.id;
      if (m) spara('samakningsplats', { samakning_id: id, medlem_id: m });
    }
    return id;
  };

  samak(
    {
      evenemang_id: evenemangsid.klappen,
      forare_id: mid.annika,
      fran: 'Härnösand, Coop Maxi',
      avresa: `${plusDagar(IDAG, 24)} 06:00`,
      platser: 4,
      bil: 'Volvo V90, takbox',
      anteckning: 'Plats för fyra par skidor i boxen. Fikapaus i Ånge.',
    },
    ['Elsa Sund', 'Viggo Sund', 'Alma Åkerlund']
  );
  samak(
    {
      evenemang_id: evenemangsid.klappen,
      forare_id: mid.stefan,
      fran: 'Härnösand, Ica Kvantum Kattastrand',
      avresa: `${plusDagar(IDAG, 24)} 06:15`,
      platser: 3,
      bil: 'Passat kombi',
    },
    ['Tuva Berg']
  );
  samak({
    evenemang_id: evenemangsid.klappen,
    forare_id: mid.per,
    fran: 'Älandsbro, vid macken',
    avresa: `${plusDagar(IDAG, 24)} 06:30`,
    platser: 3,
    bil: 'Transit, åtta platser men bara tre lediga',
    anteckning: 'Tar gärna med utrustning för dem som åker tåg.',
  });
  samak(
    {
      evenemang_id: evenemangsid.kretstavling,
      forare_id: mid.johan,
      fran: 'Härnösand, Nybrogatan',
      avresa: `${plusDagar(IDAG, 13)} 07:45`,
      platser: 3,
    },
    ['Ville Vikner']
  );

  // ---------- Utlägg ----------
  // Ett i varje läge, så att både medlemmens och kassörens sida har något
  // att visa. De två sista bokförs längre ned.
  const utlagg = (rad) => spara('utlagg', rad);
  utlagg({
    medlem_id: mid.per,
    datum: plusDagar(IDAG, -2),
    belopp_ore: 48900,
    moms_ore: 9780,
    syfte: 'Slangklämmor och packningar till lans 4',
    kategori: 'backen',
    status: 'ny',
    utbetalning: 'bank',
  });
  utlagg({
    medlem_id: mid.emma,
    datum: plusDagar(IDAG, -4),
    belopp_ore: 21500,
    moms_ore: 2560,
    syfte: 'Kaffe, mjölk och bullar till lördagens pass',
    kategori: 'fiket',
    status: 'ny',
    utbetalning: 'planbok',
    anteckning: 'Lägg gärna i plånboken, jag fikar ändå varje lördag.',
  });
  utlagg({
    medlem_id: mid.sara,
    datum: plusDagar(IDAG, -9),
    belopp_ore: 34000,
    syfte: 'Parkering vid tävling i Sundsvall',
    kategori: 'resa',
    status: 'avslagen',
    avslagsskal: 'Resan ersätts enligt milersättning i stället – skicka in reseräkningen.',
    granskad_av_id: mid.kassor ?? mid.karin,
    granskad_tid: `${plusDagar(IDAG, -7)} 20:11`,
  });

}));

// ---------- Bokföring av det som sålts ----------
// Verifikationerna skapas utanför transaktionen: de har triggrar som
// vägrar ändringar, och ska bokföras i samma ordning som affärerna skedde.
await iForeningen(async () => {
  const bok = await import('./bokforing.mjs');
  bok.sakerstallKontoplan();
  const kassorska = en("SELECT * FROM medlem WHERE anvandarnamn='karin'");
  const kassor = en("SELECT * FROM medlem WHERE anvandarnamn='kassor'");

  for (const o of alla("SELECT * FROM kundorder WHERE betald_tid IS NOT NULL ORDER BY skapad")) {
    const rader = alla('SELECT r.*, a.kategori FROM orderrad r LEFT JOIN artikel a ON a.id=r.artikel_id WHERE r.order_id=?', o.id);
    bok.bokforAffar({
      serie: 'K',
      datum: o.skapad.slice(0, 10),
      beskrivning: `Kioskorder ${o.nummer}`,
      motpart: 'Kontantkund',
      rader: rader.map((r) => ({
        konto: r.kategori === 'liftkort' ? bok.INTAKTSKONTON.liftkort : bok.INTAKTSKONTON.kiosk,
        belopp_ore: r.styckpris_ore * r.antal,
      })),
      betalmedel: o.betalsatt,
      referens_slag: 'order',
      referens_id: o.id,
      av: kassorska,
    });
  }

  // Plånböcker: några medlemmar har fyllt på. Behövs för att luckan,
  // utläggen och evenemangsavgifterna ska ha något att dra ifrån.
  const pb = await import('./planbok.mjs');
  for (const [anv, kronor] of [['medlem', 50000], ['emma', 30000], ['tobias', 20000], ['sara', 15000], ['anders', 60000]]) {
    const m = en('SELECT * FROM medlem WHERE anvandarnamn=?', anv);
    if (m) pb.fyllPa({ medlem: m, belopp_ore: kronor, betalmedel: 'swish', av: kassor ?? kassorska });
  }

  // Två utlägg hela vägen: ett godkänt som väntar på utbetalning, och ett
  // som betalats ut till plånboken. Bokförs med samma konton som API:t
  // använder, så att ekonomisidan stämmer.
  const UTLAGGSKONTO = { backen: '5410', fiket: '4010', resa: '5800', kontor: '6110', traning: '6590', tavling: '6590', ovrigt: '6990' };
  const godkann = (u, betalaTill) => {
    const moms = u.moms_ore || 0;
    const rader = [{ konto: UTLAGGSKONTO[u.kategori], debet_ore: u.belopp_ore - moms, beskrivning: u.syfte }];
    if (moms) rader.push({ konto: '2641', debet_ore: moms, beskrivning: 'Ingående moms' });
    rader.push({ konto: '2890', kredit_ore: u.belopp_ore, beskrivning: 'Skuld till medlem' });
    bok.bokfor({
      serie: 'D', datum: u.datum, beskrivning: `Utlägg: ${u.syfte}`, motpart: u.medlem, rader,
      referens_slag: 'utlagg', referens_id: u.id, av: kassor ?? kassorska,
    });
    kor(
      "UPDATE utlagg SET status='godkand', granskad_av_id=?, granskad_tid=? WHERE id=?",
      (kassor ?? kassorska).id, `${u.datum} 21:02`, u.id
    );
    if (!betalaTill) return;
    const v = bok.bokfor({
      serie: 'D', datum: u.datum, beskrivning: `Utbetalning av utlägg till ${u.medlem}`, motpart: u.medlem,
      rader: [
        { konto: '2890', debet_ore: u.belopp_ore, beskrivning: 'Skulden löses' },
        { konto: betalaTill === 'planbok' ? '2420' : '1930', kredit_ore: u.belopp_ore },
      ],
      referens_slag: 'utlaggsbetalning', referens_id: u.id, av: kassor ?? kassorska,
    });
    if (betalaTill === 'planbok')
      pb.krediteraPlanbok({
        medlem: en('SELECT * FROM medlem WHERE id=?', u.medlem_id),
        belopp_ore: u.belopp_ore,
        beskrivning: `Utlägg: ${u.syfte}`,
        referens_slag: 'utlagg',
        referens_id: u.id,
        verifikation_id: v.id,
        av: kassor ?? kassorska,
      });
    kor("UPDATE utlagg SET status='utbetald', utbetalning=?, betald_tid=? WHERE id=?", betalaTill, `${u.datum} 21:05`, u.id);
  };

  const mid_tobias = en("SELECT id, namn FROM medlem WHERE anvandarnamn='tobias'");
  const mid_jonas = en("SELECT id, namn FROM medlem WHERE anvandarnamn='jonas'");
  if (mid_tobias) {
    const id = spara('utlagg', {
      medlem_id: mid_tobias.id, datum: plusDagar(IDAG, -12), belopp_ore: 129000, moms_ore: 25800,
      syfte: 'Ny borrmaskin och bits till liftunderhållet', kategori: 'backen', utbetalning: 'bank',
    });
    godkann({ ...en('SELECT * FROM utlagg WHERE id=?', id), medlem: mid_tobias.namn }, null);
  }
  if (mid_jonas) {
    const id = spara('utlagg', {
      medlem_id: mid_jonas.id, datum: plusDagar(IDAG, -20), belopp_ore: 62500, moms_ore: 12500,
      syfte: 'Startnummerlappar och buntband till kretstävlingen', kategori: 'tavling', utbetalning: 'planbok',
    });
    godkann({ ...en('SELECT * FROM utlagg WHERE id=?', id), medlem: mid_jonas.namn }, 'planbok');
  }

  for (const h of alla("SELECT * FROM hyresavtal WHERE betald_tid IS NOT NULL ORDER BY skapad")) {
    const rader = alla('SELECT * FROM hyresrad WHERE avtal_id=?', h.id);
    bok.bokforAffar({
      serie: 'U',
      datum: h.skapad.slice(0, 10),
      beskrivning: `Uthyrning ${h.nummer}`,
      motpart: h.namn,
      rader: rader.map((r) => ({ konto: bok.INTAKTSKONTON.uthyrning, belopp_ore: r.pris_ore * r.antal })),
      betalmedel: h.betalsatt,
      referens_slag: 'hyresavtal',
      referens_id: h.id,
      av: kassorska,
    });
  }

  for (const a of alla("SELECT a.*, m.namn FROM medlemsavgift a JOIN medlem m ON m.id=a.medlem_id WHERE a.status='betald'")) {
    bok.bokforForsaljning({
      serie: 'M',
      datum: a.betald_tid.slice(0, 10),
      beskrivning: `Medlemsavgift ${a.sasong} ${a.namn}`,
      motpart: a.namn,
      belopp_ore: a.belopp_ore,
      intaktskonto: bok.INTAKTSKONTON.medlemsavgift,
      betalmedel: a.betalsatt || 'swish',
      referens_slag: 'medlemsavgift',
      referens_id: a.medlem_id,
      av: kassor,
    });
  }
});

// ---------- En manual att söka i ----------
// Den påhittade FK-200-manualen som testerna använder. Riktiga manualer
// laddar Jonas upp själv – den här finns bara för att visa att sökningen
// och tolkningen fungerar.
{
  const { existsSync, copyFileSync, statSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const kalla = join(ROT, 'tests', 'data', 'fk200-komplett.pdf');
  if (existsSync(kalla)) {
    const { DOKUMENTKATALOG, innehallskarta, lasPdf, sidorUr } = await import('./dokument.mjs');
    mkdirSync(DOKUMENTKATALOG, { recursive: true });
    const filnamn = 'fk200-manual.pdf';
    copyFileSync(kalla, join(DOKUMENTKATALOG, filnamn));
    const r = await lasPdf(filnamn);
    await iForeningen(async () => {
      const fro_utr = en(`SELECT id FROM utrustning WHERE namn='Fläkt 1'`);
      const fro_jonas = en(`SELECT id FROM medlem WHERE anvandarnamn='jonas'`);
      spara('dokument', {
        utrustning_id: fro_utr?.id ?? null,
        namn: 'FK-200 servicemanual (exempel)',
        filnamn,
        mediatyp: 'application/pdf',
        storlek: statSync(kalla).size,
        sidor: r.sidor.length || null,
        text: r.text,
        // Innehållskartan är regler och kräver ingen modell.
        innehall: JSON.stringify(innehallskarta(sidorUr(r.text))),
        slag: 'servicemanual',
        av_id: fro_jonas?.id ?? null,
      });
    });
  }
}

// ---- Styrelsens möten ----
//
// Tre möten: ett justerat protokoll från i höstas med beslut som delvis är
// gjorda, ett hållet möte vars protokoll väntar på justering, och ett
// kommande med kallelsen inte utskickad. Tillsammans visar de alla fyra
// lägena en sekreterare arbetar i – och beslutslistan blir inte tom, vilket
// är det enda sättet att se om uppföljningen alls fungerar.
iForeningen(() => transaktion(() => {
  const m = (anv) => en('SELECT id FROM medlem WHERE anvandarnamn=?', anv)?.id ?? null;
  // Styrelsen läses ur uppdragen och inte ur gissade användarnamn: en av
  // varje slag, den som har lägst id. Fröet har också funktionskonton
  // ("Ordförande", "Kassör") med samma uppdrag, och en röstlängd där både
  // Annika Sund och "Ordförande" står ser ut som ett fel – för det är ett.
  const styrelsen = alla(
    `SELECT slag, min(medlem_id) AS medlem_id FROM uppdrag
      WHERE slag IN ('ordforande','vice_ordforande','kassor','sekreterare','ledamot','suppleant')
      GROUP BY slag`);
  const innehavare = Object.fromEntries(styrelsen.map((u) => [u.slag, u.medlem_id]));
  const ordf = innehavare.ordforande ?? m('jonas');
  const sekr = innehavare.sekreterare ?? ordf;
  const kassor = innehavare.kassor ?? ordf;
  const back = m('jonas') ?? innehavare.ledamot ?? ordf;
  // Justeraren får inte vara den som förde protokollet – det är hela
  // justeringens mening, och servern vägrar justera om de är samma.
  const justerare = [back, innehavare.ledamot, kassor, ordf].find((x) => x && x !== sekr);
  if (!ordf) return;

  const motet = (falt, punkter, beslut = []) => {
    const id = spara('mote', { ordforande_id: ordf, sekreterare_id: sekr, ...falt });
    const pid = {};
    for (const [i, [rubrik, slag, anteckning]] of punkter.entries())
      pid[rubrik] = spara('motespunkt', {
        mote_id: id, ordning: (i + 1) * 10, rubrik, slag: slag || 'punkt', anteckning: anteckning || null,
      });
    // Röstlängden: en per uppdrag, ur `styrelsen` ovan.
    for (const u of styrelsen)
      spara('motesnarvaro', {
        mote_id: id, medlem_id: u.medlem_id,
        lage: 'narvarande',
        rostratt: u.slag === 'suppleant' ? 0 : 1,
        roll: u.slag === 'suppleant' ? 'suppleant' : null,
      });
    for (const [i, b] of beslut.entries())
      spara('beslut', { mote_id: id, paragraf: `§ ${i + 1}`, punkt_id: pid[b.punkt] ?? null, ...b, punkt: undefined });
    return id;
  };

  motet(
    {
      slag: 'styrelse', datum: plusDagar(IDAG, -62), start: '18:30',
      plats: 'Klubbstugan', status: 'justerat',
      kallelse_tid: `${plusDagar(IDAG, -72)} 20:14:00`,
      justerare_id: justerare, justerat_tid: `${plusDagar(IDAG, -55)} 21:02:00`,
      justerat_av_id: sekr,
      sammanfattning: 'Säsongsstarten, snöläggningen och avgifterna för kommande år.',
    },
    [
      ['Mötets öppnande', 'punkt', 'Ordföranden förklarade mötet öppnat.'],
      ['Val av justerare', 'punkt', 'Till justerare valdes Jonas.'],
      ['Ekonomisk rapport', 'rapport',
        'Kassören redogjorde för läget. Likviditeten är god inför säsongsstarten.'],
      ['Snöläggningen', 'beslut',
        'Genomgång av pumpkapacitet och köldprognos. Behov av ett nytt munstycke till fläkt 2.'],
      ['Medlemsavgifter nästa år', 'beslut',
        'Diskussion om en höjning med 50 kr för familjemedlemskap.'],
      ['Övriga frågor', 'punkt', 'Inga.'],
      ['Mötets avslutande', 'punkt', null],
    ],
    [
      {
        punkt: 'Snöläggningen',
        rubrik: 'Inköp av munstycke till fläkt 2',
        text: 'Styrelsen beslutar att köpa in ett nytt munstycke till fläkt 2 för högst 8 000 kr.',
        rostning: 'enhälligt', ansvarig_id: back, belopp_ore: 800000,
        deadline: plusDagar(IDAG, -40),
        status: 'klart', klart_tid: `${plusDagar(IDAG, -44)} 16:30:00`,
        uppfoljning: 'Beställt och monterat. Fakturan bokförd.',
      },
      {
        punkt: 'Medlemsavgifter nästa år',
        rubrik: 'Förslag om höjd familjeavgift till årsmötet',
        text: 'Styrelsen beslutar att föreslå årsmötet en höjning av familjeavgiften med 50 kr.',
        rostning: '6-1', ansvarig_id: kassor,
        deadline: plusDagar(IDAG, -10),
        status: 'oppet',
      },
    ]
  );

  motet(
    {
      slag: 'styrelse', datum: plusDagar(IDAG, -9), start: '18:30',
      plats: 'Klubbstugan', status: 'genomfort',
      kallelse_tid: `${plusDagar(IDAG, -18)} 19:40:00`,
      justerare_id: justerare,
    },
    [
      ['Mötets öppnande', 'punkt', 'Mötet öppnades.'],
      ['Val av justerare', 'punkt', 'Till justerare valdes Karin.'],
      ['Föregående protokoll', 'punkt', 'Lades till handlingarna.'],
      ['Uppföljning av tidigare beslut', 'punkt',
        'Munstycket är monterat. Avgiftsförslaget är inte formulerat ännu.'],
      ['Liftens besiktning', 'beslut', 'Besiktningen är bokad till januari. Offert på reparation av bärlina.'],
      ['Övriga frågor', 'punkt', 'Önskemål om bättre belysning vid nedfarten.'],
      ['Nästa möte', 'punkt', null],
      ['Mötets avslutande', 'punkt', null],
    ],
    [
      {
        punkt: 'Liftens besiktning',
        rubrik: 'Reparation av bärlina före besiktning',
        text: 'Styrelsen beslutar att låta utföra reparationen enligt offert, högst 24 000 kr.',
        rostning: 'enhälligt', ansvarig_id: back, belopp_ore: 2400000,
        deadline: plusDagar(IDAG, 20),
        status: 'pagar', uppfoljning: 'Beställt. Leverans vecka 3.',
      },
      {
        rubrik: 'Belysning vid nedfarten utreds',
        text: 'Styrelsen uppdrar åt anläggningsansvarig att ta in pris på belysning vid nedfarten.',
        rostning: 'enhälligt', ansvarig_id: back,
        deadline: plusDagar(IDAG, -2),
        status: 'oppet',
      },
    ]
  );

  motet(
    {
      slag: 'styrelse', datum: plusDagar(IDAG, 18), start: '18:30',
      plats: 'Klubbstugan', status: 'planerat',
    },
    [
      ['Mötets öppnande', 'punkt', null],
      ['Val av justerare', 'punkt', null],
      ['Föregående protokoll', 'punkt', null],
      ['Ekonomisk rapport', 'rapport', null],
      ['Uppföljning av tidigare beslut', 'punkt', null],
      ['Förberedelse inför årsmötet', 'beslut', null],
      ['Övriga frågor', 'punkt', null],
      ['Nästa möte', 'punkt', null],
      ['Mötets avslutande', 'punkt', null],
    ]
  );
}));

// ---- Budgeten ----
//
// En fastställd budget för säsongen, så att ekonomisidorna har något att
// jämföra med. Utan den är bokföringen bara en lista över vad som hänt –
// och det är inte vad en styrelse frågar om.
iForeningen(() => transaktion(() => {
  const ar = Number(IDAG.slice(0, 4));
  // Verksamhetsåret löper juli–juni: en skidklubbs år går inte vid
  // nyår, för då ligger den mitt i säsongen.
  const start = IDAG.slice(5) >= '07-01' ? ar : ar - 1;
  const fran = `${start}-07-01`;
  const till = `${start + 1}-06-30`;
  if (en('SELECT id FROM budget WHERE fran=?', fran)) return;

  const kassorsId = en("SELECT medlem_id FROM uppdrag WHERE slag='kassor' ORDER BY medlem_id LIMIT 1")?.medlem_id ?? null;
  const id = spara('budget', {
    beteckning: `${start}/${String(start + 1).slice(2)}`,
    fran, till, status: 'faststalld',
    faststalld_tid: `${fran} 20:45:00`,
    faststalld_av_id: kassorsId,
    skapad_av_id: kassorsId,
    anteckning: 'Fastställd av årsmötet. Liftintäkterna bygger på 45 driftdagar.',
  });
  const poster = [
    ['3030', 'Liftkort', 24000000],
    ['3010', 'Kiosken', 9000000],
    ['3110', 'Medlemsavgifter', 11000000],
    ['3020', 'Uthyrning', 3500000],
    ['3120', 'Läger och tävling', 4000000],
    ['3990', 'Bidrag och övrigt', 6000000],
    ['4010', 'Varor till kiosken', 4500000],
    ['5410', 'Förbrukning och material', 9000000],
    ['5800', 'Resor', 2500000],
    ['6110', 'Kontor och administration', 800000],
    ['6590', 'Tävlingar och läger', 3500000],
    ['6990', 'Övrigt', 2000000],
  ];
  for (const [i, [konto, benamning, belopp_ore]] of poster.entries())
    if (en('SELECT nummer FROM konto WHERE nummer=?', konto))
      spara('budgetpost', { budget_id: id, konto, benamning, belopp_ore, ordning: (i + 1) * 10 });
}));

console.log('Frö klart:');
iForeningen(() => {
  for (const t of ['medlem', 'omrade', 'utrustning', 'checklistmall', 'checklistpunkt', 'position',
    'pass', 'bokning', 'matning', 'arende', 'insats', 'artikel', 'hyrespris',
    'sektion', 'traningsgrupp', 'gruppmedlem', 'uppdrag', 'traningstillfalle', 'narvaro', 'medlemsavgift',
    'komponent', 'leverantor', 'driftpost', 'incident',
    'serviceplan', 'serviceatgard', 'reservdel', 'reservdelsuttag', 'hogbelastning', 'tillganglighet',
    'dokument', 'snoplats', 'uppstallning',
    'behorighetsgrupp', 'gruppbehorighet', 'gruppyta', 'grupptillhorighet', 'avgiftstaxa',
    'mote', 'motespunkt', 'motesnarvaro', 'beslut', 'budget', 'budgetpost',
    'utlagg', 'evenemang', 'evenemangsanmalan', 'samakning', 'samakningsplats', 'planbokstransaktion'])
    console.log(`  ${t}: ${en(`SELECT count(*) AS n FROM ${t}`).n}`);
});
db.close();
