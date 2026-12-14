// Jourschemat: vem som svarar i telefon, och vem man ringer just nu.
//
// Läsningen är öppen för medlemmar. Den som står i backen klockan två på
// natten ska inte behöva ha en roll för att få veta vem hen får väcka –
// numret finns bara bakom inloggningen, aldrig publikt.
//
// Skrivningen ligger på backansvarig: schemat är ett åtagande för andra
// människor, och det ska inte gå att boka in någon annan på en natt i
// förbifarten.
import { alla, en, kor, spara, uppdatera } from '../db.mjs';
import { ettAv, fel, heltal, kravTxt, rutt, svar, txt } from '../http.mjs';
import { jourlage, krockar, luckor, minut, SLAG, telefonlank } from '../jour.mjs';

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
    const fran = minut(fraga.get('fran')) || minut(new Date().toISOString());
    const till = minut(fraga.get('till')) || minut(new Date(Date.now() + 42 * 864e5).toISOString());
    const pass = jourpass('WHERE j.till > ? AND j.fran < ?', fran, till);
    svar(res, 200, {
      fran,
      till,
      pass,
      nu: nulage(),
      reserv: reservnummer(),
      // Hålen ska synas innan natten hittar dem.
      luckor: luckor(pass, fran, till),
      krockar: krockar(pass),
    });
  }),

  rutt('POST', '/api/jour', 'backansvarig', ({ res, kropp, medlem }) => {
    const data = lasPass(kropp, { krav: true });
    kravNummer(data);
    const id = spara('jourpass', { ...data, skapad_av_id: medlem?.id ?? null });
    svar(res, 201, en(`${JOUR_SQL} WHERE j.id=?`, id));
  }),

  // Reservnumret står före /api/jour/:id med flit: ruttabellen tar
  // första träffen, och "reserv" hade annars lästs som ett id.
  rutt('GET', '/api/jour/reserv', 'medlem', ({ res }) => svar(res, 200, reservnummer())),

  /**
   * Klubbens stående nummer. Samma roll som resten av schemat: den som
   * lägger jourpassen är den som ser luckorna, och reservnumret är vad
   * luckorna faller tillbaka på.
   */
  rutt('PUT', '/api/jour/reserv', 'backansvarig', ({ res, kropp }) => {
    const telefon = txt(kropp.telefon, 40);
    if (telefon && !telefonlank(telefon))
      throw fel(400, `”${telefon}” ser inte ut som ett telefonnummer.`);
    skriv(RESERV_TELEFON, telefon, 'Numret jourknappen visar när schemat har en lucka');
    skriv(RESERV_NAMN, txt(kropp.namn, 120), 'Vem reservnumret går till');
    svar(res, 200, reservnummer());
  }),

  rutt('PUT', '/api/jour/:id', 'backansvarig', ({ res, param, kropp }) => {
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

  rutt('DELETE', '/api/jour/:id', 'backansvarig', ({ res, param }) => {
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
  rutt('POST', '/api/jour/rotation', 'backansvarig', ({ res, kropp, medlem }) => {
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
