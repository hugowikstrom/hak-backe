// Jourschemat: vem som svarar i telefon, och vem man ringer just nu.
//
// Läsningen är öppen för medlemmar. Den som står i backen klockan två på
// natten ska inte behöva ha en roll för att få veta vem hen får väcka –
// numret finns bara bakom inloggningen, aldrig publikt.
//
// Skrivningen kräver behörigheten `jour`: anläggningsansvarig, eller den
// som fått uppdraget `jouransvarig` tilldelat. Schemat är ett åtagande för
// andra människor, och det ska inte gå att boka in någon annan på en natt i
// förbifarten.
import { alla, en, kor, spara, uppdatera } from '../db.mjs';
import { ettAv, fel, heltal, kravTxt, rutt, svar, txt } from '../http.mjs';
import { jourlage, krockar, luckor, minut, nuText, SLAG, standardperiod, STANDARDREGEL, tackning, telefonlank } from '../jour.mjs';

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

const JOUR_SQL = `
  SELECT j.*, m.namn AS medlem_namn, m.telefon AS medlem_telefon, s.namn AS skapad_av
    FROM jourpass j
    LEFT JOIN medlem m ON m.id=j.medlem_id
    LEFT JOIN medlem s ON s.id=j.skapad_av_id`;

export const jourpass = (villkor = '', ...p) =>
  alla(`${JOUR_SQL} ${villkor} ORDER BY j.fran, j.slag DESC`, ...p);

/** Läget just nu. Det enda knappen i backen behöver. */
export function nulage(nu = new Date()) {
  // Hela spannet runt nu räcker: ett jourpass som pågår kan ha börjat för
  // en vecka sedan, och nästa kan ligga en månad bort.
  const pass = jourpass();
  return { ...jourlage({ pass, nu, reserv: reservnummer() }), reserv_satt: !!reservnummer() };
}

function lasPass(kropp, { krav = false } = {}) {
  const fran = minut(krav ? kravTxt(kropp.fran, 'Från', 20) : txt(kropp.fran, 20));
  const till = minut(krav ? kravTxt(kropp.till, 'Till', 20) : txt(kropp.till, 20));
  if (fran && till && fran >= till) throw fel(400, 'Jourpasset måste sluta efter att det börjat.');
  const medlem_id = kropp.medlem_id === undefined ? undefined : heltal(kropp.medlem_id);
  const namn = kropp.namn === undefined ? undefined : txt(kropp.namn, 120);
  const telefon = kropp.telefon === undefined ? undefined : txt(kropp.telefon, 40);
  if (telefon && !telefonlank(telefon))
    throw fel(400, `”${telefon}” ser inte ut som ett telefonnummer.`);
  return {
    fran: fran ?? undefined,
    till: till ?? undefined,
    medlem_id,
    namn,
    telefon,
    slag: kropp.slag === undefined ? undefined : (ettAv(kropp.slag, SLAG, 'Slag') || 'ordinarie'),
    anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning),
  };
}

/**
 * Ett jourpass utan nummer är ingen jour. Antingen en medlem med telefon,
 * eller ett namn och ett nummer – allt annat ser ut som ett svar men är det
 * inte när någon trycker på knappen.
 */
function kravNummer(data, id = null) {
  const befintlig = id ? en('SELECT * FROM jourpass WHERE id=?', id) : {};
  const medlem_id = data.medlem_id === undefined ? befintlig.medlem_id : data.medlem_id;
  const telefon = data.telefon === undefined ? befintlig.telefon : data.telefon;
  const namn = data.namn === undefined ? befintlig.namn : data.namn;
  if (telefon) return;
  if (medlem_id) {
    const m = en('SELECT namn, telefon FROM medlem WHERE id=?', medlem_id);
    if (!m) throw fel(400, 'Medlemmen finns inte');
    if (!m.telefon)
      throw fel(400, `${m.namn} har inget telefonnummer i registret. Skriv in ett nummer på jourpasset, annars går jouren inte att ringa.`);
    return;
  }
  if (namn) throw fel(400, `Skriv ett telefonnummer till ${namn} – ett namn utan nummer går inte att ringa.`);
  throw fel(400, 'Välj en medlem, eller skriv namn och telefonnummer.');
}

export const rutter = [
  /** Knappen i backen. Ett namn och ett nummer, eller ett ärligt nej. */
  rutt('GET', '/api/jour/nu', 'medlem', ({ res }) => svar(res, 200, nulage())),

  rutt('GET', '/api/jour', 'medlem', ({ res, fraga }) => {
    const fran = minut(fraga.get('fran')) || nuText();
    const till = minut(fraga.get('till')) || minut(new Date(Date.now() + 42 * 864e5).toISOString());
    const pass = jourpass('WHERE j.till > ? AND j.fran < ?', fran, till);
    const regel = tackningsregel();
    svar(res, 200, {
      fran,
      till,
      pass,
      nu: nulage(),
      reserv: reservnummer(),
      regel,
      tackning: tackning(regel, fran, till),
      // Hålen ska synas innan natten hittar dem – men bara de som är hål.
      luckor: luckor(pass, fran, till, regel),
      krockar: krockar(pass),
    });
  }),

  rutt('POST', '/api/jour', '@jour', ({ res, kropp, medlem }) => {
    const data = lasPass(kropp, { krav: true });
    kravNummer(data);
    const id = spara('jourpass', { ...data, skapad_av_id: medlem?.id ?? null });
    svar(res, 201, en(`${JOUR_SQL} WHERE j.id=?`, id));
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

  rutt('PUT', '/api/jour/:id', '@jour', ({ res, param, kropp }) => {
    const p = en('SELECT * FROM jourpass WHERE id=?', param.id);
    if (!p) throw fel(404, 'Jourpasset finns inte');
    const data = lasPass(kropp);
    const fran = data.fran ?? p.fran;
    const till = data.till ?? p.till;
    if (fran >= till) throw fel(400, 'Jourpasset måste sluta efter att det börjat.');
    kravNummer(data, p.id);
    uppdatera('jourpass', p.id, data);
    svar(res, 200, en(`${JOUR_SQL} WHERE j.id=?`, p.id));
  }),

  rutt('DELETE', '/api/jour/:id', '@jour', ({ res, param }) => {
    const p = en('SELECT * FROM jourpass WHERE id=?', param.id);
    if (!p) throw fel(404, 'Jourpasset finns inte');
    kor('DELETE FROM jourpass WHERE id=?', p.id);
    svar(res, 200, { borttaget: p.id });
  }),

  /**
   * Lägger ut en rotation: samma personer varvar, ett pass var.
   *
   * Det är så ett jourschema faktiskt sätts – "vi tre turas om en vecka i
   * taget från måndag" – och att knappa in tjugo rader för hand är hur
   * scheman slutar ha luckor.
   */
  rutt('POST', '/api/jour/rotation', '@jour', ({ res, kropp, medlem }) => {
    const start = minut(kravTxt(kropp.fran, 'Från', 20));
    const timmar = Math.max(1, Math.min(24 * 31, Number(kropp.timmar) || 168));
    const varv = Math.max(1, Math.min(60, heltal(kropp.antal, 1)));
    const deltagare = (Array.isArray(kropp.deltagare) ? kropp.deltagare : []).filter(Boolean);
    if (!deltagare.length) throw fel(400, 'Välj minst en som ska gå i rotationen.');

    const skapade = [];
    let kant = new Date(`${start.replace(' ', 'T')}:00`);
    for (let i = 0; i < varv; i++) {
      const d = deltagare[i % deltagare.length];
      const slut = new Date(kant.getTime() + timmar * 36e5);
      const data = lasPass(
        {
          fran: lokal(kant), till: lokal(slut),
          medlem_id: d.medlem_id ?? null, namn: d.namn ?? null, telefon: d.telefon ?? null,
          slag: d.slag ?? 'ordinarie', anteckning: kropp.anteckning ?? null,
        },
        { krav: true }
      );
      kravNummer(data);
      skapade.push(spara('jourpass', { ...data, skapad_av_id: medlem?.id ?? null }));
      kant = slut;
    }
    svar(res, 201, { skapade: skapade.length, pass: jourpass('WHERE j.id IN (' + skapade.map(() => '?').join(',') + ')', ...skapade) });
  }),

];

/** Lokal tid som "YYYY-MM-DD HH:MM" – samma form som allt annat jämförs i. */
function lokal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// Jouren vid uppstart
// ---------------------------------------------------------------------------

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
  const namn = (process.env.HAK_JOURNAMN || '').trim();
  const telefon = (process.env.HAK_JOURNUMMER || '').trim();
  if (!namn || !telefon) return null;
  if (!telefonlank(telefon)) {
    console.warn(`HAK_JOURNUMMER ser inte ut som ett telefonnummer: ${telefon.slice(0, 4)}…`);
    return null;
  }

  // Den som har stolen. Namn och nummer hör hemma på medlemsraden, inte på
  // varje jourpass – byter hen telefon ska det räcka att ändra på ett ställe.
  const ansvarig =
    en("SELECT * FROM medlem WHERE roll='anlaggningsansvarig' AND aktiv=1 ORDER BY id LIMIT 1") ||
    en("SELECT * FROM medlem WHERE roll='admin' AND aktiv=1 ORDER BY id LIMIT 1");
  if (!ansvarig) return null;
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
  // Lokal tid, inte toISOString(): den ligger en timme fel i svensk
  // vintertid och två på sommaren, och ett schema som börjar i går kväll
  // för att klockan var 00:30 är inte ett schema man litar på.
  const nu = nuText();
  const framat = en('SELECT count(*) AS n FROM jourpass WHERE till > ?', nu)?.n ?? 0;
  if (framat > 0 || !regel) return { medlem_id: ansvarig.id, pass: 0 };

  // Inget schema framåt: lägg ut ett, ett pass per dygn, enligt
  // täckningsregeln. Ett dygn i taget gör att ett enskilt dygn går att
  // lämna över till någon annan med en ändring.
  const pass = schemalagg(regel, nu, 4);
  pass.forEach((p, i) =>
    spara('jourpass', {
      fran: p.fran, till: p.till,
      medlem_id: ansvarig.id, namn: null, telefon: null,
      slag: 'ordinarie',
      // Förklaringen står på första passet, inte på alla sjuttio. Samma
      // mening upprepad varje rad är brus, och brus är det man slutar läsa.
      anteckning: i === 0
        ? 'Lagt av systemet vid uppstart. Hela perioden går på en person tills rotationen är satt – lämna över dygn med Ändra.'
        : null,
      skapad_av_id: null,
    })
  );
  return { medlem_id: ansvarig.id, pass: pass.length };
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
