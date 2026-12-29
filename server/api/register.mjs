// Register: medlemmar, områden, utrustning, positioner, säsonger.
import { alla, en, kor, spara, uppdatera } from '../db.mjs';
import { allaMedlemmar, hasha, publikMedlem, RANG } from '../auth.mjs';
import {
  behorigheterAvKompetenser, BEHORIGHETSNAMN, far, minstRoll, rollNiva,
} from '../behorighet.mjs';
import { bool, datum, ettAv, fel, heltal, kravTxt, num, rutt, svar, txt } from '../http.mjs';
import { nu } from '../tid.mjs';

const ROLLER = Object.keys(RANG);
const UTRUSTNINGSTYPER = ['lans', 'flakt', 'pumpstation', 'kompressor', 'lift', 'band', 'pistmaskin', 'ovrigt'];

export const utrustningslista = () =>
  alla(`SELECT u.*, o.namn AS omrade FROM utrustning u
        LEFT JOIN omrade o ON o.id=u.omrade_id
        ORDER BY o.ordning, u.ordning, u.namn`);

export const positionslista = () => alla('SELECT * FROM position ORDER BY ordning, namn');
export const omradeslista = () => alla('SELECT * FROM omrade ORDER BY ordning, namn');
export const aktivSasong = () =>
  en('SELECT * FROM sasong WHERE aktiv=1 ORDER BY start DESC LIMIT 1') ||
  en('SELECT * FROM sasong ORDER BY start DESC LIMIT 1');

/**
 * Ingen får sätta en högre roll än sin egen.
 *
 * `rollNiva()` och inte `medlem.roll`: en medlem kan ha fått sin nivå
 * genom en tillträdesgrupps `roll_golv`, och då ska den nivån gälla här
 * också – annars nekas någon som rutten redan släppt in.
 */
function kravRang(medlem, onskadRoll) {
  if (!onskadRoll) return;
  if (!(onskadRoll in RANG)) return;           // ettAv() kastar strax ändå
  if (RANG[onskadRoll] > rollNiva(medlem))
    throw fel(403, 'Du kan inte sätta en högre roll än din egen');
}

/**
 * Kompetensen är en behörighetsutdelning förklädd till bemanningsnotering.
 *
 * Fältet heter "kompetens – vilka positioner medlemmen kan bemanna", men
 * tre behörigheter hänger på det: `fik` och `uthyrning` ger `kassa`,
 * `uthyrning` och `liftkort`. Att kryssa i Fiket i matrikeln är alltså
 * att dela ut kassan.
 *
 * Två saker prövas, och ingendera gjordes förut:
 *
 *   1. Att nyckeln är en riktig position. Listan sparades rakt in som
 *      JSON, så `["vadsomhelst"]` gick igenom – och den dagen en ny
 *      behörighet får en kompetensnyckel är en oprövad sträng en lucka.
 *   2. Att den som sätter kompetensen själv har det hen delar ut. Annars
 *      går `provaDelning()` i tilltrade.mjs – spärren som säger att ingen
 *      ger bort mer än hen har – att runda via matrikeln.
 *
 * I dag ger ingen kompetens mer än en backansvarig redan har, så punkt 2
 * ändrar ingenting för någon. Den finns för att nästa rad i BEHORIGHETER
 * inte ska öppna en dörr som ingen letar efter.
 */
function kravKompetens(medlem, kompetens) {
  if (kompetens === undefined) return undefined;
  if (!Array.isArray(kompetens)) throw fel(400, 'Kompetensen är en lista med positioner.');
  const nycklar = [...new Set(kompetens.map((k) => String(k)))];
  const giltiga = new Set(positionslista().map((p) => p.nyckel));
  for (const k of nycklar)
    if (!giltiga.has(k)) throw fel(400, `Okänd position: ${k}`);
  if (medlem?.roll !== 'admin')
    for (const b of behorigheterAvKompetenser(nycklar))
      if (!far(medlem, b))
        throw fel(403,
          `Kompetensen ger "${BEHORIGHETSNAMN[b] || b}" och den har du inte själv.`);
  return nycklar;
}

export const rutter = [
  // ---- medlemmar ----
  // Alla får namnlistan – schemat behöver den. Personuppgifterna följer
  // bara med till den som har hand om medlemsregistret.
  rutt('GET', '/api/medlemmar', 'medlem', ({ res, medlem }) =>
    svar(res, 200, allaMedlemmar({ medMatrikel: far(medlem, 'medlemsregister') }))),

  rutt('POST', '/api/medlemmar', 'backansvarig', ({ res, kropp, medlem }) => {
    const anvandarnamn = kravTxt(kropp.anvandarnamn, 'Användarnamn', 40).toLowerCase();
    // Samma rangspärr som i PUT nedan. Utan den kan en backansvarig skapa
    // ett admin-konto och logga in på det – hela behörighetsmodellen
    // faller på en enda rad. PUT hade spärren, POST hade den inte.
    kravRang(medlem, kropp.roll);
    if (en('SELECT id FROM medlem WHERE lower(anvandarnamn)=?', anvandarnamn))
      throw fel(409, 'Användarnamnet finns redan');
    const id = spara('medlem', {
      anvandarnamn,
      namn: kravTxt(kropp.namn, 'Namn', 120),
      epost: txt(kropp.epost, 160),
      telefon: txt(kropp.telefon, 40),
      losenordshash: hasha(txt(kropp.losenord) || 'hak'),
      // Lösenordet är satt av någon annan, hur det än kom till. Det
      // byts vid första inloggningen – se byt_losen i schema.sql.
      byt_losen: 1,
      roll: ettAv(kropp.roll, ROLLER, 'Roll') || 'medlem',
      kvot_timmar: num(kropp.kvot_timmar),
      kompetens: JSON.stringify(kravKompetens(medlem, kropp.kompetens) ?? []),
      anteckning: txt(kropp.anteckning),
    });
    svar(res, 201, publikMedlem(en('SELECT * FROM medlem WHERE id=?', id)));
  }),

  rutt('PUT', '/api/medlemmar/:id', 'backansvarig', ({ res, param, kropp, medlem }) => {
    const m = en('SELECT * FROM medlem WHERE id=?', param.id);
    if (!m) throw fel(404, 'Medlemmen finns inte');
    // Rangspärren gäller den roll man SÄTTER. Den sa ingenting om vem man
    // sätter den på: en backansvarig kunde göra administratören till medlem,
    // eller stänga av kontot. Den som står över en rör man varken roll
    // eller aktiv på. Oförändrad roll släpps igenom – lådan skickar alltid
    // med rollen, och annars gick inte ens telefonnumret att rätta.
    const over = rollNiva(m) > rollNiva(medlem);
    const byterRoll = kropp.roll !== undefined && kropp.roll !== m.roll;
    if (over && byterRoll)
      throw fel(403, 'Du kan inte ändra rollen på någon med högre behörighet än din egen');
    if (over && kropp.aktiv !== undefined && !kropp.aktiv && m.aktiv)
      throw fel(403, 'Du kan inte stänga av någon med högre behörighet än din egen');
    if (byterRoll) kravRang(medlem, kropp.roll);
    // Rangspärren ovan gäller bara fältet `roll`. Lösenordsvägen gick
    // förbi den: man höjer inte sin egen roll, man tar över ett konto som
    // redan har högre. Därför samma spärr på den som byts.
    if (kropp.losenord !== undefined && rollNiva(m) > rollNiva(medlem))
      throw fel(403, 'Du kan inte byta lösenord på någon med högre behörighet än din egen');
    // Personuppgifterna i matrikeln rörs bara av medlemsansvariga.
    const matrikel = far(medlem, 'medlemsregister')
      ? {
          medlemsnummer: txt(kropp.medlemsnummer, 20),
          fornamn: txt(kropp.fornamn, 60),
          efternamn: txt(kropp.efternamn, 60),
          fodelsedatum: kropp.fodelsedatum === undefined ? undefined : datum(kropp.fodelsedatum, 'Födelsedatum'),
          adress: txt(kropp.adress, 120),
          postnummer: txt(kropp.postnummer, 10),
          ort: txt(kropp.ort, 60),
          // `funktion` och `system` är konton som inte är människor och
          // inte debiteras medlemsavgift. Se server/api/avgifter.mjs.
          kategori: ettAv(kropp.kategori,
            ['aktiv', 'stod', 'familj', 'heders', 'ledare', 'provapa', 'funktion'], 'Kategori'),
          intradesdatum: kropp.intradesdatum === undefined ? undefined : datum(kropp.intradesdatum, 'Inträde'),
          utradesdatum: kropp.utradesdatum === undefined ? undefined : datum(kropp.utradesdatum, 'Utträde'),
          malsman_namn: txt(kropp.malsman_namn, 80),
          malsman_telefon: txt(kropp.malsman_telefon, 40),
          malsman_epost: txt(kropp.malsman_epost, 120),
          nodkontakt_namn: txt(kropp.nodkontakt_namn, 80),
          nodkontakt_telefon: txt(kropp.nodkontakt_telefon, 40),
          licens: txt(kropp.licens, 60),
          licens_till: kropp.licens_till === undefined ? undefined : datum(kropp.licens_till, 'Licens till'),
          samtycke_bild: kropp.samtycke_bild === undefined ? undefined : kropp.samtycke_bild ? 1 : 0,
          samtycke_tid: kropp.samtycke_bild ? nu() : undefined,
          belastningsregister_visat:
            kropp.belastningsregister_visat === undefined ? undefined : datum(kropp.belastningsregister_visat, 'Datum'),
        }
      : {};
    uppdatera('medlem', m.id, {
      ...matrikel,
      namn: txt(kropp.namn, 120),
      epost: txt(kropp.epost, 160),
      telefon: txt(kropp.telefon, 40),
      roll: ettAv(kropp.roll, ROLLER, 'Roll'),
      aktiv: bool(kropp.aktiv),
      kvot_timmar: kropp.kvot_timmar === undefined ? undefined : num(kropp.kvot_timmar),
      kompetens: kropp.kompetens === undefined
        ? undefined
        : JSON.stringify(kravKompetens(medlem, kropp.kompetens || [])),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning),
      losenordshash: kropp.losenord ? hasha(String(kropp.losenord)) : undefined,
      // Ett lösenord någon annan satt gäller till första inloggningen.
      // Gäller också hjälpen "jag har glömt mitt": den som får ett nytt
      // av backansvarig ska välja sitt eget direkt efteråt.
      byt_losen: kropp.losenord ? 1 : undefined,
    });
    if (kropp.losenord) kor('DELETE FROM session WHERE medlem_id=?', m.id);
    svar(res, 200, publikMedlem(en('SELECT * FROM medlem WHERE id=?', m.id)));
  }),

  // ---- områden ----
  rutt('GET', '/api/omraden', 'medlem', ({ res }) => svar(res, 200, omradeslista())),

  rutt('POST', '/api/omraden', 'backansvarig', ({ res, kropp }) => {
    const id = spara('omrade', {
      namn: kravTxt(kropp.namn, 'Namn', 80),
      slag: ettAv(kropp.slag, ['backe', 'lift', 'byggnad', 'ovrigt'], 'Slag') || 'backe',
      ordning: heltal(kropp.ordning, 0),
    });
    svar(res, 201, en('SELECT * FROM omrade WHERE id=?', id));
  }),

  rutt('PUT', '/api/omraden/:id', 'backansvarig', ({ res, param, kropp }) => {
    uppdatera('omrade', param.id, {
      namn: txt(kropp.namn, 80),
      slag: ettAv(kropp.slag, ['backe', 'lift', 'byggnad', 'ovrigt'], 'Slag'),
      ordning: kropp.ordning === undefined ? undefined : heltal(kropp.ordning, 0),
      aktiv: bool(kropp.aktiv),
    });
    svar(res, 200, en('SELECT * FROM omrade WHERE id=?', param.id));
  }),

  // ---- utrustning ----
  rutt('GET', '/api/utrustning', 'medlem', ({ res }) => svar(res, 200, utrustningslista())),

  rutt('POST', '/api/utrustning', 'backansvarig', ({ res, kropp }) => {
    const id = spara('utrustning', {
      namn: kravTxt(kropp.namn, 'Namn', 80),
      typ: ettAv(kropp.typ, UTRUSTNINGSTYPER, 'Typ') || 'ovrigt',
      omrade_id: heltal(kropp.omrade_id),
      placering: txt(kropp.placering, 120),
      status: ettAv(kropp.status, ['drift', 'service', 'ur_drift'], 'Status') || 'drift',
      munstycken: heltal(kropp.munstycken),
      tillverkare: txt(kropp.tillverkare, 80),
      modell: txt(kropp.modell, 80),
      serienummer: txt(kropp.serienummer, 80),
      i_bruk_sedan: datum(kropp.i_bruk_sedan, 'I bruk sedan'),
      drifttimmar: num(kropp.drifttimmar),
      anteckning: txt(kropp.anteckning),
      ordning: heltal(kropp.ordning, 0),
    });
    svar(res, 201, en('SELECT * FROM utrustning WHERE id=?', id));
  }),

  rutt('PUT', '/api/utrustning/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    const u = en('SELECT * FROM utrustning WHERE id=?', param.id);
    if (!u) throw fel(404, 'Utrustningen finns inte');
    const fullRatt = minstRoll(medlem, 'backansvarig');
    uppdatera('utrustning', u.id, {
      // alla får sätta driftstatus, bara ansvariga får ändra stamdata
      status: ettAv(kropp.status, ['drift', 'service', 'ur_drift'], 'Status'),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning),
      namn: fullRatt ? txt(kropp.namn, 80) : undefined,
      typ: fullRatt ? ettAv(kropp.typ, UTRUSTNINGSTYPER, 'Typ') : undefined,
      omrade_id: fullRatt && kropp.omrade_id !== undefined ? heltal(kropp.omrade_id) : undefined,
      placering: fullRatt && kropp.placering !== undefined ? txt(kropp.placering, 120) : undefined,
      munstycken: fullRatt && kropp.munstycken !== undefined ? heltal(kropp.munstycken) : undefined,
      // Tekniska uppgifter: de styr vilka reservdelar och manualer som
      // hör till objektet, och vilken serviceplan som gäller.
      tillverkare: fullRatt && kropp.tillverkare !== undefined ? txt(kropp.tillverkare, 80) : undefined,
      modell: fullRatt && kropp.modell !== undefined ? txt(kropp.modell, 80) : undefined,
      serienummer: fullRatt && kropp.serienummer !== undefined ? txt(kropp.serienummer, 80) : undefined,
      i_bruk_sedan: fullRatt && kropp.i_bruk_sedan !== undefined ? datum(kropp.i_bruk_sedan, 'I bruk sedan') : undefined,
      // Drifttimmar får alla rapportera – det är en avläsning, inte stamdata.
      drifttimmar: kropp.drifttimmar === undefined ? undefined : num(kropp.drifttimmar),
      ansvarig_id: fullRatt && kropp.ansvarig_id !== undefined ? heltal(kropp.ansvarig_id) : undefined,
      leverantor_id: fullRatt && kropp.leverantor_id !== undefined ? heltal(kropp.leverantor_id) : undefined,
      ordning: fullRatt && kropp.ordning !== undefined ? heltal(kropp.ordning, 0) : undefined,
      aktiv: fullRatt ? bool(kropp.aktiv) : undefined,
    });
    svar(res, 200, en('SELECT * FROM utrustning WHERE id=?', u.id));
  }),

  // ---- positioner ----
  /**
   * Positionerna, med vad en kompetens på dem faktiskt ger.
   *
   * `ger` finns för matrikelns skull. Knappen "Fiket" under rubriken
   * "Kompetens – vilka positioner medlemmen kan bemanna" delar ut
   * kassabehörighet, och den som trycker har ingen anledning att gissa
   * det. En handling vars följd är osynlig är inte ett val.
   */
  rutt('GET', '/api/positioner', 'medlem', ({ res }) =>
    svar(res, 200, positionslista().map((p) => ({
      ...p,
      ger: behorigheterAvKompetenser([p.nyckel]).map((b) => ({ nyckel: b, namn: BEHORIGHETSNAMN[b] || b })),
    })))),

  rutt('POST', '/api/positioner', 'backansvarig', ({ res, kropp }) => {
    const id = spara('position', {
      nyckel: kravTxt(kropp.nyckel, 'Nyckel', 40).toLowerCase().replace(/\s+/g, '-'),
      namn: kravTxt(kropp.namn, 'Namn', 80),
      kortnamn: txt(kropp.kortnamn, 12),
      farg: txt(kropp.farg, 20) || '#7aa2d0',
      ordning: heltal(kropp.ordning, 0),
      kravs_roll: ettAv(kropp.kravs_roll, Object.keys(RANG), 'Krävd roll'),
    });
    svar(res, 201, en('SELECT * FROM position WHERE id=?', id));
  }),

  rutt('PUT', '/api/positioner/:id', 'backansvarig', ({ res, param, kropp }) => {
    uppdatera('position', param.id, {
      namn: txt(kropp.namn, 80),
      kortnamn: kropp.kortnamn === undefined ? undefined : txt(kropp.kortnamn, 12),
      farg: txt(kropp.farg, 20),
      ordning: kropp.ordning === undefined ? undefined : heltal(kropp.ordning, 0),
      kravs_roll: kropp.kravs_roll === undefined ? undefined : ettAv(kropp.kravs_roll, Object.keys(RANG), 'Krävd roll'),
      aktiv: bool(kropp.aktiv),
    });
    svar(res, 200, en('SELECT * FROM position WHERE id=?', param.id));
  }),

  // ---- säsonger ----
  rutt('GET', '/api/sasonger', 'medlem', ({ res }) =>
    svar(res, 200, alla('SELECT * FROM sasong ORDER BY start DESC'))
  ),

  rutt('POST', '/api/sasonger', 'anlaggningsansvarig', ({ res, kropp }) => {
    const id = spara('sasong', {
      namn: kravTxt(kropp.namn, 'Namn', 40),
      start: datum(kropp.start, 'Start') || (() => { throw fel(400, 'Start krävs'); })(),
      slut: datum(kropp.slut, 'Slut') || (() => { throw fel(400, 'Slut krävs'); })(),
      kvot_timmar: num(kropp.kvot_timmar) ?? 20,
      kvot_nattpass: num(kropp.kvot_nattpass) ?? 2,
      aktiv: bool(kropp.aktiv) ?? 0,
    });
    if (kropp.aktiv) kor('UPDATE sasong SET aktiv=0 WHERE id<>?', id);
    svar(res, 201, en('SELECT * FROM sasong WHERE id=?', id));
  }),

  rutt('PUT', '/api/sasonger/:id', 'anlaggningsansvarig', ({ res, param, kropp }) => {
    uppdatera('sasong', param.id, {
      namn: txt(kropp.namn, 40),
      start: datum(kropp.start, 'Start'),
      slut: datum(kropp.slut, 'Slut'),
      kvot_timmar: kropp.kvot_timmar === undefined ? undefined : num(kropp.kvot_timmar),
      kvot_nattpass: kropp.kvot_nattpass === undefined ? undefined : num(kropp.kvot_nattpass),
      aktiv: bool(kropp.aktiv),
    });
    if (kropp.aktiv) kor('UPDATE sasong SET aktiv=0 WHERE id<>?', param.id);
    svar(res, 200, en('SELECT * FROM sasong WHERE id=?', param.id));
  }),
];
