// Möten: kallelse, dagordning, protokoll, justering och de beslut som
// ska hända efteråt.
//
// Styrelsearbetet i en liten klubb går sönder på samma ställe varje gång.
// Mötet hålls, någon skriver ett protokoll i ett dokument, dokumentet
// mejlas runt, och i mars frågar någon "beslutade vi inte att köpa en
// pump?" Ingen vet, för ett protokoll i en fil går inte att fråga.
//
// Därför är protokollet här inte en fil utan rader. Dagordningen och
// anteckningarna är samma rader – man fyller i dagordningen medan mötet
// pågår, vilket är så sekreteraren faktiskt arbetar – och besluten lever
// vidare med en ansvarig och ett datum när mötet är över.
//
// Tre regler som koden håller:
//
//   1. Ett JUSTERAT protokoll ändras inte. Justeringen är det som gör det
//      giltigt; ett protokoll som går att skriva om efteråt är inget
//      protokoll. Beslutens UPPFÖLJNING får däremot ändras – att ett
//      beslut blivit utfört ändrar inte vad som beslutades.
//   2. Kallelsen till ett årsmöte prövas mot stadgefristen. Ett årsmöte
//      som kallats för sent kan upphävas, och det är värt ett varningsord
//      innan utskicket och inte efter.
//   3. Den som justerar får inte vara den som skrev. Två justerare som
//      båda är sekreteraren är ingen justering.
import { alla, en, kor, spara, transaktion, uppdatera } from '../db.mjs';
import { far, minstRoll } from '../behorighet.mjs';
import { skicka, lank } from '../epost.mjs';
import { kronor } from '../pengar.mjs';
import { datum, ettAv, fel, heltal, kravTxt, rutt, svar, txt } from '../http.mjs';
import { idag, nu, plusDagar } from '../tid.mjs';

export const SLAG = ['styrelse', 'arsmote', 'extra_arsmote', 'sektion', 'arbetsgrupp'];
export const STATUSAR = ['planerat', 'kallat', 'genomfort', 'justerat', 'installt'];
export const PUNKTSLAG = ['punkt', 'beslut', 'rapport', 'information'];
export const NARVAROLAGEN = ['narvarande', 'anmalt_forhinder', 'franvarande'];
export const UTFALL = ['bifall', 'avslag', 'bordlagt', 'aterremiss'];
export const BESLUTSSTATUS = ['oppet', 'pagar', 'klart', 'avskrivet'];

export const UTFALLNAMN = {
  bifall: 'Bifall', avslag: 'Avslag', bordlagt: 'Bordlagt', aterremiss: 'Återremiss',
};

/**
 * Fälten som ÄR protokollet, till skillnad från uppföljningen av det.
 *
 * Listan står här och inte inne i rutten för att den är en regel och inte
 * en detalj: den avgör vem som får skriva vad, och den ska gå att läsa på
 * ett ställe. `ansvarig_id` och `deadline` står med flit utanför – de är
 * inte vad som beslutades utan vem som gör det, och det klarnar ofta
 * efter mötet.
 */
export const LYDELSEFALT = ['paragraf', 'rubrik', 'text', 'utfall', 'rostning', 'belopp_ore'];

export const SLAGNAMN = {
  styrelse: 'Styrelsemöte',
  arsmote: 'Årsmöte',
  extra_arsmote: 'Extra årsmöte',
  sektion: 'Sektionsmöte',
  arbetsgrupp: 'Arbetsgrupp',
};

/**
 * Stadgeenlig kallelsefrist i dagar, per mötesslag.
 *
 * Siffrorna är de gängse för en idrottsförening (RF:s stadgemall: årsmöte
 * tre veckor, styrelsemöte en vecka). Klubbens egna stadgar går före, och
 * därför är de en inställning och inte en konstant i koden – men ett
 * försvarbart utgångsläge är bättre än inget, för den som inte satt något
 * ska ändå varnas när kallelsen är sen.
 */
export const FRISTER = { arsmote: 21, extra_arsmote: 14, styrelse: 7, sektion: 7, arbetsgrupp: 3 };

/** Rubriken ett möte får om ingen skrivit en. "Styrelsemöte 12 mars". */
const titeln = (m) =>
  m.titel || `${SLAGNAMN[m.slag] || 'Möte'} ${m.datum || ''}`.trim();

const NAMN = (falt, som) =>
  `(SELECT namn FROM medlem WHERE id = m.${falt}) AS ${som}`;

const RAD = `SELECT m.*,
  ${NAMN('ordforande_id', 'ordforande')},
  ${NAMN('sekreterare_id', 'sekreterare')},
  ${NAMN('justerare_id', 'justerare')},
  ${NAMN('justerare2_id', 'justerare2')}
  FROM mote m`;

const punkterna = (mote_id) =>
  alla(
    `SELECT p.*, f.namn AS foredragande, a.titel AS arende
       FROM motespunkt p
       LEFT JOIN medlem f ON f.id = p.foredragande_id
       LEFT JOIN arende a ON a.id = p.arende_id
      WHERE p.mote_id = ? ORDER BY p.ordning, p.id`,
    mote_id
  );

const narvaron = (mote_id) =>
  alla(
    `SELECT n.*, m.namn, m.medlemsnummer FROM motesnarvaro n
       JOIN medlem m ON m.id = n.medlem_id
      WHERE n.mote_id = ? ORDER BY m.namn`,
    mote_id
  ).map((n) => ({ ...n, rostratt: !!n.rostratt }));

const berikaBeslut = (b) => ({
  ...b,
  belopp: b.belopp_ore == null ? null : kronor(b.belopp_ore),
  // Förfallet är inte en status i tabellen utan en följd av datumet. Att
  // lagra det hade krävt ett nattjobb som skriver om rader, och en status
  // som ändras av sig själv är svår att lita på i en revision.
  forsenat: b.status !== 'klart' && b.status !== 'avskrivet' && !!b.deadline && b.deadline < idag(),
});

export const beslutenFor = (mote_id) =>
  alla(
    `SELECT b.*, a.namn AS ansvarig, p.rubrik AS punkt
       FROM beslut b
       LEFT JOIN medlem a ON a.id = b.ansvarig_id
       LEFT JOIN motespunkt p ON p.id = b.punkt_id
      WHERE b.mote_id = ? ORDER BY b.paragraf, b.id`,
    mote_id
  ).map(berikaBeslut);

export const motet = (id) => {
  const m = en(`${RAD} WHERE m.id=?`, id);
  if (!m) return null;
  return {
    ...m,
    titel_visas: titeln(m),
    punkter: punkterna(m.id),
    narvaro: narvaron(m.id),
    beslut: beslutenFor(m.id),
    frist: FRISTER[m.slag] ?? 7,
  };
};

export const motena = ({ slag, fran, till, antal = 100 } = {}) => {
  const villkor = [];
  const varden = [];
  if (slag) { villkor.push('m.slag=?'); varden.push(slag); }
  if (fran) { villkor.push('m.datum>=?'); varden.push(fran); }
  if (till) { villkor.push('m.datum<=?'); varden.push(till); }
  const sql = `${RAD}${villkor.length ? ` WHERE ${villkor.join(' AND ')}` : ''}
    ORDER BY m.datum DESC LIMIT ?`;
  return alla(sql, ...varden, antal).map((m) => ({
    ...m,
    titel_visas: titeln(m),
    antal_punkter: en('SELECT count(*) AS n FROM motespunkt WHERE mote_id=?', m.id).n,
    antal_beslut: en('SELECT count(*) AS n FROM beslut WHERE mote_id=?', m.id).n,
    oppna_beslut: en(
      "SELECT count(*) AS n FROM beslut WHERE mote_id=? AND status IN ('oppet','pagar')", m.id).n,
    narvarande: en(
      "SELECT count(*) AS n FROM motesnarvaro WHERE mote_id=? AND lage='narvarande'", m.id).n,
  }));
};

/**
 * Besluten som ska bevakas, oavsett vilket möte de kommer ur.
 *
 * Det här är hela poängen med att protokollet är rader. Frågan "vad har vi
 * beslutat som inte är gjort" går inte att ställa till en pdf, och det är
 * den frågan ordföranden behöver svar på inför varje möte.
 */
export const beslutslistan = ({ status, ansvarig_id, antal = 200 } = {}) => {
  const villkor = [];
  const varden = [];
  if (status) { villkor.push('b.status=?'); varden.push(status); }
  else villkor.push("b.status IN ('oppet','pagar')");
  if (ansvarig_id) { villkor.push('b.ansvarig_id=?'); varden.push(ansvarig_id); }
  return alla(
    `SELECT b.*, a.namn AS ansvarig, mo.datum AS motesdatum, mo.slag AS motesslag, mo.titel AS motestitel
       FROM beslut b
       LEFT JOIN medlem a ON a.id = b.ansvarig_id
       LEFT JOIN mote mo ON mo.id = b.mote_id
      WHERE ${villkor.join(' AND ')}
      ORDER BY (b.deadline IS NULL), b.deadline, b.id LIMIT ?`,
    ...varden, antal
  ).map((b) => ({ ...b, ...berikaBeslut(b), motestitel: b.motestitel || `${SLAGNAMN[b.motesslag] || 'Möte'} ${b.motesdatum || ''}`.trim() }));
};

/**
 * Ett justerat protokoll ändras inte.
 *
 * Gäller mötet, dagordningen, närvaron och beslutens lydelse. Undantaget
 * är beslutens uppföljning – att pumpen är köpt ändrar inte vad styrelsen
 * beslutade, och ett protokoll som låser uppföljningen gör beslutslistan
 * oanvändbar den dag den behövs som mest.
 */
const kravOjusterat = (m) => {
  if (m.status === 'justerat')
    throw fel(409, 'Protokollet är justerat och kan inte ändras. Besluten går fortfarande att följa upp.');
};

const motesrad = (id) => {
  const m = en('SELECT * FROM mote WHERE id=?', id);
  if (!m) throw fel(404, 'Mötet finns inte');
  return m;
};

/**
 * Uppdragens nycklar. `medlem.uppdrag` är rader ur tabellen och inte
 * strängar – routern hänger på dem med uppdragFor() – så nyckeln sitter i
 * `slag`. Att läsa raden som en sträng gav en lista som aldrig matchade
 * och en sekreterare som inte fick skriva protokoll.
 */
const uppdragen = (medlem) => (medlem?.uppdrag || []).map((u) => u.slag ?? u);

/** Behörigheten att föra protokoll: sekreteraren, ordföranden, eller admin. */
const farSkriva = (medlem) =>
  medlem?.roll === 'admin'
  || uppdragen(medlem).some((u) => ['sekreterare', 'ordforande', 'vice_ordforande'].includes(u))
  || far(medlem, 'behorighetsstyrning');

const kravSkriva = (medlem) => {
  if (!farSkriva(medlem))
    throw fel(403, 'Möten förs av sekreteraren eller ordföranden.');
};

/**
 * Vem som alls får se protokollen.
 *
 * Styrelseprotokoll är inte hemliga för medlemmarna – i en ideell förening
 * är insyn snarast poängen – men de är inte heller en anslagstavla. Här:
 * den som har ett förtroendeuppdrag ser allt, övriga medlemmar ser
 * justerade protokoll. Ett ojusterat protokoll är ett utkast, och ett
 * utkast som läses som ett beslut ställer till mer än det hjälper.
 */
const harUppdrag = (medlem) => !!uppdragen(medlem).length;
const farSeUtkast = (medlem) =>
  harUppdrag(medlem) || minstRoll(medlem, 'backansvarig') || medlem?.roll === 'admin';

/**
 * Mötet som en skrivrutt svarar med. Den som fick skriva får skriva – men
 * svaret saknade `far_skriva`, och klienten lägger svaret rakt in som ny
 * data. Efter första ändringen försvann därför lägesknapparna, närvarovalen
 * och kallelsen ur lådan tills man stängde och öppnade den igen.
 */
const skrivsvar = (id) => ({ ...motet(id), far_skriva: true });

export const rutter = [
  rutt('GET', '/api/moten', 'medlem', ({ res, fraga, medlem }) => {
    const lista = motena({
      slag: fraga.get('slag') || undefined,
      fran: datum(fraga.get('fran')) || undefined,
      till: datum(fraga.get('till')) || undefined,
    });
    svar(res, 200, {
      moten: farSeUtkast(medlem) ? lista : lista.filter((m) => m.status === 'justerat'),
      far_skriva: farSkriva(medlem),
      far_se_utkast: farSeUtkast(medlem),
      slagnamn: SLAGNAMN,
      frister: FRISTER,
    });
  }),

  /** Beslutslistan: det som är beslutat men inte gjort. */
  rutt('GET', '/api/moten/beslut', 'medlem', ({ res, fraga, medlem }) => {
    // En vanlig medlem ser sina egna beslut. Den med uppdrag ser alla –
    // annars kan ingen följa upp någon annans.
    const egna = !farSeUtkast(medlem);
    svar(res, 200, {
      beslut: beslutslistan({
        status: fraga.get('status') || undefined,
        ansvarig_id: egna ? medlem.id : heltal(fraga.get('ansvarig_id')) || undefined,
      }),
      far_skriva: farSkriva(medlem),
      bara_egna: egna,
    });
  }),

  rutt('GET', '/api/moten/:id', 'medlem', ({ res, param, medlem }) => {
    const m = motet(Number(param.id));
    if (!m) throw fel(404, 'Mötet finns inte');
    if (m.status !== 'justerat' && !farSeUtkast(medlem))
      throw fel(403, 'Protokollet är inte justerat ännu.');
    svar(res, 200, { ...m, far_skriva: farSkriva(medlem) });
  }),

  rutt('POST', '/api/moten', 'medlem', ({ res, kropp, medlem }) => {
    kravSkriva(medlem);
    const slag = ettAv(kropp.slag, SLAG, 'Slag') || 'styrelse';
    const id = spara('mote', {
      slag,
      titel: txt(kropp.titel, 120),
      datum: datum(kropp.datum, 'Datum') || (() => { throw fel(400, 'Datum krävs'); })(),
      start: txt(kropp.start, 5),
      slut: txt(kropp.slut, 5),
      plats: txt(kropp.plats, 120),
      lank: txt(kropp.lank, 300),
      ordforande_id: heltal(kropp.ordforande_id) ?? null,
      sekreterare_id: heltal(kropp.sekreterare_id) ?? medlem.id,
      skapad_av_id: medlem.id,
    });
    // Ett nytt möte får den dagordning varje styrelsemöte börjar med.
    // Sekreteraren ska inte skriva "Mötets öppnande" åtta gånger om året,
    // och ett tomt möte är ingen hjälp alls.
    for (const [i, rubrik] of standardpunkter(slag).entries())
      spara('motespunkt', { mote_id: id, ordning: (i + 1) * 10, rubrik });
    svar(res, 201, skrivsvar(id));
  }),

  rutt('PUT', '/api/moten/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    // Status får ändras även på ett justerat möte, men bara för att ställa
    // in det – allt annat är en omskrivning.
    const nyStatus = ettAv(kropp.status, STATUSAR, 'Status');
    if (m.status === 'justerat' && nyStatus !== 'installt') kravOjusterat(m);
    uppdatera('mote', m.id, {
      slag: ettAv(kropp.slag, SLAG, 'Slag') ?? undefined,
      titel: kropp.titel === undefined ? undefined : txt(kropp.titel, 120),
      datum: kropp.datum === undefined ? undefined : datum(kropp.datum, 'Datum'),
      start: kropp.start === undefined ? undefined : txt(kropp.start, 5),
      slut: kropp.slut === undefined ? undefined : txt(kropp.slut, 5),
      plats: kropp.plats === undefined ? undefined : txt(kropp.plats, 120),
      lank: kropp.lank === undefined ? undefined : txt(kropp.lank, 300),
      status: nyStatus ?? undefined,
      ordforande_id: kropp.ordforande_id === undefined ? undefined : (heltal(kropp.ordforande_id) ?? null),
      sekreterare_id: kropp.sekreterare_id === undefined ? undefined : (heltal(kropp.sekreterare_id) ?? null),
      justerare_id: kropp.justerare_id === undefined ? undefined : (heltal(kropp.justerare_id) ?? null),
      justerare2_id: kropp.justerare2_id === undefined ? undefined : (heltal(kropp.justerare2_id) ?? null),
      sammanfattning: kropp.sammanfattning === undefined ? undefined : txt(kropp.sammanfattning, 8000),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 4000),
      uppdaterad: nu(),
    });
    svar(res, 200, skrivsvar(m.id));
  }),

  rutt('DELETE', '/api/moten/:id', 'medlem', ({ res, param, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    // Ett hållet möte tas inte bort. Det ställs in, eller står kvar.
    if (m.status === 'justerat' || m.status === 'genomfort')
      throw fel(409, 'Ett hållet möte tas inte bort. Ställ in det i stället.');
    kor('DELETE FROM mote WHERE id=?', m.id);
    svar(res, 200, { borttaget: true });
  }),

  /**
   * Justeringen.
   *
   * Det här är den enda knappen i hela modulen som inte går att ångra, och
   * den har tre villkor: mötet ska vara hållet, det ska finnas minst en
   * justerare, och justeraren får inte vara sekreteraren. Den sista är
   * inte formalia – justeringens hela mening är att någon annan än den som
   * skrev intygar att det står rätt.
   */
  rutt('POST', '/api/moten/:id/justera', 'medlem', ({ res, param, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    if (m.status === 'justerat') throw fel(409, 'Protokollet är redan justerat.');
    if (m.status !== 'genomfort')
      throw fel(400, 'Markera mötet som genomfört först – ett protokoll justeras efter mötet.');
    if (!m.justerare_id) throw fel(400, 'Utse minst en justerare innan protokollet justeras.');
    for (const j of [m.justerare_id, m.justerare2_id].filter(Boolean))
      if (j === m.sekreterare_id)
        throw fel(400, 'Justeraren får inte vara den som förde protokollet.');
    const utan = punkterna(m.id).filter((p) => p.slag === 'beslut')
      .filter((p) => !en('SELECT id FROM beslut WHERE punkt_id=?', p.id));
    if (utan.length)
      throw fel(400,
        `Beslutspunkten "${utan[0].rubrik}" saknar beslut. Skriv in beslutet eller ändra punktens slag.`);
    uppdatera('mote', m.id, {
      status: 'justerat', justerat_tid: nu(), justerat_av_id: medlem.id, uppdaterad: nu(),
    });
    svar(res, 200, skrivsvar(m.id));
  }),

  // ---- dagordningen ----
  rutt('POST', '/api/moten/:id/punkter', 'medlem', ({ res, param, kropp, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    kravOjusterat(m);
    const sist = en('SELECT coalesce(max(ordning),0) AS n FROM motespunkt WHERE mote_id=?', m.id).n;
    const id = spara('motespunkt', {
      mote_id: m.id,
      ordning: heltal(kropp.ordning) ?? sist + 10,
      rubrik: kravTxt(kropp.rubrik, 'Rubrik', 200),
      slag: ettAv(kropp.slag, PUNKTSLAG, 'Slag') || 'punkt',
      underlag: txt(kropp.underlag, 4000),
      foredragande_id: heltal(kropp.foredragande_id) ?? null,
      arende_id: heltal(kropp.arende_id) ?? null,
      ide_id: heltal(kropp.ide_id) ?? null,
    });
    svar(res, 201, { ...skrivsvar(m.id), ny_punkt: id });
  }),

  rutt('PUT', '/api/moten/punkter/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    kravSkriva(medlem);
    const p = en('SELECT * FROM motespunkt WHERE id=?', param.id);
    if (!p) throw fel(404, 'Punkten finns inte');
    kravOjusterat(motesrad(p.mote_id));
    uppdatera('motespunkt', p.id, {
      ordning: heltal(kropp.ordning) ?? undefined,
      rubrik: kropp.rubrik === undefined ? undefined : kravTxt(kropp.rubrik, 'Rubrik', 200),
      slag: ettAv(kropp.slag, PUNKTSLAG, 'Slag') ?? undefined,
      underlag: kropp.underlag === undefined ? undefined : txt(kropp.underlag, 4000),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 8000),
      foredragande_id: kropp.foredragande_id === undefined ? undefined : (heltal(kropp.foredragande_id) ?? null),
    });
    svar(res, 200, skrivsvar(p.mote_id));
  }),

  rutt('DELETE', '/api/moten/punkter/:id', 'medlem', ({ res, param, medlem }) => {
    kravSkriva(medlem);
    const p = en('SELECT * FROM motespunkt WHERE id=?', param.id);
    if (!p) throw fel(404, 'Punkten finns inte');
    kravOjusterat(motesrad(p.mote_id));
    kor('DELETE FROM motespunkt WHERE id=?', p.id);
    svar(res, 200, skrivsvar(p.mote_id));
  }),

  // ---- röstlängden ----
  rutt('PUT', '/api/moten/:id/narvaro', 'medlem', ({ res, param, kropp, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    kravOjusterat(m);
    const medlem_id = heltal(kropp.medlem_id);
    if (!medlem_id) throw fel(400, 'Välj en medlem');
    if (!en('SELECT id FROM medlem WHERE id=?', medlem_id)) throw fel(404, 'Medlemmen finns inte');
    const lage = ettAv(kropp.lage, NARVAROLAGEN, 'Läge') || 'narvarande';
    const fanns = en('SELECT * FROM motesnarvaro WHERE mote_id=? AND medlem_id=?', m.id, medlem_id);
    if (fanns)
      uppdatera('motesnarvaro', fanns.id, {
        lage,
        rostratt: kropp.rostratt === undefined ? undefined : (kropp.rostratt ? 1 : 0),
        roll: kropp.roll === undefined ? undefined : txt(kropp.roll, 40),
      });
    else
      spara('motesnarvaro', {
        mote_id: m.id, medlem_id, lage,
        rostratt: kropp.rostratt === false ? 0 : 1,
        roll: txt(kropp.roll, 40),
      });
    svar(res, 200, skrivsvar(m.id));
  }),

  rutt('DELETE', '/api/moten/:id/narvaro/:medlem_id', 'medlem', ({ res, param, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    kravOjusterat(m);
    kor('DELETE FROM motesnarvaro WHERE mote_id=? AND medlem_id=?', m.id, param.medlem_id);
    svar(res, 200, skrivsvar(m.id));
  }),

  /**
   * Hela styrelsen in i röstlängden med ett tryck.
   *
   * Sekreteraren ska inte klicka in nio personer vid varje möte. De som har
   * ett förtroendeuppdrag är de som kallas; suppleanter kommer in utan
   * rösträtt, för de tjänstgör bara när en ledamot saknas.
   */
  rutt('POST', '/api/moten/:id/kalla-styrelsen', 'medlem', ({ res, param, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    kravOjusterat(m);
    const styrelsen = alla(
      `SELECT DISTINCT u.medlem_id, u.slag FROM uppdrag u JOIN medlem m ON m.id=u.medlem_id
        WHERE u.slag IN ('ordforande','vice_ordforande','kassor','sekreterare','ledamot','suppleant')
          AND m.aktiv = 1
          AND (u.till IS NULL OR u.till >= date('now','localtime'))`
    );
    let lagda = 0;
    transaktion(() => {
      for (const s of styrelsen) {
        if (en('SELECT id FROM motesnarvaro WHERE mote_id=? AND medlem_id=?', m.id, s.medlem_id)) continue;
        spara('motesnarvaro', {
          mote_id: m.id, medlem_id: s.medlem_id, lage: 'narvarande',
          rostratt: s.slag === 'suppleant' ? 0 : 1,
          roll: s.slag === 'suppleant' ? 'suppleant' : null,
        });
        lagda++;
      }
    });
    svar(res, 200, { ...skrivsvar(m.id), lagda });
  }),

  // ---- besluten ----
  rutt('POST', '/api/moten/:id/beslut', 'medlem', ({ res, param, kropp, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    kravOjusterat(m);
    const punkt_id = heltal(kropp.punkt_id) ?? null;
    if (punkt_id && !en('SELECT id FROM motespunkt WHERE id=? AND mote_id=?', punkt_id, m.id))
      throw fel(400, 'Punkten hör inte till det här mötet');
    const id = spara('beslut', {
      mote_id: m.id,
      punkt_id,
      paragraf: txt(kropp.paragraf, 20) ?? nastaParagraf(m.id),
      rubrik: kravTxt(kropp.rubrik, 'Rubrik', 200),
      text: txt(kropp.text, 8000),
      utfall: ettAv(kropp.utfall, UTFALL, 'Utfall') || 'bifall',
      rostning: txt(kropp.rostning, 80),
      ansvarig_id: heltal(kropp.ansvarig_id) ?? null,
      deadline: datum(kropp.deadline, 'Deadline') ?? null,
      belopp_ore: heltal(kropp.belopp_ore) ?? null,
      // Ett bordlagt eller avslaget förslag är inget som ska bevakas som en
      // uppgift. Det hände, och det är allt.
      status: ['bordlagt', 'avslag'].includes(kropp.utfall) ? 'avskrivet' : 'oppet',
    });
    svar(res, 201, { ...skrivsvar(m.id), nytt_beslut: id });
  }),

  /**
   * Ändra ett beslut.
   *
   * Två saker lever i samma rad och lyder under olika regler:
   *
   *   LYDELSEN – paragrafen, rubriken, texten, utfallet, röstningen och
   *   beloppet – är protokollet. Den skrivs av den som för protokollet,
   *   och inte alls när protokollet är justerat.
   *
   *   UPPFÖLJNINGEN – status och vad som faktiskt gjordes – är den
   *   ansvariges, alltid. Att behöva be sekreteraren bocka av sitt eget
   *   beslut är precis den omväg som gör att beslutslistan slutar stämma.
   *
   * Delningen är hela skälet till att besluten är egna rader. Att den var
   * fel åt andra hållet kostade: eftersom `egen` hoppade över kravSkriva
   * och lydelsefälten bara var spärrade av justeringen, kunde den som fått
   * ansvar för ett beslut skriva om vad styrelsen beslutade – rubriken,
   * texten, utfallet och beloppet – så länge protokollet inte hunnit
   * justeras. Ansvaret för en uppgift är inte rätten att formulera om den.
   */
  rutt('PUT', '/api/moten/beslut/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    const b = en('SELECT * FROM beslut WHERE id=?', param.id);
    if (!b) throw fel(404, 'Beslutet finns inte');
    const m = b.mote_id ? motesrad(b.mote_id) : null;
    const justerat = m?.status === 'justerat';

    const egen = b.ansvarig_id === medlem.id;
    const skriver = farSkriva(medlem);
    if (!egen && !skriver)
      throw fel(403, 'Du följer upp de beslut du har ansvar för. Övriga ändras av sekreteraren eller ordföranden.');

    // Rör anropet lydelsen alls? Frågan ställs före allt annat, för svaret
    // avgör vilken spärr som gäller.
    const rorLydelsen = LYDELSEFALT.some((f) => kropp[f] !== undefined);
    if (rorLydelsen && !skriver)
      throw fel(403,
        'Beslutets lydelse är protokollet och skrivs av sekreteraren eller ordföranden. '
        + 'Du kan följa upp beslutet: sätta läge och skriva vad som gjordes.');
    if (rorLydelsen && justerat)
      throw fel(409, 'Protokollet är justerat. Beslutets lydelse kan inte ändras, bara följas upp.');

    const status = ettAv(kropp.status, BESLUTSSTATUS, 'Status');
    const falt = {
      status: status ?? undefined,
      uppfoljning: kropp.uppfoljning === undefined ? undefined : txt(kropp.uppfoljning, 4000),
      klart_tid: status === 'klart' ? (b.klart_tid || nu()) : status ? null : undefined,
      uppdaterad: nu(),
    };
    const utfall = ettAv(kropp.utfall, UTFALL, 'Utfall');
    if (rorLydelsen) {
      Object.assign(falt, {
        paragraf: kropp.paragraf === undefined ? undefined : txt(kropp.paragraf, 20),
        rubrik: kropp.rubrik === undefined ? undefined : kravTxt(kropp.rubrik, 'Rubrik', 200),
        text: kropp.text === undefined ? undefined : txt(kropp.text, 8000),
        utfall: utfall ?? undefined,
        rostning: kropp.rostning === undefined ? undefined : txt(kropp.rostning, 80),
        belopp_ore: kropp.belopp_ore === undefined ? undefined : (heltal(kropp.belopp_ore) ?? null),
      });
    }
    // Ansvarig och deadline får sättas även efteråt: styrelsen beslutar
    // ofta "ordföranden får i uppdrag att…" och vem det blir i praktiken
    // klarnar efter mötet. Det ändrar inte vad som beslutades, och därför
    // är de inte låsta av justeringen – men de sätts av den som för
    // protokollet och inte av den som skulle slippa uppgiften.
    if (skriver) {
      if (kropp.ansvarig_id !== undefined) falt.ansvarig_id = heltal(kropp.ansvarig_id) ?? null;
      if (kropp.deadline !== undefined) falt.deadline = datum(kropp.deadline, 'Deadline') ?? null;
    }

    // Ett förslag som avslås eller bordläggs mitt i mötet slutar vara en
    // uppgift. POST sätter avskrivet på utfallet men PUT gjorde det inte,
    // och ett avslaget förslag låg kvar i beslutslistan som något någon
    // skulle göra. Går det andra vägen – avslaget rättas till bifall –
    // ska det bevakas igen. Har anroparen sagt något om status själv får
    // det stå; den som skriver vet bättre än regeln.
    const avskrivande = utfall ? ['bordlagt', 'avslag'].includes(utfall) : null;
    let foljd = null;
    if (!status && avskrivande === true && ['oppet', 'pagar'].includes(b.status)) {
      falt.status = 'avskrivet';
      foljd = `${UTFALLNAMN[utfall]} – beslutet är avskrivet och bevakas inte längre som en uppgift.`;
    } else if (!status && avskrivande === false && b.status === 'avskrivet') {
      falt.status = 'oppet';
      falt.klart_tid = null;
      foljd = `${UTFALLNAMN[utfall]} – beslutet är öppnat igen och står i beslutslistan.`;
    }

    uppdatera('beslut', b.id, falt);
    const ut = berikaBeslut(en('SELECT * FROM beslut WHERE id=?', b.id));
    svar(res, 200, foljd ? { ...ut, varning: foljd } : ut);
  }),

  rutt('DELETE', '/api/moten/beslut/:id', 'medlem', ({ res, param, medlem }) => {
    kravSkriva(medlem);
    const b = en('SELECT * FROM beslut WHERE id=?', param.id);
    if (!b) throw fel(404, 'Beslutet finns inte');
    if (b.mote_id) kravOjusterat(motesrad(b.mote_id));
    kor('DELETE FROM beslut WHERE id=?', b.id);
    svar(res, 200, { borttaget: true });
  }),

  /**
   * Kallelsen.
   *
   * Går till röstlängden – de som faktiskt är kallade – med dagordningen i
   * brevet. Fristen prövas före utskicket och inte efter: ett årsmöte som
   * kallats för sent kan upphävas, och då vill man ha vetat det dagen
   * innan.
   */
  rutt('POST', '/api/moten/:id/kallelse', 'medlem', async ({ res, param, kropp, medlem }) => {
    kravSkriva(medlem);
    const m = motesrad(param.id);
    const dagar = dagarTill(m.datum);
    const frist = FRISTER[m.slag] ?? 7;
    if (dagar < frist && !kropp.anda)
      throw fel(400,
        `Kallelsen är sen: ${SLAGNAMN[m.slag] || 'Mötet'} kräver ${frist} dagars frist och det är `
        + `${dagar} dagar kvar. Skicka ändå om styrelsen är överens om det.`);

    const mottagare = alla(
      `SELECT n.medlem_id, m.namn, m.epost FROM motesnarvaro n JOIN medlem m ON m.id=n.medlem_id
        WHERE n.mote_id=? AND m.epost IS NOT NULL AND m.epost <> ''`, m.id);
    if (!mottagare.length)
      throw fel(400, 'Ingen att kalla ännu. Lägg in röstlängden först – knappen "Kalla styrelsen" fyller den.');

    const text = brevKallelse(motet(m.id));
    const resultat = [];
    for (const mo of mottagare) {
      const r = await skicka({
        till: mo.epost,
        amne: `[HAK] Kallelse: ${titeln(m)} ${m.datum}${m.start ? ` kl ${m.start}` : ''}`,
        text,
        slag: 'kallelse',
      });
      resultat.push({ medlem_id: mo.medlem_id, namn: mo.namn, ...r });
    }
    uppdatera('mote', m.id, {
      kallelse_tid: nu(),
      status: m.status === 'planerat' ? 'kallat' : undefined,
      uppdaterad: nu(),
    });
    svar(res, 200, {
      ...motet(m.id),
      antal: resultat.length,
      skickade: resultat.filter((r) => r.skickad).length,
      sen: dagar < frist,
    });
  }),

  /** Protokollet som text, att klistra in eller skriva ut. */
  rutt('GET', '/api/moten/:id/protokoll.txt', 'medlem', ({ res, param, medlem }) => {
    const m = motet(Number(param.id));
    if (!m) throw fel(404, 'Mötet finns inte');
    if (m.status !== 'justerat' && !farSeUtkast(medlem))
      throw fel(403, 'Protokollet är inte justerat ännu.');
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `inline; filename="protokoll-${m.datum}.txt"`,
    });
    res.end(protokollText(m));
  }),
];

// ---------------------------------------------------------------------------
// Hjälparna
// ---------------------------------------------------------------------------

/** Dagar kvar till mötet. Negativt om det redan varit. */
const dagarTill = (d) =>
  Math.round((new Date(`${d}T00:00:00`) - new Date(`${idag()}T00:00:00`)) / 86400000);

/**
 * Nästa paragrafnummer i mötet: "§ 1", "§ 2", …
 *
 * Räknas ur den högsta paragraf som redan står i protokollet, inte ur
 * antalet rader. Antalet gav dubbletter så fort ett beslut tagits bort:
 * tre beslut minus det mittersta är två rader, och nästa blev "§ 3" en
 * gång till. Två paragrafer med samma nummer i samma protokoll gör
 * hänvisningen "enligt § 3" obrukbar, och det är hänvisningen som är hela
 * poängen med att numrera.
 *
 * Paragrafen är text, för "§ 12 b" förekommer. Därför läses det ledande
 * talet ut och bokstaven lämnas i fred.
 */
function nastaParagraf(mote_id) {
  const hogsta = alla('SELECT paragraf FROM beslut WHERE mote_id=?', mote_id)
    .map((b) => Number(String(b.paragraf || '').match(/\d+/)?.[0] ?? 0))
    .reduce((a, b) => Math.max(a, b), 0);
  return `§ ${hogsta + 1}`;
}

/**
 * Dagordningen ett nytt möte börjar med.
 *
 * Ett styrelsemöte har samma sex punkter varje gång, och årsmötet har de
 * punkter stadgarna kräver. Att skriva in dem för hand åtta gånger om året
 * är exakt den mikroadministration som ska bort – och den som glömmer
 * "Val av justerare" upptäcker det när protokollet ska justeras.
 */
export function standardpunkter(slag) {
  if (slag === 'arsmote' || slag === 'extra_arsmote')
    return [
      'Mötets öppnande',
      'Fastställande av röstlängd',
      'Fråga om mötet utlysts stadgeenligt',
      'Fastställande av dagordning',
      'Val av ordförande och sekreterare för mötet',
      'Val av två justerare tillika rösträknare',
      'Styrelsens verksamhetsberättelse',
      'Styrelsens förvaltningsberättelse',
      'Revisorernas berättelse',
      'Fråga om ansvarsfrihet för styrelsen',
      'Fastställande av medlemsavgifter',
      'Fastställande av verksamhetsplan och budget',
      'Val av styrelse och revisorer',
      'Val av valberedning',
      'Behandling av motioner och styrelsens förslag',
      'Mötets avslutande',
    ];
  return [
    'Mötets öppnande',
    'Val av justerare',
    'Föregående protokoll',
    'Ekonomisk rapport',
    'Uppföljning av tidigare beslut',
    'Övriga frågor',
    'Nästa möte',
    'Mötets avslutande',
  ];
}

/** Kallelsens brevtext: dagordningen, inte bara tid och plats. */
export function brevKallelse(m) {
  const rader = [
    `Kallelse till ${titeln(m).toLowerCase()}`,
    '',
    `Datum: ${m.datum}${m.start ? ` kl ${m.start}${m.slut ? `–${m.slut}` : ''}` : ''}`,
  ];
  if (m.plats) rader.push(`Plats: ${m.plats}`);
  if (m.lank) rader.push(`Länk: ${m.lank}`);
  rader.push('', 'Dagordning:');
  for (const [i, p] of m.punkter.entries()) {
    rader.push(`  ${i + 1}. ${p.rubrik}${p.foredragande ? ` (${p.foredragande})` : ''}`);
    if (p.underlag) rader.push(`     ${p.underlag}`);
  }
  const oppna = beslutslistan({}).filter((b) => b.mote_id !== m.id);
  if (oppna.length) {
    rader.push('', 'Beslut som inte är avslutade:');
    for (const b of oppna.slice(0, 15))
      rader.push(`  ${b.paragraf || '–'} ${b.rubrik}${b.ansvarig ? ` – ${b.ansvarig}` : ''}`
        + `${b.deadline ? ` (${b.deadline}${b.forsenat ? ', försenat' : ''})` : ''}`);
  }
  rader.push('', `Hela mötet: ${lank(`/moten/${m.id}`)}`, '', 'Backis');
  return rader.join('\n');
}

/** Protokollet i den form man klistrar in i ett dokument eller skriver ut. */
export function protokollText(m) {
  const narvarande = m.narvaro.filter((n) => n.lage === 'narvarande');
  const forhinder = m.narvaro.filter((n) => n.lage === 'anmalt_forhinder');
  const rader = [
    `PROTOKOLL — ${titeln(m)}`,
    `${m.datum}${m.start ? ` kl ${m.start}${m.slut ? `–${m.slut}` : ''}` : ''}`
      + `${m.plats ? `, ${m.plats}` : ''}`,
    '',
  ];
  if (m.status !== 'justerat') rader.push('*** UTKAST — protokollet är inte justerat ***', '');
  if (m.ordforande) rader.push(`Mötesordförande: ${m.ordforande}`);
  if (m.sekreterare) rader.push(`Sekreterare: ${m.sekreterare}`);
  const just = [m.justerare, m.justerare2].filter(Boolean);
  if (just.length) rader.push(`Justerare: ${just.join(', ')}`);
  rader.push('', `Närvarande (${narvarande.length}): ${narvarande.map((n) => n.namn).join(', ') || '–'}`);
  if (forhinder.length)
    rader.push(`Anmält förhinder: ${forhinder.map((n) => n.namn).join(', ')}`);
  if (m.sammanfattning) rader.push('', m.sammanfattning);

  for (const [i, p] of m.punkter.entries()) {
    rader.push('', `§ ${i + 1} ${p.rubrik}${p.foredragande ? ` (${p.foredragande})` : ''}`);
    if (p.anteckning) rader.push(p.anteckning);
    for (const b of m.beslut.filter((b) => b.punkt_id === p.id)) {
      rader.push(`  BESLUT: ${b.rubrik}`);
      if (b.text) rader.push(`  ${b.text}`);
      if (b.rostning) rader.push(`  (${b.rostning})`);
      if (b.ansvarig) rader.push(`  Ansvarig: ${b.ansvarig}${b.deadline ? `, klart ${b.deadline}` : ''}`);
    }
  }
  const losa = m.beslut.filter((b) => !b.punkt_id);
  if (losa.length) {
    rader.push('', 'Övriga beslut:');
    for (const b of losa) rader.push(`  ${b.paragraf || '–'} ${b.rubrik}`);
  }
  rader.push('', '', '_______________________        _______________________');
  rader.push(`${(m.sekreterare || 'Sekreterare').padEnd(30)}${just[0] || 'Justerare'}`);
  if (m.justerat_tid) rader.push('', `Justerat ${m.justerat_tid}.`);
  return `${rader.join('\n')}\n`;
}
