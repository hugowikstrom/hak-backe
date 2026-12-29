// Databasen. En fil per förening, ingen ORM, synkrona frågor (node:sqlite).
//
// Plattformen kan bära flera föreningar. Varje förening har sin egen fil:
// ingen fråga kan läcka mellan dem, och en förening går att lämna ut, flytta
// eller radera som en enda fil. Vilken databas ett anrop gäller avgörs av
// begäran och bärs i en AsyncLocalStorage, så att modulerna kan fortsätta
// anropa alla()/en()/kor() utan att veta något om föreningar.
import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { idag, nu } from './tid.mjs';

const harDenna = dirname(fileURLToPath(import.meta.url));
export const ROT = join(harDenna, '..');

const skal = new AsyncLocalStorage();
const oppnade = new Map();

/**
 * Spärren mot att råka öppna driften.
 *
 * Att öppna en databas kör schemat och migreringarna mot den. Det är
 * ofarligt i sig – allt är CREATE IF NOT EXISTS och ADD COLUMN – men det
 * sker tyst, och nästa rad i samma skript är sällan lika ofarlig. Ett
 * `node -e` som importerar serverkoden utan att sätta HAK_DB hamnar i
 * driftdatabasen, och det har hänt två gånger i det här projektet.
 *
 * Tjänsten släpps igenom på att den ÄR server/index.mjs. Allt annat måste
 * säga att det menar det, med HAK_TILLAT_DRIFT=1. Ett skript som ska röra
 * driften gör det fortfarande – men på en rad man ser i efterhand.
 */
const DRIFTFIL = resolve(join(ROT, 'data', 'hak.db'));
const arServern = () => {
  const start = process.argv[1] ? resolve(process.argv[1]) : '';
  return start === resolve(join(ROT, 'server', 'index.mjs'));
};

export function provaDriftsparr(sokvag) {
  if (sokvag === ':memory:') return;
  if (process.env.HAK_TILLAT_DRIFT === '1') return;
  if (resolve(sokvag) !== DRIFTFIL) return;
  if (arServern()) return;
  throw new Error(
    `Vägrar öppna driftdatabasen ${DRIFTFIL} från ${process.argv[1] || 'okänt skript'}.\n` +
      'Peka om med HAK_DB=/annan/plats.db, eller säg att du menar det med ' +
      'HAK_TILLAT_DRIFT=1 om skriptet verkligen ska röra driften.'
  );
}

/** Öppnar en databas och kör schema och migreringar. Samma fil återanvänds. */
export function oppna(sokvag) {
  provaDriftsparr(sokvag);
  // :memory: cachas inte – två föreningar i minnet ska inte dela databas.
  if (sokvag !== ':memory:' && oppnade.has(sokvag)) return oppnade.get(sokvag);
  if (sokvag !== ':memory:') mkdirSync(dirname(sokvag), { recursive: true });
  const handtag = new DatabaseSync(sokvag);
  handtag.exec(readFileSync(join(harDenna, 'schema.sql'), 'utf8'));
  migrera(handtag);
  if (sokvag !== ':memory:') oppnade.set(sokvag, handtag);
  return handtag;
}

export function stang(sokvag) {
  const handtag = oppnade.get(sokvag);
  if (!handtag) return;
  handtag.close();
  oppnade.delete(sokvag);
}

export const oppnaDatabaser = () => [...oppnade.keys()];

/**
 * Standarddatabasen: den enda föreningen, eller den som skript kör mot.
 *
 * Sökvägen läses vid första användningen, inte när modulen laddas. Ett test
 * som sätter HAK_DB efter sina importer ska inte kunna råka öppna driften –
 * importkedjan drar in db.mjs via moduler man inte tänker på, och felet
 * syns först som rader i fel databas.
 */
export const standardSokvag = () => process.env.HAK_DB || join(ROT, 'data', 'hak.db');
let standard = null;
const standarddb = () => (standard ??= oppna(standardSokvag()));

/**
 * Kör fn i en förenings skal: dess databas och dess konfiguration. All kod
 * inuti ser bara den föreningen, utan att själv behöva veta om saken.
 */
export const medSkal = (innehall, fn) => skal.run(innehall, fn);
export const medDatabas = (handtag, fn) => skal.run({ db: handtag }, fn);

/** Den databas anropet gäller just nu. */
export const aktuell = () => skal.getStore()?.db ?? standarddb();

/** Föreningen anropet gäller, om något skal är satt. */
export const aktuellForening = () => skal.getStore()?.forening ?? null;

/**
 * `db` pekar alltid på den aktuella databasen. Proxyn finns för att äldre
 * kod gör db.prepare(...) rakt av; nya anrop bör gå via alla/en/kor.
 */
export const db = new Proxy(
  {},
  {
    get(_, egenskap) {
      const h = aktuell();
      const v = h[egenskap];
      return typeof v === 'function' ? v.bind(h) : v;
    },
  }
);

function migrera(db) {
  // Kolumnen hette vatkula innan branschordet wetbulb slog igenom i appen.
  if (db.prepare('PRAGMA table_info(matning)').all().some((k) => k.name === 'vatkula'))
    db.exec('ALTER TABLE matning RENAME COLUMN vatkula TO wetbulb');

  // Kolumner som tillkommit efter första versionen. CREATE TABLE IF NOT EXISTS
  // rör inte befintliga tabeller, så de måste läggas till här.
  for (const [tabell, kolumn, typ] of [
    ['checklistsvar', 'bild', 'TEXT'],
    // Tvingat lösenordsbyte. Se medlem i schema.sql.
    ['medlem', 'byt_losen', 'INTEGER NOT NULL DEFAULT 0'],
    // Idéns väg efter att arbetet beställts: vem som byggde, vad som
    // gjordes, och vad inlämnaren tyckte. Se ide i schema.sql.
    ['ide', 'utforare', 'TEXT'],
    ['ide', 'rapport', 'TEXT'],
    ['ide', 'rapport_tid', 'TEXT'],
    ['ide', 'rapport_av', 'TEXT'],
    ['ide', 'svar', 'TEXT'],
    ['ide', 'svar_tid', 'TEXT'],
    ['ide', 'svar_av', 'TEXT'],
    ['ide', 'rundor', 'INTEGER NOT NULL DEFAULT 0'],
    // Var i appen idén lämnades. "Det funkar inte" är obrukbart;
    // "det funkar inte på Bemanning" går att göra något åt.
    ['ide', 'sida', 'TEXT'],
    // Återkallelsen är skild från slutdatumet: ett planerat slut gäller
    // dagen ut, en återkallelse gäller på en gång. Se behorighetsgrupp.
    ['grupptillhorighet', 'aterkallad', 'TEXT'],
    ['checklistkorning', 'kalla', "TEXT NOT NULL DEFAULT 'webb'"],
    ['checklistmall', 'position_nyckel', 'TEXT'],
    ['kundorder', 'kod', 'TEXT'],
    ['kundorder', 'uppgiven_tid', 'TEXT'],
    // Liftkortsartiklarnas giltighet. Se artikel i schema.sql.
    ['artikel', 'giltighet_slag', 'TEXT'],
    ['artikel', 'giltighet_dagar', 'INTEGER'],
    ['artikel', 'klipp', 'INTEGER'],
    // Blippar som gjordes utan täckning. Se blipp i schema.sql.
    ['blipp', 'kalla', "TEXT NOT NULL DEFAULT 'direkt'"],
    ['blipp', 'lokalt_resultat', 'TEXT'],
    ['blipp', 'lokal_id', 'TEXT'],
    // Gästköpta liftkort har uppgiven betalning. Se liftkort i schema.sql.
    ['liftkort', 'betalning', "TEXT NOT NULL DEFAULT 'bekraftad'"],
    // Matrikeln: personuppgifter ligger kvar i medlemstabellen men läses bara
    // av den som har behörigheten medlemsregister.
    ['medlem', 'medlemsnummer', 'TEXT'],
    ['medlem', 'fornamn', 'TEXT'],
    ['medlem', 'efternamn', 'TEXT'],
    ['medlem', 'fodelsedatum', 'TEXT'],
    ['medlem', 'adress', 'TEXT'],
    ['medlem', 'postnummer', 'TEXT'],
    ['medlem', 'ort', 'TEXT'],
    ['medlem', 'kategori', "TEXT NOT NULL DEFAULT 'aktiv'"],
    ['medlem', 'intradesdatum', 'TEXT'],
    ['medlem', 'utradesdatum', 'TEXT'],
    ['medlem', 'malsman_namn', 'TEXT'],
    ['medlem', 'malsman_telefon', 'TEXT'],
    ['medlem', 'malsman_epost', 'TEXT'],
    ['medlem', 'nodkontakt_namn', 'TEXT'],
    ['medlem', 'nodkontakt_telefon', 'TEXT'],
    ['medlem', 'licens', 'TEXT'],
    ['medlem', 'licens_till', 'TEXT'],
    ['medlem', 'samtycke_bild', 'INTEGER'],
    ['medlem', 'samtycke_tid', 'TEXT'],
    ['medlem', 'belastningsregister_visat', 'TEXT'],
    // Medlemsavgiften: förfallodag och påminnelser. Tabellen fanns sedan
    // länge men fylldes aldrig – se server/api/avgifter.mjs.
    ['medlemsavgift', 'forfallodag', 'TEXT'],
    ['medlemsavgift', 'paminnelser', 'INTEGER NOT NULL DEFAULT 0'],
    ['medlemsavgift', 'paminnelse_tid', 'TEXT'],
    // Anläggningsregistret: tekniska uppgifter och ansvar per objekt.
    ['utrustning', 'tillverkare', 'TEXT'],
    ['utrustning', 'modell', 'TEXT'],
    ['utrustning', 'serienummer', 'TEXT'],
    ['utrustning', 'drifttimmar', 'REAL'],
    ['utrustning', 'ansvarig_id', 'INTEGER'],
    ['utrustning', 'leverantor_id', 'INTEGER'],
    ['utrustning', 'i_bruk_sedan', 'TEXT'],
    // En säkerhetskritisk punkt får inte kvitteras bort som "ej tillämplig".
    ['checklistpunkt', 'sakerhetskritisk', 'INTEGER NOT NULL DEFAULT 0'],
    ['checklistmall', 'rondtyp', 'TEXT'],
    ['checklistmall', 'kraver_kvittens', 'INTEGER NOT NULL DEFAULT 0'],
    // Fel sätts på komponenten, och kostnaden följer ärendet.
    ['arende', 'komponent_id', 'INTEGER'],
    ['arende', 'kostnad_ore', 'INTEGER'],
    ['arende', 'driftpaverkan', 'TEXT'],
    // "Ej tillämplig" måste gå att ange, men aldrig utan motivering – och
    // aldrig på en säkerhetskritisk punkt.
    ['checklistsvar', 'ej_tillampligt', 'INTEGER NOT NULL DEFAULT 0'],
    ['checklistsvar', 'motivering', 'TEXT'],
    // En ofullständig rond får inte se ut som en godkänd. Bristerna sparas
    // med ronden så att de syns i efterhand.
    ['checklistkorning', 'brister', 'TEXT'],
    ['checklistkorning', 'brist_motivering', 'TEXT'],
    // Utlägg, evenemang och samåkning kom till efter att databasen togs i
    // bruk. Tabellerna skapas av schemat; de här kolumnerna gör att en
    // databas som hunnit få tabellerna i ett tidigare skick följer med.
    ['utlagg', 'moms_ore', 'INTEGER'],
    ['utlagg', 'avslagsskal', 'TEXT'],
    ['utlagg', 'utbetalning', "TEXT NOT NULL DEFAULT 'bank'"],
    ['evenemang', 'sista_anmalan', 'TEXT'],
    ['evenemang', 'platser', 'INTEGER'],
    ['evenemangsanmalan', 'behov', 'TEXT'],
    ['samakning', 'status', "TEXT NOT NULL DEFAULT 'oppen'"],
    // Idéer kan höra till en del av projektet. Idélådan fanns före
    // projektsidan, så kopplingen kommer som en migrering.
    ['ide', 'projektdel_id', 'INTEGER'],
    // Var en inloggning landar. Tomt betyder startsidan, som förut.
    // Provinloggningen för projektet ska landa på projektsidan – den
    // delas ut för att visa vad klubben bygger, inte för att göra ronder.
    ['medlem', 'startsida', 'TEXT'],
    // Drifttimmarna uppdateras av påfyllningarnas mätarställning.
    ['utrustning', 'matarstallning_tid', 'TEXT'],
    // Beslutet att ta en lift i drift fattas av en människa, och skrivs ner
    // som ett eget steg efter ronden.
    ['checklistkorning', 'kvittens_beslut', 'TEXT'],
    ['checklistkorning', 'kvittens_av_id', 'INTEGER'],
    ['checklistkorning', 'kvittens_tid', 'TEXT'],
    ['checklistkorning', 'kvittens_anteckning', 'TEXT'],
    // Snöfönstret som passet kom ur, så att planeringen går att följa bakåt.
    ['pass', 'snofonster_id', 'INTEGER'],
    // Förhandsanmälan: när gästen fyllt i sina uppgifter före besöket.
    ['hyresavtal', 'anmald', 'TEXT'],
    // När kunden själv sagt att utrustningen är inlämnad. Ett påstående, inte
    // en återlämning: det är personalen som tar emot.
    ['hyresavtal', 'retur_anmald', 'TEXT'],
    ['hyresavtal', 'besok_datum', 'TEXT'],
    // Positionen i backen, vid sidan av maskinen. Ett fel under snöläggning
    // sitter oftast på platsen – vattenuttaget, slangen, elen – och inte på
    // kanonen som råkar stå där.
    ['arende', 'snoplats_id', 'INTEGER'],
    // Avvikelser bär ofta ett foto. Filnamnet, aldrig bilden – den ligger under data/bilder.
    ['arende', 'bild', 'TEXT'],
    // Vilken checklistpunkt avvikelsen kom ur. Körningen räckte förr,
    // men ronden visar nu hur många avvikelser just den här punkten
    // dragit på sig genom åren – och det går inte att svara på med
    // bara körningen.
    ['arende', 'punkt_id', 'INTEGER'],
    ['matning', 'snoplats_id', 'INTEGER'],
    // Snöläggningsronden. "Inga avvikelser" låter driftvärdena stå kvar, och
    // då måste raden säga att de står kvar – vilka fält som kopierats och
    // från vilken mätning. En kopierad siffra är inte en mätning, och
    // journalen får aldrig se ut som om någon gått ut och mätt om.
    // Snödjupet. Mäts på marken, står utanför kopieringen. Se MARKFALT.
    ['matning', 'snodjup', 'REAL'],
    ['matning', 'kopierat', 'TEXT'],
    ['matning', 'fran_matning_id', 'INTEGER'],
    ['matning', 'kalla', "TEXT NOT NULL DEFAULT 'webb'"],
    // Ett konto som bara ska göra en sak. Mobilappen visar då bara den
    // saken: ingen flikrad, inga utlägg, ingen rapportvy att gå vilse i.
    ['medlem', 'fokus', 'TEXT'],
    ['checklistkorning', 'snoplats_id', 'INTEGER'],
    // Mätarställningen när kontrollen gjordes. En kontroll som ska göras
    // var 500:e drifttimme måste veta vilka timmar den senast gjordes
    // vid – maskinens timmar i dag säger ingenting om det.
    ['checklistkorning', 'timmar', 'REAL'],
    ['driftpost', 'snoplats_id', 'INTEGER'],
    ['checklistmall', 'platsslag', 'TEXT'],
    // Schemat. `intervall` säger *när i rytmen* en kontroll hör hemma –
    // vid start, varje pass, dagligen. Det räcker för en backe som körs
    // på dygn, men inte för en lift där tillverkaren skriver "var 500:e
    // drifttimme" eller "senast 30 juli". Därför ett schema vid sidan:
    //   dagar       – N dagar efter senast utförd
    //   drifttimmar – N timmar efter mätarställningen vid senaste
    //   handelse    – som förr, `intervall` bestämmer
    // `fonster_dagar` är hur länge efter förfallodagen den fortfarande
    // får göras innan den räknas som missad. Det är skillnaden mellan
    // "utför om" och "utför inom".
    ['checklistmall', 'intervalltyp', "TEXT NOT NULL DEFAULT 'handelse'"],
    ['checklistmall', 'intervall_dagar', 'INTEGER'],
    ['checklistmall', 'intervall_timmar', 'REAL'],
    ['checklistmall', 'fonster_dagar', 'INTEGER'],
    // Nollpunkten för ett timschema. En kontroll som aldrig gjorts har
    // ingen körning att räkna från, och maskinens timmar i dag duger
    // inte – de rör sig, och då blir kontrollen aldrig förfallen.
    // Står den tom är kontrollen helt enkelt inte igång ännu.
    ['checklistmall', 'start_timmar', 'REAL'],
    // Punkter som inte är ja/nej. Klubbens dagliga uppstartskontroll
    // börjar med "Väder" ur en lista och slutar med drifttimmar och
    // signering – inget av det är en bock.
    ['checklistpunkt', 'alternativ', 'TEXT'],
    // Punktens värde är maskinens mätarställning. Då är det ronden som
    // för drifttimmarna framåt, inte tankningen.
    ['checklistpunkt', 'matarstallning', 'INTEGER NOT NULL DEFAULT 0'],
    // Vad tolkningen kom fram till om dokumentet. Sparas rått, så att det
    // går att se vad modellen sa även efter att någon rättat uppgifterna.
    ['dokument', 'tolkning', 'TEXT'],
    ['dokument', 'sammanfattning', 'TEXT'],
    ['dokument', 'ai_modell', 'TEXT'],
    ['dokument', 'tolkad_tid', 'TEXT'],
    // Ur protokoll och intyg: när arbetet gjordes och hur länge det gäller.
    ['dokument', 'avser_datum', 'TEXT'],
    ['dokument', 'giltigt_till', 'TEXT'],
    // Innehållskartan: vilka sidor som är vad. Gör ett tjockt dokument
    // användbart – man slår upp rätt sida i stället för att bläddra.
    ['dokument', 'innehall', 'TEXT'],
  ]) {
    const finns = db.prepare(`PRAGMA table_info(${tabell})`).all().some((k) => k.name === kolumn);
    if (!finns) db.exec(`ALTER TABLE ${tabell} ADD COLUMN ${kolumn} ${typ}`);
  }

  // Index som vilar på kolumner ovan. Måste stå EFTER loopen: schema.sql
  // körs före migreringarna, och ett index där hade kraschat varje databas
  // som skapades innan kolumnen fanns.
  //
  // Unikt på telefonens eget blipp-id, så att en omsändning från
  // offlinekön inte blir en andra person i kontrollen.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_blipp_lokal ON blipp(lokal_id) WHERE lokal_id IS NOT NULL');
}

export const alla = (sql, ...p) => db.prepare(sql).all(...p);
export const en = (sql, ...p) => db.prepare(sql).get(...p) ?? null;
export const kor = (sql, ...p) => db.prepare(sql).run(...p);
export const nyttId = (sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);
export const ivarde = (v) => (v === true ? 1 : v === false ? 0 : v);

/**
 * Kolumnerna som databasen själv stämplar med tid, per tabell och databas.
 *
 * SQLite har ingen tidszon: `datetime('now')` är alltid UTC. Standardvärdet
 * står skrivet i tabellens CREATE TABLE och går inte att ändra utan att
 * bygga om tabellen – sextio tabeller i en databas som är i drift är fel
 * pris för en timme. I stället fylls kolumnerna i här, i lokal tid, så att
 * standardvärdet aldrig behöver falla ut. Nya och gamla databaser får
 * samma sak, utan migrering.
 */
const stamplade = new WeakMap();
function tidskolumner(tabell) {
  const handtag = aktuell();
  let per = stamplade.get(handtag);
  if (!per) stamplade.set(handtag, (per = new Map()));
  let kolumner = per.get(tabell);
  if (!kolumner) {
    kolumner = db
      .prepare(`PRAGMA table_info(${tabell})`)
      .all()
      .filter((k) => /^\(?(datetime|date)\('now'\)\)?$/i.test(String(k.dflt_value || '')))
      .map((k) => [k.name, /^\(?date\(/i.test(String(k.dflt_value)) ? 'datum' : 'tid']);
    per.set(tabell, kolumner);
  }
  return kolumner;
}

/** Enkel insert från objekt. Hoppar över undefined. */
export function spara(tabell, data) {
  const falt = {};
  for (const k of Object.keys(data)) if (data[k] !== undefined) falt[k] = data[k];
  // Tidsstämplarna sätts bara när anroparen inte sagt något själv: ett
  // uttryckligt datum i data vinner alltid, också när det är historik.
  for (const [namn, slag] of tidskolumner(tabell))
    if (!(namn in falt)) falt[namn] = slag === 'datum' ? idag() : nu();

  const nycklar = Object.keys(falt);
  const sql = `INSERT INTO ${tabell} (${nycklar.join(',')}) VALUES (${nycklar.map(() => '?').join(',')})`;
  return nyttId(sql, ...nycklar.map((k) => ivarde(falt[k])));
}

/** Enkel update från objekt. Hoppar över undefined. Returnerar antal ändrade rader. */
export function uppdatera(tabell, id, data) {
  const nycklar = Object.keys(data).filter((k) => data[k] !== undefined);
  if (!nycklar.length) return 0;
  const sql = `UPDATE ${tabell} SET ${nycklar.map((k) => `${k}=?`).join(',')} WHERE id=?`;
  return Number(kor(sql, ...nycklar.map((k) => ivarde(data[k])), id).changes);
}

// Transaktioner kan ligga i varandra: en försäljning som bokförs öppnar en
// inre transaktion. Bara den yttersta gör BEGIN och COMMIT.
let djup = 0;
export function transaktion(fn) {
  if (djup > 0) return fn();
  db.exec('BEGIN');
  djup = 1;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    djup = 0;
  }
}
