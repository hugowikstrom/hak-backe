// Bemanning: pass, bokningar, kvoter, automatplanering och utskick.
import { alla, en, kor, spara, transaktion, uppdatera } from '../db.mjs';
import { RANG } from '../auth.mjs';
import { planera } from '../autoplan.mjs';
import { brevBokning, skicka } from '../epost.mjs';
import { arHelg, datumspann, idag, nu, passSlag, passTimmar, plusDagar, veckonummer } from '../tid.mjs';
import { bool, csv, datum, ettAv, fel, heltal, klocka, num, rutt, svar, text, txt } from '../http.mjs';
import { aktivSasong, positionslista } from './register.mjs';
import { far, minstRoll, rollNiva } from '../behorighet.mjs';
import { JOURPOSITION, jourposition } from './jour.mjs';

/**
 * Vem som får lägga och ändra ett pass.
 *
 * Bemanningen är backansvarigs bord. Jourschemat är undantaget: det ägs av
 * behörigheten `jour` – anläggningsansvarig eller den som fått uppdraget
 * `jouransvarig` – och sedan jouren flyttade in i rutnätet skulle den
 * personen annars ha tappat sitt eget schema. Alla andra positioner beter
 * sig precis som förut.
 *
 * Nivån läses med minstRoll() och inte ur `medlem.roll`. Skillnaden är
 * tillträdesgruppernas rollgolv: en klubb som lägger tre personer i
 * "Liftansvariga" med golvet backansvarig menar att de ska sköta schemat.
 * Lästes bara den egna rollen öppnades backens arbetsyta och hela rutnätet
 * för dem – och varje knapp i det svarade 403. En knapp som finns och
 * nekar är värre än ingen knapp.
 */
const arJour = (position_id) => position_id != null && position_id === jourposition()?.id;
const farRoraPass = (medlem, position_id) =>
  minstRoll(medlem, 'backansvarig') || (arJour(position_id) && far(medlem, 'jour'));

const BOKNINGSSTATUS = ['bokad', 'tilldelad', 'narvarande', 'uteblev', 'avbokad'];
const AKTIVA = ['bokad', 'tilldelad', 'narvarande'];
const aktivaFragetecken = AKTIVA.map(() => '?').join(',');

export const passlista = (fran, till) =>
  alla(
    `SELECT p.*, pos.namn AS position, pos.nyckel AS positionsnyckel, pos.farg, pos.kravs_roll,
            (SELECT count(*) FROM bokning b WHERE b.pass_id=p.id AND b.status IN (${aktivaFragetecken})) AS bokade
     FROM pass p JOIN position pos ON pos.id=p.position_id
     WHERE p.datum BETWEEN ? AND ?
     ORDER BY p.datum, p.start, pos.ordning`,
    ...AKTIVA,
    fran,
    till
  );

export const bokningslista = (fran, till) =>
  alla(
    `SELECT b.*, m.namn, m.anvandarnamn, m.telefon, p.datum, p.start, p.slut, p.position_id
     FROM bokning b JOIN medlem m ON m.id=b.medlem_id JOIN pass p ON p.id=b.pass_id
     WHERE p.datum BETWEEN ? AND ? ORDER BY p.datum, p.start, m.namn`,
    fran,
    till
  );

/** Rutnätet: ett pass per cell, med alla bokningar inbakade. */
export function rutnat(fran, till) {
  const pass = passlista(fran, till);
  const bokningar = bokningslista(fran, till);
  const perPass = new Map();
  for (const b of bokningar) {
    if (!perPass.has(b.pass_id)) perPass.set(b.pass_id, []);
    perPass.get(b.pass_id).push({
      id: b.id, medlem_id: b.medlem_id, namn: b.namn, telefon: b.telefon,
      status: b.status, kalla: b.kalla, kommentar: b.kommentar,
    });
  }
  return {
    fran,
    till,
    dagar: datumspann(fran, till).map((d) => ({ datum: d, helg: arHelg(d), vecka: veckonummer(d) })),
    positioner: positionslista().filter((p) => p.aktiv),
    pass: pass.map((p) => ({
      ...p,
      timmar: passTimmar(p.start, p.slut),
      slag: passSlag(p.start, p.slut),
      helg: arHelg(p.datum),
      bokningar: perPass.get(p.id) || [],
    })),
  };
}

/** Insats- och kvotläge för en medlem inom säsongen. */
export function lageFor(medlem_id, sasong) {
  const s = sasong || aktivSasong();
  const period = s ? [s.start, s.slut] : ['1900-01-01', '2999-12-31'];
  const m = en('SELECT * FROM medlem WHERE id=?', medlem_id);
  const kvot = m?.kvot_timmar ?? s?.kvot_timmar ?? 20;
  const utfort =
    en('SELECT coalesce(sum(timmar),0) AS t FROM insats WHERE medlem_id=? AND datum BETWEEN ? AND ?',
      medlem_id, ...period)?.t ?? 0;
  const allaBokade = alla(
    `SELECT p.datum, p.start, p.slut, b.status, pos.nyckel AS positionsnyckel
       FROM bokning b JOIN pass p ON p.id=b.pass_id JOIN position pos ON pos.id=p.position_id
      WHERE b.medlem_id=? AND b.status IN (${aktivaFragetecken}) AND p.datum BETWEEN ? AND ?`,
    medlem_id, ...AKTIVA, ...period
  );
  // Jouren räknas inte in i kvoten. Ett jourdygn är tjugofyra timmar mot
  // en säsongskvot på tjugo: den som tagit en vecka hade sett ut att ha
  // gjort åtta säsongers arbete, och varje jourdygn hade dessutom bokförts
  // som ett nattpass. Att vara anträffbar är inte samma sak som att stå i
  // backen, och det ska inte mätas i samma timmar. Dygnen redovisas för
  // sig i stället.
  const bokade = allaBokade.filter((b) => b.positionsnyckel !== JOURPOSITION);
  const jourdygn = allaBokade.filter((b) => b.positionsnyckel === JOURPOSITION).length;
  const planerat = bokade
    .filter((b) => b.datum >= idag() && b.status !== 'narvarande')
    .reduce((a, b) => a + passTimmar(b.start, b.slut), 0);
  const totalt = Math.round((utfort + planerat) * 10) / 10;
  return {
    medlem_id,
    namn: m?.namn,
    epost: m?.epost,
    roll: m?.roll,
    undantagen: kvot <= 0,
    kvot,
    timmar: totalt,
    utfort: Math.round(utfort * 10) / 10,
    planerat: Math.round(planerat * 10) / 10,
    andel: kvot > 0 ? Math.round((totalt / kvot) * 100) : null,
    kvar: kvot > 0 ? Math.max(0, Math.round((kvot - totalt) * 10) / 10) : 0,
    natt: bokade.filter((b) => passSlag(b.start, b.slut) === 'natt').length,
    helg: bokade.filter((b) => arHelg(b.datum)).length,
    antal_pass: bokade.length,
    jourdygn,
    kvot_nattpass: s?.kvot_nattpass ?? 2,
  };
}

export const allaLagen = () => {
  const s = aktivSasong();
  return alla('SELECT id FROM medlem WHERE aktiv=1').map((m) => lageFor(m.id, s));
};

const minaPassFor = (medlem_id, fran, till) =>
  alla(
    `SELECT p.datum, p.start, p.slut, pos.namn AS position, b.status
     FROM bokning b JOIN pass p ON p.id=b.pass_id JOIN position pos ON pos.id=p.position_id
     WHERE b.medlem_id=? AND b.status IN (${aktivaFragetecken}) AND p.datum BETWEEN ? AND ?
     ORDER BY p.datum, p.start`,
    medlem_id, ...AKTIVA, fran, till
  );

/**
 * Lediga pass – sedda med en bestämd medlems ögon.
 *
 * Ett pass är inte ledigt för alla bara för att det saknar folk. Utan
 * medlem i handen listade den här funktionen allt som var underbemannat i
 * hela klubben, och `Mina pass` visade det som något att boka. Den som
 * tryckte fick `Passet kräver rollen backansvarig` – ett nej på något
 * systemet självt nyss erbjudit. Utskicket var värre: samma orörda lista
 * mejlades till alla, så en vanlig medlem ombads ta backansvarigs pass.
 *
 * Villkoren nedan är desamma som `bokaIn()` prövar. Det är hela poängen:
 * en lista över vad man kan boka ska inte innehålla något som bokningen
 * sedan vägrar. `server/api/mitt.mjs` kom fram till det här först – där
 * står lärdomen redan i en kommentar – men `Mina pass` fick den aldrig.
 *
 * Utan medlem (internt bruk) blir listan som förut, bortsett från att
 * opublicerade pass aldrig hör hemma i den.
 */
const oppnaPass = (fran, till) =>
  passlista(fran, till).filter((p) => p.bokade < p.behov && p.publicerad);

const lediga = (fran, till, medlem = null, oppna = oppnaPass(fran, till)) => {
  const med = (lista) => lista.map((p) => ({ ...p, saknas: p.behov - p.bokade }));
  if (!medlem) return med(oppna);

  const rang = rollNiva(medlem);
  // Medlemmens egna pass i spannet: både för att inte föreslå ett pass hen
  // redan tagit, och för att hitta krockar samma dag.
  const egna = alla(
    `SELECT p.id, p.datum, p.start, p.slut FROM bokning b JOIN pass p ON p.id=b.pass_id
      WHERE b.medlem_id=? AND b.status IN (${aktivaFragetecken}) AND p.datum BETWEEN ? AND ?`,
    medlem.id, ...AKTIVA, fran, till
  );
  const redanBokad = new Set(egna.map((p) => p.id));
  const otillganglig = alla(
    'SELECT fran, till FROM otillganglighet WHERE medlem_id=? AND till>=? AND fran<=?',
    medlem.id, fran, till
  );

  return med(oppna.filter((p) => {
    if (p.kravs_roll && rang < (RANG[p.kravs_roll] ?? 99)) return false;
    if (redanBokad.has(p.id)) return false;
    if (otillganglig.some((o) => o.fran <= p.datum && o.till >= p.datum)) return false;
    return !egna.some((e) => e.datum === p.datum && e.start < p.slut && e.slut > p.start);
  }));
};

/** Lägger till en bokning med alla kontroller. */
function bokaIn({ pass_id, medlem_id, kalla, status, av, kommentar, strikt = false }) {
  const p = en(
    `SELECT p.*, pos.kravs_roll, pos.nyckel,
            (SELECT count(*) FROM bokning b WHERE b.pass_id=p.id AND b.status IN (${aktivaFragetecken})) AS bokade
     FROM pass p JOIN position pos ON pos.id=p.position_id WHERE p.id=?`,
    ...AKTIVA, pass_id
  );
  if (!p) throw fel(404, 'Passet finns inte');
  const m = en('SELECT * FROM medlem WHERE id=? AND aktiv=1', medlem_id);
  if (!m) throw fel(404, 'Medlemmen finns inte');
  const sjalv = av?.id === medlem_id;
  const ansvarig =
    minstRoll(av, 'backansvarig') || (p.nyckel === JOURPOSITION && far(av, 'jour'));
  if (!sjalv && !ansvarig) throw fel(403, 'Du kan bara boka dig själv');
  if (!p.publicerad && !ansvarig) throw fel(403, 'Passet är inte publicerat');
  if (p.kravs_roll && !minstRoll(m, p.kravs_roll))
    throw fel(400, `Passet kräver rollen ${p.kravs_roll}`);
  if (p.bokade >= p.behov && !ansvarig) throw fel(409, 'Passet är fullbokat');

  const fanns = en('SELECT * FROM bokning WHERE pass_id=? AND medlem_id=?', pass_id, medlem_id);
  if (fanns && AKTIVA.includes(fanns.status)) throw fel(409, 'Redan bokad på passet');

  const krock = en(
    `SELECT p2.start, p2.slut, pos.namn FROM bokning b JOIN pass p2 ON p2.id=b.pass_id
     JOIN position pos ON pos.id=p2.position_id
     WHERE b.medlem_id=? AND b.status IN (${aktivaFragetecken}) AND p2.datum=? AND p2.id<>?
       AND p2.start < ? AND p2.slut > ?`,
    medlem_id, ...AKTIVA, p.datum, p.id, p.slut, p.start
  );
  if (krock && (!ansvarig || strikt))
    throw fel(409, `Krockar med ${krock.namn} ${krock.start}-${krock.slut}`);

  const otill = en(
    'SELECT * FROM otillganglighet WHERE medlem_id=? AND fran<=? AND till>=?',
    medlem_id, p.datum, p.datum
  );
  if (otill && (!ansvarig || strikt))
    throw fel(409, `Du är markerad otillgänglig ${otill.fran}–${otill.till}`);

  // Den ansvariga får boka över både krock och otillgänglighet – hon kan ha
  // ringt, och ett schema som vägrar går inte att lägga. Men tyst får det
  // inte gå.
  //
  // `strikt` tar bort det undantaget, och autoplaneringen kör strikt. En
  // människa som trycker förbi en varning har gjort en bedömning; en
  // maskin har inte gjort någon. Utan det skrev autoplaneringen in
  // tilldelningar som krockade med pass den inte räknat med, och dess egen
  // catch – "hoppar över det som krockar vid skrivning" – fick aldrig
  // något att fånga, för bokaIn kastade inte för en ansvarig. Resultatet
  // var ett schema där samma person stod på två pass samtidigt.
  //
  // Förut stod det bara `&& !ansvarig` på båda spärrarna, och då hände
  // ingenting alls när villkoret bröts: den som lade schemat såg inget, och
  // den som anmält sig bortrest fick en bokning hon inte visste om.
  // Simuleringen hittade det på dag 20 – en ersättare sattes in mitt i
  // någons bortovaro, och ingen fick veta.
  const varningar = [];
  if (otill)
    varningar.push(
      `${m.namn} har anmält sig otillgänglig ${otill.fran}–${otill.till}`
      + `${otill.orsak ? ` (${otill.orsak})` : ''}. Bokningen gjordes ändå – hör av dig till henne.`
    );
  if (krock)
    varningar.push(
      `${m.namn} står redan på ${krock.namn} ${krock.start}–${krock.slut} samma dag.`
    );

  const id = fanns
    ? (uppdatera('bokning', fanns.id, { status: status || 'bokad', kalla, kommentar, tid: nu() }), fanns.id)
    : spara('bokning', { pass_id, medlem_id, status: status || 'bokad', kalla, kommentar });
  return { id, varningar };
}

/**
 * Vilka som nu står på två pass samtidigt, efter att ett pass flyttats.
 *
 * Bokningsspärren tittar på klockan i det ögonblick någon bokar sig. Flyttas
 * passet efteråt gäller inte det svaret längre: två pass som låg kant i kant
 * glider in över varandra, och den som bokade sig i god tro står plötsligt
 * på båda. Ingenting sade ifrån – varken till henne eller till den som
 * flyttade passet.
 *
 * Simuleringen hittade det efter nittio dygn: en medlem bokad 10–16 och
 * 13:30–17 samma dag, båda i sin ordning när de bokades.
 *
 * Flytten stoppas inte. Att ändra ett klockslag är ett legitimt beslut, och
 * den som fattar det ska få veta vem som behöver flyttas – inte hindras.
 */
function krockarEfterFlytt(pass_id) {
  const rader = alla(
    `SELECT m.namn, pos.namn AS position, p2.start, p2.slut
       FROM bokning b
       JOIN pass p ON p.id=b.pass_id
       JOIN medlem m ON m.id=b.medlem_id
       JOIN bokning b2 ON b2.medlem_id=b.medlem_id AND b2.pass_id<>b.pass_id
       JOIN pass p2 ON p2.id=b2.pass_id AND p2.datum=p.datum
       JOIN position pos ON pos.id=p2.position_id
      WHERE b.pass_id=? AND b.status IN (${aktivaFragetecken}) AND b2.status IN (${aktivaFragetecken})
        AND p2.start < p.slut AND p2.slut > p.start`,
    pass_id, ...AKTIVA, ...AKTIVA
  );
  if (!rader.length) return undefined;
  return rader
    .map((r) => `${r.namn} står nu också på ${r.position} ${r.start}–${r.slut}.`)
    .join(' ');
}

export const rutter = [
  rutt('GET', '/api/bemanning/rutnat', 'medlem', ({ res, fraga }) => {
    const fran = datum(fraga.get('fran')) || idag();
    const till = datum(fraga.get('till')) || plusDagar(fran, 27);
    svar(res, 200, rutnat(fran, till));
  }),

  // ---- pass ----
  rutt('POST', '/api/bemanning/pass', 'medlem', ({ res, kropp, medlem }) => {
    const dagar = Array.isArray(kropp.dagar) && kropp.dagar.length
      ? kropp.dagar.map((d) => datum(d, 'Datum'))
      : [datum(kropp.datum, 'Datum')];
    if (!dagar[0]) throw fel(400, 'Datum krävs');
    const positioner = Array.isArray(kropp.positioner) && kropp.positioner.length
      ? kropp.positioner.map((p) => heltal(p))
      : [heltal(kropp.position_id)];
    if (!positioner[0]) throw fel(400, 'Position krävs');
    for (const pos of positioner)
      if (!farRoraPass(medlem, pos)) throw fel(403, 'Du får inte lägga pass på den positionen.');
    const start = klocka(kropp.start, 'Start') || (() => { throw fel(400, 'Start krävs'); })();
    const slut = klocka(kropp.slut, 'Slut') || (() => { throw fel(400, 'Slut krävs'); })();
    const skapade = [];
    // Pass som redan fanns och fick nya tider: samma fråga som vid en flytt.
    const andrade = [];
    transaktion(() => {
      for (const d of dagar) {
        for (const pos of positioner) {
          const finns = en('SELECT id FROM pass WHERE datum=? AND start=? AND position_id=?', d, start, pos);
          const data = {
            behov: Math.max(1, heltal(kropp.behov, 1)),
            slut,
            slag: passSlag(start, slut),
            vikt: num(kropp.vikt) ?? 1,
            publicerad: bool(kropp.publicerad) ?? 1,
            anteckning: txt(kropp.anteckning),
          };
          if (finns) {
            uppdatera('pass', finns.id, data);
            skapade.push(finns.id);
            andrade.push(finns.id);
          } else {
            skapade.push(spara('pass', { datum: d, start, position_id: pos, ...data }));
          }
        }
      }
    });
    const krockar = andrade.map(krockarEfterFlytt).filter(Boolean);
    svar(res, 201, {
      antal: skapade.length, ids: skapade,
      varning: krockar.length ? krockar.join(' ') : undefined,
    });
  }),

  rutt('PUT', '/api/bemanning/pass/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    const p = en('SELECT * FROM pass WHERE id=?', param.id);
    if (!p) throw fel(404, 'Passet finns inte');
    if (!farRoraPass(medlem, p.position_id)) throw fel(403, 'Du får inte ändra det passet.');
    const start = klocka(kropp.start, 'Start') ?? p.start;
    const slut = klocka(kropp.slut, 'Slut') ?? p.slut;
    uppdatera('pass', p.id, {
      start, slut,
      slag: passSlag(start, slut),
      behov: kropp.behov === undefined ? undefined : Math.max(0, heltal(kropp.behov, 1)),
      vikt: kropp.vikt === undefined ? undefined : num(kropp.vikt),
      publicerad: bool(kropp.publicerad),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning),
    });
    svar(res, 200, { ...en('SELECT * FROM pass WHERE id=?', p.id), varning: krockarEfterFlytt(p.id) });
  }),

  rutt('DELETE', '/api/bemanning/pass/:id', 'medlem', ({ res, param, medlem }) => {
    const p = en('SELECT position_id FROM pass WHERE id=?', param.id);
    if (!p) throw fel(404, 'Passet finns inte');
    if (!farRoraPass(medlem, p.position_id)) throw fel(403, 'Du får inte ta bort det passet.');
    const antal = en(`SELECT count(*) AS n FROM bokning WHERE pass_id=? AND status IN (${aktivaFragetecken})`, param.id, ...AKTIVA).n;
    if (antal) throw fel(409, `Passet har ${antal} bokningar. Avboka först.`);
    kor('DELETE FROM pass WHERE id=?', param.id);
    svar(res, 200, { ok: true });
  }),

  // ---- bokningar ----
  rutt('POST', '/api/bemanning/pass/:id/boka', 'medlem', ({ res, param, kropp, medlem }) => {
    const { id, varningar } = bokaIn({
      pass_id: heltal(param.id),
      medlem_id: heltal(kropp.medlem_id) ?? medlem.id,
      kalla: kropp.medlem_id && Number(kropp.medlem_id) !== medlem.id ? 'admin' : 'sjalv',
      av: medlem,
      kommentar: txt(kropp.kommentar),
    });
    svar(res, 201, {
      ...en('SELECT * FROM bokning WHERE id=?', id),
      varning: varningar.length ? varningar.join(' ') : undefined,
    });
  }),

  rutt('PUT', '/api/bemanning/bokningar/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    const b = en('SELECT * FROM bokning WHERE id=?', param.id);
    if (!b) throw fel(404, 'Bokningen finns inte');
    const ansvarig = minstRoll(medlem, 'backansvarig');
    if (b.medlem_id !== medlem.id && !ansvarig) throw fel(403, 'Inte din bokning');
    const status = ettAv(kropp.status, BOKNINGSSTATUS, 'Status');
    if (status && !ansvarig && !['avbokad', 'bokad'].includes(status))
      throw fel(403, 'Bara ansvariga sätter närvaro');
    // En bokning som väcks till liv igen är en ny bokning och prövas som en.
    //
    // Förut skrevs statusen rakt in. Då gick det att boka ett pass, avboka
    // det, boka ett annat som överlappar – och sedan ångra avbokningen. Ingen
    // av spärrarna såg det, för de sitter i bokaIn och den här vägen gick
    // förbi. Samma väg ledde in på ett pass som hunnit bli fullt, och förbi
    // en anmäld bortovaro. Säsongssimuleringen lämnade exakt ett sådant
    // överlapp, och det tog en vecka att se var det kom ifrån.
    let varning;
    if (status && AKTIVA.includes(status) && !AKTIVA.includes(b.status)) {
      const { varningar } = bokaIn({
        pass_id: b.pass_id, medlem_id: b.medlem_id, kalla: b.kalla, status, av: medlem,
        kommentar: kropp.kommentar === undefined ? b.kommentar : txt(kropp.kommentar),
      });
      varning = varningar.length ? varningar.join(' ') : undefined;
    } else {
      uppdatera('bokning', b.id, { status, kommentar: kropp.kommentar === undefined ? undefined : txt(kropp.kommentar) });
    }
    // Närvaro blir en insats i medlemmens historik.
    if (status === 'narvarande') {
      const p = en('SELECT * FROM pass WHERE id=?', b.pass_id);
      const finns = en('SELECT id FROM insats WHERE pass_id=? AND medlem_id=?', b.pass_id, b.medlem_id);
      if (!finns)
        spara('insats', {
          medlem_id: b.medlem_id, datum: p.datum, timmar: passTimmar(p.start, p.slut),
          slag: 'pass', pass_id: p.id, beskrivning: 'Genomfört pass',
        });
    } else if (status) {
      kor(`DELETE FROM insats WHERE pass_id=? AND medlem_id=? AND slag='pass'`, b.pass_id, b.medlem_id);
    }
    svar(res, 200, { ...en('SELECT * FROM bokning WHERE id=?', b.id), varning });
  }),

  rutt('DELETE', '/api/bemanning/bokningar/:id', 'medlem', ({ res, param, medlem }) => {
    const b = en('SELECT * FROM bokning WHERE id=?', param.id);
    if (!b) throw fel(404, 'Bokningen finns inte');
    if (b.medlem_id !== medlem.id && !minstRoll(medlem, 'backansvarig'))
      throw fel(403, 'Inte din bokning');
    kor('DELETE FROM bokning WHERE id=?', b.id);
    kor(`DELETE FROM insats WHERE pass_id=? AND medlem_id=? AND slag='pass'`, b.pass_id, b.medlem_id);
    svar(res, 200, { ok: true });
  }),

  // ---- kvoter och insatser ----
  rutt('GET', '/api/bemanning/lage', 'medlem', ({ res, fraga, medlem }) => {
    if (fraga.get('alla') && minstRoll(medlem, 'backansvarig'))
      return svar(res, 200, allaLagen().sort((a, b) => a.andel - b.andel));
    svar(res, 200, [lageFor(medlem.id)]);
  }),

  rutt('GET', '/api/bemanning/mina', 'medlem', ({ res, fraga, medlem }) => {
    const fran = datum(fraga.get('fran')) || plusDagar(idag(), -90);
    const till = datum(fraga.get('till')) || plusDagar(idag(), 180);
    svar(res, 200, {
      lage: lageFor(medlem.id),
      pass: minaPassFor(medlem.id, fran, till),
      insatser: alla('SELECT * FROM insats WHERE medlem_id=? ORDER BY datum DESC LIMIT 200', medlem.id),
      otillganglighet: alla('SELECT * FROM otillganglighet WHERE medlem_id=? ORDER BY fran', medlem.id),
      lediga: lediga(idag(), till, medlem).slice(0, 60),
    });
  }),

  /**
   * "Jag kan inte de här dagarna."
   *
   * Otillgängligheten är det enda sättet en medlem kan säga nej i förväg,
   * och den måste därför betyda något även när hon redan står på ett pass.
   * Förut gjorde den inte det: bokningen blev kvar, rutnätet visade henne
   * som bemannad, och ingen fick veta något. Hon trodde att hon hade sagt
   * ifrån; backansvarig trodde att passet var täckt. Den som upptäckte det
   * var den som stod ensam i backen.
   *
   * Nu avbokas hennes egna pass i perioden, och svaret säger vilka. Ett hål
   * i schemat syns i rutnätet och i luckräkningen – en person som inte
   * kommer gör det inte.
   *
   * Den som bokar *in* någon över en otillgänglighet hindras av bokaIn();
   * bara den som får lägga schemat kan köra över det, och då är det ett
   * medvetet beslut av en människa som vet.
   */
  rutt('POST', '/api/bemanning/otillganglighet', 'medlem', ({ res, kropp, medlem }) => {
    const for_id =
      heltal(kropp.medlem_id) && minstRoll(medlem, 'backansvarig') ? heltal(kropp.medlem_id) : medlem.id;
    const fran = datum(kropp.fran, 'Från') || (() => { throw fel(400, 'Från krävs'); })();
    const till = datum(kropp.till, 'Till') || fran;
    if (till < fran) throw fel(400, 'Till kan inte vara före Från.');
    const orsak = txt(kropp.orsak, 200);

    const ut = transaktion(() => {
      const id = spara('otillganglighet', { medlem_id: for_id, fran, till, orsak });
      const krockar = alla(
        `SELECT b.id, p.datum, p.start, p.slut, pos.namn AS position
           FROM bokning b
           JOIN pass p ON p.id = b.pass_id
           JOIN position pos ON pos.id = p.position_id
          WHERE b.medlem_id = ? AND b.status IN (${aktivaFragetecken})
            AND p.datum BETWEEN ? AND ?
          ORDER BY p.datum, p.start`,
        for_id, ...AKTIVA, fran, till
      );
      for (const k of krockar) {
        uppdatera('bokning', k.id, {
          status: 'avbokad',
          tid: nu(),
          kommentar: orsak ? `Avbokad: ${orsak}` : 'Avbokad – otillgänglig',
        });
        // Insatsen följer med avbokningen.
        //
        // Ett pass man redan var avprickad närvarande på kan avbokas här
        // i efterhand – och då måste insatsen bort, precis som när status
        // ändras via PUT /api/bemanning/bokningar/:id. Gjorde den inte det
        // fick medlemmen tillgodoräknat ett pass hon inte gick, och kvoten
        // är det som avgör vem som får frågan först nästa gång.
        kor(
          `DELETE FROM insats WHERE pass_id=? AND medlem_id=? AND slag='pass'`,
          en('SELECT pass_id FROM bokning WHERE id=?', k.id).pass_id, for_id
        );
      }
      return { ...en('SELECT * FROM otillganglighet WHERE id=?', id), avbokade: krockar };
    });

    svar(res, 201, {
      ...ut,
      varning: ut.avbokade.length
        ? `Du stod på ${ut.avbokade.length} ${ut.avbokade.length === 1 ? 'pass' : 'pass'} i perioden. `
          + `${ut.avbokade.length === 1 ? 'Det är' : 'De är'} avbokade och syns nu som ${ut.avbokade.length === 1 ? 'en lucka' : 'luckor'} i schemat.`
        : null,
    });
  }),

  rutt('DELETE', '/api/bemanning/otillganglighet/:id', 'medlem', ({ res, param, medlem }) => {
    const o = en('SELECT * FROM otillganglighet WHERE id=?', param.id);
    if (!o) throw fel(404, 'Finns inte');
    if (o.medlem_id !== medlem.id && !minstRoll(medlem, 'backansvarig')) throw fel(403, 'Inte din');
    kor('DELETE FROM otillganglighet WHERE id=?', o.id);
    svar(res, 200, { ok: true });
  }),

  rutt('POST', '/api/bemanning/insatser', 'backansvarig', ({ res, kropp }) => {
    const id = spara('insats', {
      medlem_id: heltal(kropp.medlem_id) || (() => { throw fel(400, 'Medlem krävs'); })(),
      datum: datum(kropp.datum, 'Datum') || idag(),
      timmar: num(kropp.timmar) ?? (() => { throw fel(400, 'Timmar krävs'); })(),
      slag: ettAv(kropp.slag, ['pass', 'snolaggning', 'arbetsdag', 'ovrigt'], 'Slag') || 'ovrigt',
      beskrivning: txt(kropp.beskrivning),
    });
    svar(res, 201, en('SELECT * FROM insats WHERE id=?', id));
  }),

  rutt('DELETE', '/api/bemanning/insatser/:id', 'backansvarig', ({ res, param }) => {
    kor('DELETE FROM insats WHERE id=?', param.id);
    svar(res, 200, { ok: true });
  }),

  // ---- automatplanering ----
  rutt('POST', '/api/bemanning/autoplan', 'backansvarig', ({ res, kropp, medlem }) => {
    const fran = datum(kropp.fran, 'Från') || idag();
    const till = datum(kropp.till, 'Till') || plusDagar(fran, 27);
    const s = aktivSasong();
    const positioner = Object.fromEntries(positionslista().map((p) => [p.id, p]));
    // Jouren fördelas för hand. Kvoten mäts i timmar (autoplan.mjs), och
    // ett jourdygn är 24 timmar mot en säsongskvot på 20: ett enda jourpass
    // skulle spränga kvoten för den som fick det och stänga ute hen från
    // allt annat. Dessutom är vem som kan svara i telefon klockan tre inget
    // en rättvisealgoritm vet.
    const pass = passlista(fran, till).filter(
      (p) => p.publicerad && p.behov > p.bokade && p.positionsnyckel !== JOURPOSITION
    );
    const medlemmar = alla('SELECT * FROM medlem WHERE aktiv=1').map((m) => ({
      ...m,
      kompetens: JSON.parse(m.kompetens || '[]'),
    }));
    const period = s ? [s.start, s.slut] : [plusDagar(fran, -200), plusDagar(till, 200)];
    const befintliga = alla(
      `SELECT b.medlem_id, b.pass_id, p.datum, p.start, p.slut, p.position_id FROM bokning b
       JOIN pass p ON p.id=b.pass_id
       WHERE b.status IN (${aktivaFragetecken}) AND p.datum BETWEEN ? AND ?`,
      ...AKTIVA, ...period
    );
    const forslag = planera({
      pass, medlemmar, befintliga,
      tak: kropp.tak === undefined ? 1.25 : num(kropp.tak) || null,
      otillganglig: alla('SELECT * FROM otillganglighet'),
      sasong: s, positioner, rang: RANG,
    });

    if (kropp.torrkor !== false) return svar(res, 200, { ...forslag, skrivet: false });

    let skrivna = 0;
    transaktion(() => {
      for (const t of forslag.tilldelningar) {
        try {
          bokaIn({ pass_id: t.pass_id, medlem_id: t.medlem_id, kalla: 'auto', status: 'tilldelad', av: medlem, strikt: true });
          skrivna++;
        } catch { /* hoppar över det som krockar vid skrivning */ }
      }
    });
    svar(res, 200, { ...forslag, skrivet: true, skrivna });
  }),

  // ---- utskick ----
  rutt('POST', '/api/bemanning/utskick', 'backansvarig', async ({ res, kropp }) => {
    const fran = datum(kropp.fran, 'Från') || idag();
    const till = datum(kropp.till, 'Till') || plusDagar(fran, 27);
    const bara = kropp.bara_under_kvot !== false;
    const mottagare = allaLagen().filter((l) => (bara ? l.kvar > 0 : true));
    // Varje mottagare får de pass hen faktiskt kan ta. Ett brev som ber en
    // vanlig medlem ta backansvarigs pass är inte en påminnelse, det är en
    // felkälla.
    //
    // Passlistan hämtas en gång och återanvänds. Utan det hade ett utskick
    // till fyrtio medlemmar läst om hela schemat fyrtio gånger.
    const oppna = oppnaPass(fran, till);
    const oppnaFor = (l) =>
      lediga(fran, till, { id: l.medlem_id, roll: l.roll }, oppna).map((p) => ({
        datum: p.datum, start: p.start, slut: p.slut, position: p.position, bokade: p.bokade, behov: p.behov,
      }));
    const resultat = [];
    for (const l of mottagare) {
      const r = await skicka({
        till: l.epost,
        amne: `[HAK] Bemanning ${fran} – ${till}: ${l.kvar > 0 ? `${l.kvar} h kvar att boka` : 'ditt schema'}`,
        text: brevBokning({
          medlem: { namn: l.namn || '' },
          lage: l,
          minaPass: minaPassFor(l.medlem_id, fran, till),
          lediga: oppnaFor(l),
          fran, till,
        }),
        slag: 'bemanning',
      });
      resultat.push({ medlem_id: l.medlem_id, namn: l.namn, epost: l.epost, ...r });
    }
    svar(res, 200, {
      antal: resultat.length,
      skickade: resultat.filter((r) => r.skickad).length,
      resultat,
    });
  }),

  rutt('GET', '/api/bemanning/schema.csv', 'medlem', ({ res, fraga }) => {
    const fran = datum(fraga.get('fran')) || idag();
    const till = datum(fraga.get('till')) || plusDagar(fran, 27);
    const rader = [];
    for (const p of rutnat(fran, till).pass) {
      rader.push({
        datum: p.datum, start: p.start, slut: p.slut, position: p.position,
        behov: p.behov, bokade: p.bokningar.filter((b) => AKTIVA.includes(b.status)).length,
        namn: p.bokningar.filter((b) => AKTIVA.includes(b.status)).map((b) => b.namn).join(', '),
        slag: p.slag, anteckning: p.anteckning,
      });
    }
    text(res, 200, csv(rader, [
      { falt: 'datum', rubrik: 'Datum' }, { falt: 'start', rubrik: 'Start' }, { falt: 'slut', rubrik: 'Slut' },
      { falt: 'position', rubrik: 'Position' }, { falt: 'behov', rubrik: 'Behov' },
      { falt: 'bokade', rubrik: 'Bokade' }, { falt: 'namn', rubrik: 'Personer' },
      { falt: 'slag', rubrik: 'Passtyp' }, { falt: 'anteckning', rubrik: 'Anteckning' },
    ]), 'text/csv; charset=utf-8', { 'content-disposition': `attachment; filename="schema-${fran}.csv"` });
  }),
];
