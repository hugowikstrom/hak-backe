// Jouren: vem som svarar i telefon, och vem man ringer just nu.
//
// Schemat ligger i bemanningen. Jour är en position i rutnätet som alla
// andra, och att lägga jouren är att boka någon på ett jourpass – samma
// vy, samma knappar och samma utskick som resten av bemanningen. Det är
// enda sättet ett schema faktiskt blir lagt: sjuttio dialoger lägger
// ingen.
//
// Den här modulen äger det som är jourens eget och inte bemanningens:
// vem man ringer just nu, klubbens stående nummer, täckningsregeln och
// hålen. Läsningen är öppen för medlemmar – den som står i backen klockan
// två på natten ska inte behöva en roll för att få veta vem hen får väcka.
//
// `jourpass`-tabellen är inte längre schemat. Raderna står kvar som
// säkerhetskopia av flytten, men ingenting läser dem.
import { alla, en, kor, spara, uppdatera } from '../db.mjs';
import { fel, rutt, svar, txt } from '../http.mjs';
import { jourlage, krockar, luckor, minut, nuText, standardperiod, STANDARDREGEL, tackning, telefonlank } from '../jour.mjs';
import { passSlag } from '../tid.mjs';

/**
 * Klubbens stående nummer, för luckorna i schemat.
 *
 * Nycklarna läses direkt ur `installning` i stället för genom planbok.mjs:
 * jouren ska inte behöva dra in plånboken för att komma åt en tabell som
 * hör till hela föreningen.
 */
const RESERV_NAMN = 'jour_reserv_namn';
const RESERV_TELEFON = 'jour_reserv_telefon';

const las = (nyckel) => en('SELECT varde FROM installning WHERE nyckel=?', nyckel)?.varde ?? null;
const skriv = (nyckel, varde, beskrivning) => {
  if (varde == null || varde === '') kor('DELETE FROM installning WHERE nyckel=?', nyckel);
  else if (las(nyckel) != null) kor('UPDATE installning SET varde=?, beskrivning=coalesce(?, beskrivning) WHERE nyckel=?', String(varde), beskrivning, nyckel);
  else spara('installning', { nyckel, varde: String(varde), beskrivning });
};

const REGEL_FRAN = 'jour_produktion_fran';
const REGEL_TILL = 'jour_produktion_till';
const REGEL_DAGTID = 'jour_dagtid';

/**
 * Täckningsregeln: när jouren ska vara bemannad.
 *
 * Saknas produktionsperioden helt finns ingen regel att mäta mot, och
 * `null` är ett ärligare svar än en påhittad period. Då räknas hålen som
 * förut: all obemannad tid.
 */
export const tackningsregel = () => {
  const fran = las(REGEL_FRAN);
  const till = las(REGEL_TILL);
  if (!fran && !till) return null;
  return {
    produktion_fran: fran,
    produktion_till: till,
    dagtid: las(REGEL_DAGTID) || STANDARDREGEL.dagtid,
  };
};

export const reservnummer = () => {
  const telefon = las(RESERV_TELEFON);
  return telefon ? { namn: las(RESERV_NAMN) || 'Klubbens nummer', telefon } : null;
};

// ---------------------------------------------------------------------------
// Schemat, läst ur bemanningen
// ---------------------------------------------------------------------------

export const JOURPOSITION = 'jour';

/** Jourpositionen i bemanningen, eller null innan den satts upp. */
export const jourposition = () => en('SELECT * FROM position WHERE nyckel=?', JOURPOSITION);

const PASS_SQL = `
  SELECT p.id, p.datum, p.start, p.slut, p.anteckning, p.behov,
         b.id AS bokning_id, b.medlem_id, b.status AS bokningsstatus,
         m.namn AS medlem_namn, m.telefon AS medlem_telefon
    FROM pass p
    JOIN position pos ON pos.id=p.position_id AND pos.nyckel='${JOURPOSITION}'
    LEFT JOIN bokning b ON b.pass_id=p.id AND b.status IN ('bokad','tilldelad','narvarande')
    LEFT JOIN medlem m ON m.id=b.medlem_id
   ORDER BY p.datum, p.start`;

/**
 * Jourpassen i den form resten av jouren räknar på:
 * `{fran, till, medlem_id, namn, telefon, slag, anteckning}`.
 *
 * Bemanningen lagrar datum och klockslag var för sig. Ett jourdygn är
 * 08:00–08:00, alltså över midnatt, och då ligger slutet på nästa dygn.
 */
export function jourrader() {
  return alla(PASS_SQL).map((r) => ({
    id: r.id,
    fran: `${r.datum} ${r.start}`,
    till: r.slut > r.start ? `${r.datum} ${r.slut}` : `${nyDag(r.datum)} ${r.slut}`,
    medlem_id: r.medlem_id ?? null,
    namn: null,
    telefon: null,
    medlem_namn: r.medlem_namn ?? null,
    medlem_telefon: r.medlem_telefon ?? null,
    bokning_id: r.bokning_id ?? null,
    bokningsstatus: r.bokningsstatus ?? null,
    slag: 'ordinarie',
    anteckning: r.anteckning ?? null,
  }));
}

/**
 * Bara de pass någon faktiskt tagit.
 *
 * Ett jourdygn utan bokning täcker ingenting: det är en tom ruta i
 * rutnätet, och ska räknas som ett hål i schemat och inte som jour. Hade
 * de följt med hit hade `luckor()` sett dygnet som bemannat och tigit om
 * precis det man vill bli varnad för.
 */
export const jourpass = () => jourrader().filter((p) => p.medlem_id);

/** Läget just nu. Det enda knappen i backen behöver. */
export function nulage(nu = new Date()) {
  const pass = jourpass();
  return { ...jourlage({ pass, nu, reserv: reservnummer() }), reserv_satt: !!reservnummer() };
}

export const rutter = [
  /** Knappen i backen. Ett namn och ett nummer, eller ett ärligt nej. */
  rutt('GET', '/api/jour/nu', 'medlem', ({ res }) => svar(res, 200, nulage())),

  rutt('GET', '/api/jour', 'medlem', ({ res, fraga }) => {
    const fran = minut(fraga.get('fran')) || nuText();
    const till = minut(fraga.get('till')) || nuText(new Date(Date.now() + 42 * 864e5));
    const inom = (p) => p.till > fran && p.fran < till;
    const alla_pass = jourrader().filter(inom);
    // Hålen räknas på det någon tagit. Ett tomt jourdygn i rutnätet är ett
    // hål, inte en bemannad natt.
    const bemannade = alla_pass.filter((p) => p.medlem_id);
    const regel = tackningsregel();
    svar(res, 200, {
      fran,
      till,
      pass: alla_pass,
      obemannade: alla_pass.filter((p) => !p.medlem_id),
      nu: nulage(),
      reserv: reservnummer(),
      regel,
      tackning: tackning(regel, fran, till),
      // Hålen ska synas innan natten hittar dem – men bara de som är hål.
      luckor: luckor(bemannade, fran, till, regel),
      krockar: krockar(bemannade),
      position: jourposition(),
    });
  }),

  // Täckningsregeln och reservnumret står före /api/jour/:id med flit:
  // ruttabellen tar första träffen, och "reserv" hade annars lästs som
  // ett id.
  rutt('GET', '/api/jour/tackning', 'medlem', ({ res }) => svar(res, 200, tackningsregel())),

  /**
   * Vad jouren ska täcka. Dygnet runt under produktionsperioden, dagtid
   * däremellan – för om natten i mars står backen stilla, och ett schema
   * som larmar om varje sådan natt är ett schema ingen läser.
   */
  rutt('PUT', '/api/jour/tackning', '@jour', ({ res, kropp }) => {
    const datum = (v, vad) => {
      const t = txt(v, 10);
      if (t && !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw fel(400, `${vad} ska skrivas som ÅÅÅÅ-MM-DD.`);
      return t || null;
    };
    const fran = datum(kropp.produktion_fran, 'Produktionsperiodens start');
    const till = datum(kropp.produktion_till, 'Produktionsperiodens slut');
    if (fran && till && fran > till) throw fel(400, 'Produktionsperioden måste sluta efter att den börjat.');
    const dagtid = txt(kropp.dagtid, 11) || STANDARDREGEL.dagtid;
    if (!/^([0-2]\d:[0-5]\d)-([0-2]\d:[0-5]\d)$/.test(dagtid))
      throw fel(400, 'Dagtiden skrivs som HH:MM-HH:MM, till exempel 08:00-20:00.');
    skriv(REGEL_FRAN, fran, 'Snöläggningens produktionsperiod börjar – då har jouren dygnet runt');
    skriv(REGEL_TILL, till, 'Snöläggningens produktionsperiod slutar');
    skriv(REGEL_DAGTID, dagtid, 'Jourens täckning utanför produktionsperioden');
    svar(res, 200, tackningsregel());
  }),

  rutt('GET', '/api/jour/reserv', 'medlem', ({ res }) => svar(res, 200, reservnummer())),

  /**
   * Klubbens stående nummer. Samma roll som resten av schemat: den som
   * lägger jourpassen är den som ser luckorna, och reservnumret är vad
   * luckorna faller tillbaka på.
   */
  rutt('PUT', '/api/jour/reserv', '@jour', ({ res, kropp }) => {
    const telefon = txt(kropp.telefon, 40);
    if (telefon && !telefonlank(telefon))
      throw fel(400, `”${telefon}” ser inte ut som ett telefonnummer.`);
    skriv(RESERV_TELEFON, telefon, 'Numret jourknappen visar när schemat har en lucka');
    skriv(RESERV_NAMN, txt(kropp.namn, 120), 'Vem reservnumret går till');
    svar(res, 200, reservnummer());
  }),

];

// ---------------------------------------------------------------------------
// Jouren vid uppstart
// ---------------------------------------------------------------------------

const FLYTTAD = 'jour_flyttad_till_bemanning';

/**
 * Jourpositionen i bemanningen. Skapas en gång och återanvänds.
 *
 * `kravs_roll` är satt med flit. Rutnätet döljer bokningsknappen för
 * positioner vars rollkrav man inte uppfyller, och jour är inget man bokar
 * sig på för att man vill ha timmar – det är ett åtagande att svara i
 * telefon mitt i natten. Anläggningsansvarig ligger över backansvarig i
 * rang och berörs inte.
 */
export function sakerstallJourposition() {
  const fanns = jourposition();
  if (fanns) return fanns;
  spara('position', {
    nyckel: JOURPOSITION,
    namn: 'Jour',
    kortnamn: 'JOUR',
    farg: '#c0564f',
    // Sist i rutnätet: jouren är inte en plats i backen utan ett nummer
    // som ska svara, och hör inte hemma mellan liftarna.
    ordning: 90,
    kravs_roll: 'backansvarig',
    aktiv: 1,
  });
  return jourposition();
}

/**
 * Ett jourdygn som ett bemanningspass, med den som tagit det bokad på sig.
 *
 * Idempotent: `UNIQUE(datum, start, position_id)` gör att samma dygn inte
 * kan läggas två gånger, och en bokning som redan finns lämnas i fred.
 */
function laggJourpass(position_id, { fran, till, medlem_id = null, anteckning = null }) {
  const datum = fran.slice(0, 10);
  const start = fran.slice(11, 16);
  const slut = till.slice(11, 16);
  const fanns = en('SELECT * FROM pass WHERE datum=? AND start=? AND position_id=?', datum, start, position_id);
  const id =
    fanns?.id ??
    spara('pass', {
      datum, start, slut, position_id,
      behov: 1,
      slag: passSlag(start, slut),
      publicerad: 1,
      anteckning,
    });
  if (medlem_id && !en('SELECT id FROM bokning WHERE pass_id=? AND medlem_id=?', id, medlem_id))
    // Tilldelad och inte bokad: det var systemet eller den som lägger
    // schemat som satte personen, inte personen själv.
    spara('bokning', { pass_id: id, medlem_id, status: 'tilldelad', kalla: 'admin' });
  return id;
}

/** Ett spann uppdelat i dygn, med överlämning vid samma klockslag. */
function delaPerDygn(fran, till) {
  const ut = [];
  let kant = fran;
  while (kant < till && ut.length < 400) {
    const nasta = `${nyDag(kant)} ${kant.slice(11, 16)}`;
    const slut = nasta < till ? nasta : till;
    ut.push({ fran: kant, till: slut });
    kant = slut;
  }
  return ut;
}

/**
 * Flyttar ett gammalt jourschema in i bemanningen, en gång.
 *
 * Raderna i `jourpass` lämnas kvar. Det är en säkerhetskopia av flytten,
 * inte ett schema: ingenting läser dem längre, och att radera dem hör till
 * en senare ändring när den nya vägen gått en säsong.
 */
function flyttaJourpass(position_id, nu) {
  if (las(FLYTTAD)) return 0;
  let flyttade = 0;
  for (const g of alla('SELECT * FROM jourpass WHERE till > ? ORDER BY fran', nu)) {
    // Ett pass som stod på ett löst namn går inte att boka – bokningen
    // pekar på en medlemsrad. Namnet och numret skrivs då i passets
    // anteckning och dygnet lämnas obemannat, så att det syns som ett hål
    // att fylla i stället för att tyst försvinna.
    const utan = !g.medlem_id;
    // Systemets egen förklaring pekade på en Ändra-knapp som inte finns
    // kvar. Den skrivs om i flytten – en anteckning som hänvisar till ett
    // ställe som inte existerar är sämre än ingen alls.
    const text = String(g.anteckning || '').replace(
      /lämna över dygn med Ändra\.?/i,
      'lägg om dygn i bemanningen.'
    ) || null;
    const kontakttext = utan && g.namn ? `Stod på ${g.namn}${g.telefon ? ` ${g.telefon}` : ''}` : null;
    const anteckning = [text, kontakttext].filter(Boolean).join(' · ') || null;
    for (const d of delaPerDygn(minut(g.fran), minut(g.till))) {
      laggJourpass(position_id, { ...d, medlem_id: g.medlem_id, anteckning });
      flyttade++;
    }
    if (utan)
      console.warn(
        `Jourpasset ${g.fran} stod på ett namn utan medlemsrad (${g.namn || 'okänt'}) – flyttat som obemannat jourpass med kontakten i anteckningen.`
      );
  }
  skriv(FLYTTAD, nuText(), 'När jourschemat flyttades in i bemanningen');
  return flyttade;
}

/**
 * Sätter upp jouren från miljön, en gång, och gör sedan ingenting.
 *
 * Varför miljön och inte fröfilen: repot är publikt. Ett riktigt namn och
 * mobilnummer som skrivs i kod ligger kvar i git-historiken även efter att
 * de tagits bort, och går inte att ta tillbaka. HAK_JOURNAMN och
 * HAK_JOURNUMMER står i drift/hak.env, som aldrig checkas in.
 *
 * Saknas de händer ingenting alls. En utvecklingsmiljö ska inte kunna få en
 * riktig människas telefonnummer av misstag, och en jourknapp utan nummer
 * säger det rakt ut i stället för att ringa fel.
 */
export function sakerstallJour() {
  // Positionen och flytten först, och utan att fråga efter miljön.
  // Rutnätet ska ha sin jourrad i varje installation, och ett schema som
  // redan finns ska flyttas med även där inget journummer är satt – annars
  // hade raderna blivit kvar i en tabell ingen längre läser.
  const position = sakerstallJourposition();
  const nu = nuText();
  const flyttade = flyttaJourpass(position.id, nu);

  const namn = (process.env.HAK_JOURNAMN || '').trim();
  const telefon = (process.env.HAK_JOURNUMMER || '').trim();
  if (!namn || !telefon) return { position_id: position.id, pass: 0, flyttade };
  if (!telefonlank(telefon)) {
    console.warn(`HAK_JOURNUMMER ser inte ut som ett telefonnummer: ${telefon.slice(0, 4)}…`);
    return { position_id: position.id, pass: 0, flyttade };
  }

  // Den som har stolen. Namn och nummer hör hemma på medlemsraden, inte på
  // varje jourpass – byter hen telefon ska det räcka att ändra på ett ställe.
  const ansvarig =
    en("SELECT * FROM medlem WHERE roll='anlaggningsansvarig' AND aktiv=1 ORDER BY id LIMIT 1") ||
    en("SELECT * FROM medlem WHERE roll='admin' AND aktiv=1 ORDER BY id LIMIT 1");
  if (!ansvarig) return { position_id: position.id, pass: 0, flyttade };
  if (ansvarig.namn !== namn || ansvarig.telefon !== telefon)
    uppdatera('medlem', ansvarig.id, { namn, telefon });

  // Klubbens stående nummer. Jourlägets egen regel gäller fortfarande:
  // reserven presenteras som reserv, aldrig som schemalagd jour.
  skriv(RESERV_NAMN, namn, 'Klubbens stående journummer – namn');
  skriv(RESERV_TELEFON, telefon, 'Klubbens stående journummer');

  // Täckningsregeln kom till med fröet, och fröet körs bara på en tom
  // databas. En klubb som redan var igång hade alltså ingen regel – och
  // utan regel läggs inget schema ut, hur många gånger man än startar om.
  // Saknas den skrivs utgångspunkten in, synlig och ändringsbar under
  // Täckning, i stället för att joursidan står tom igen.
  if (!tackningsregel()) {
    const p = standardperiod();
    skriv(REGEL_FRAN, p.produktion_fran, 'Snöläggningens produktionsperiod börjar – då har jouren dygnet runt');
    skriv(REGEL_TILL, p.produktion_till, 'Snöläggningens produktionsperiod slutar');
    skriv(REGEL_DAGTID, p.dagtid, 'Jourens täckning utanför produktionsperioden');
  }

  const regel = tackningsregel();
  const framat = jourrader().filter((p) => p.till > nu).length;
  if (framat > 0 || !regel) return { medlem_id: ansvarig.id, pass: 0, flyttade };

  // Inget schema framåt: lägg ut ett, ett pass per dygn, enligt
  // täckningsregeln. Ett dygn i taget gör att ett enskilt dygn går att
  // lämna över till någon annan – numera genom att boka om rutan i
  // bemanningen.
  const pass = schemalagg(regel, nu, 4);
  pass.forEach((p, i) =>
    laggJourpass(position.id, {
      ...p,
      medlem_id: ansvarig.id,
      // Förklaringen står på första passet, inte på alla sjuttio. Samma
      // mening upprepad varje rad är brus, och brus är det man slutar läsa.
      anteckning: i === 0
        ? 'Lagt av systemet vid uppstart. Hela perioden går på en person tills schemat är satt – lägg om dygn i bemanningen.'
        : null,
    })
  );
  return { medlem_id: ansvarig.id, pass: pass.length, flyttade };
}

/**
 * Schemat som perioder: ett pass per dygn, överlämning vid täckningens
 * början, fram till `veckorEfter` veckor efter produktionsperiodens slut.
 *
 * Täckningen säger redan vilka timmar som ska bemannas – dygnet runt under
 * produktionen, dagtid däremellan. Här delas den bara upp i dygn, så att
 * varje dygn blir en rad någon kan ta över.
 */
export function schemalagg(regel, fran, veckorEfter = 4) {
  const start = minut(fran);
  const slutDatum = regel.produktion_till
    ? new Date(`${regel.produktion_till}T12:00:00`)
    : new Date(`${start.slice(0, 10)}T12:00:00`);
  slutDatum.setDate(slutDatum.getDate() + veckorEfter * 7);
  const p = (n) => String(n).padStart(2, '0');
  const till = `${slutDatum.getFullYear()}-${p(slutDatum.getMonth() + 1)}-${p(slutDatum.getDate())} 00:00`;
  if (till <= start) return [];

  // Överlämningen sker vid täckningens dagtidsstart – 08:00. Inte vid den
  // klockslag schemat råkar läggas ut, för ett byte mitt i natten är ett
  // byte någon missar.
  const overlamning = (regel.dagtid || STANDARDREGEL.dagtid).slice(0, 5);

  // Täckningen slår ihop produktionsdygnen till en obruten sträcka. Här
  // delas den upp igen, vid överlämningen varje dygn. Första passet blir
  // kortare än ett dygn, och det är rätt: det börjar nu.
  return tackning(regel, start, till).flatMap((period) => {
    const ut = [];
    let kant = period.fran;
    while (kant < period.till) {
      const idag = `${kant.slice(0, 10)} ${overlamning}`;
      const nasta = idag > kant ? idag : `${nyDag(kant)} ${overlamning}`;
      const slut = nasta < period.till ? nasta : period.till;
      ut.push({ fran: kant, till: slut });
      kant = slut;
    }
    return ut;
  });
}

/** Dagen efter en tidpunkt, som datumtext. */
function nyDag(tid) {
  const d = new Date(`${tid.slice(0, 10)}T12:00:00`);
  d.setDate(d.getDate() + 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
