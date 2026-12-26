// Inloggning: användarnamn + lösenord, scrypt, sessionskaka. Inga externa beroenden.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { alla, en, kor, spara } from './db.mjs';
import {
  ARBETSYTOR, arbetsytorFor, behorigheterFor, grupperFor,
  minstRoll as minstRollGrupp, RANG as RANGER, rollNiva, ROLLNAMN, uppdragFor,
} from './behorighet.mjs';

const KAKA = 'hak_sess';
const DYGN = 86400e3;

export function hasha(losenord) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(losenord, salt, 64).toString('hex')}`;
}

export function stammer(losenord, hash) {
  if (!hash?.startsWith('scrypt$')) return false;
  const [, salt, nyckel] = hash.split('$');
  const a = Buffer.from(nyckel, 'hex');
  const b = scryptSync(losenord, salt, a.length);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const RANG = RANGER;
export const minstRoll = minstRollGrupp;

/**
 * Hur länge en inloggning håller.
 *
 * En hel säsong, inte en månad. Appen i backen används i skov: några
 * pass i november, inget i januari, sedan varje helg i mars. Den som
 * måste logga in på nytt mitt i ett pass gör det med vantar på i mörker
 * — och gör det hellre inte alls. Sessionen förlängs dessutom varje
 * gång den används, så den som är igång aldrig blir utslängd.
 */
const SESSIONSDYGN = Number(process.env.HAK_SESSIONSDYGN || 180);

// Sessionens giltig_t står med flit i UTC: den skrivs som ISO-sträng och
// jämförs mot datetime('now'), som också är UTC. Paret är internt
// konsekvent och syns aldrig för någon – att göra om det till lokal tid
// skulle bara flytta gränsen en timme fel åt något håll.
export function loggaIn(anvandarnamn, losenord) {
  const m = kontot(anvandarnamn);
  if (!m || !stammer(String(losenord || ''), m.losenordshash)) return null;
  return skapaSession(m);
}

/** Kontot som namnet eller e-posten pekar på, om det är aktivt. */
export const kontot = (anvandarnamn) => {
  const namn = String(anvandarnamn || '').trim().toLowerCase();
  if (!namn) return null;
  const m = en('SELECT * FROM medlem WHERE lower(anvandarnamn)=? OR lower(epost)=?', namn, namn);
  return m && m.aktiv ? m : null;
};

/**
 * Sessionen, utan att fråga efter lösenordet.
 *
 * Finns för inloggningen från en känd enhet, där valet i kontolistan *är*
 * inloggningen. Den som anropar den här har alltså redan avgjort att
 * enheten får göra det – funktionen kontrollerar ingenting själv, och
 * ligger därför inte bakom någon rutt av egen kraft.
 */
export function skapaSession(m) {
  const id = randomBytes(24).toString('base64url');
  const giltig = new Date(Date.now() + SESSIONSDYGN * DYGN).toISOString();
  spara('session', { id, medlem_id: m.id, giltig_t: giltig });
  return { id, medlem: m, giltig };
}

export function medlemAvKaka(kakrad) {
  const sid = lasKaka(kakrad, KAKA);
  if (!sid) return null;
  const s = en(`SELECT * FROM session WHERE id=? AND giltig_t > datetime('now')`, sid);
  if (!s) return null;
  const m = en('SELECT * FROM medlem WHERE id=? AND aktiv=1', s.medlem_id);
  if (!m) return null;
  // Glidande giltighet: varje användning skjuter fram slutdatumet. Skrivs
  // bara när det faktiskt flyttar sig mer än ett dygn – annars hade varje
  // bild och varje API-anrop blivit en skrivning till databasen.
  const nyttSlut = new Date(Date.now() + SESSIONSDYGN * DYGN);
  if (nyttSlut - new Date(s.giltig_t) > DYGN)
    kor('UPDATE session SET giltig_t=? WHERE id=?', nyttSlut.toISOString(), sid);
  return m;
}

/** Sessionen som kakan pekar på, utan att slå upp medlemmen. */
export const sessionAvKaka = (kakrad) => {
  const sid = lasKaka(kakrad, KAKA);
  return sid ? en(`SELECT * FROM session WHERE id=? AND giltig_t > datetime('now')`, sid) : null;
};

export const loggaUt = (kakrad) => {
  const sid = lasKaka(kakrad, KAKA);
  if (sid) kor('DELETE FROM session WHERE id=?', sid);
};

export function lasKaka(rad, namn) {
  for (const del of String(rad || '').split(';')) {
    const i = del.indexOf('=');
    if (i > 0 && del.slice(0, i).trim() === namn) return decodeURIComponent(del.slice(i + 1).trim());
  }
  return null;
}

export const sattKaka = (id) =>
  `${KAKA}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSIONSDYGN * 86400}`;
export const rensaKaka = () => `${KAKA}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

export const stadaSessioner = () => kor(`DELETE FROM session WHERE giltig_t <= datetime('now')`);

export const publikMedlem = (m) => {
  if (!m) return null;
  const uppdrag = uppdragFor(m.id);
  const grupper = grupperFor(m.id);
  return {
    id: m.id,
    anvandarnamn: m.anvandarnamn,
    namn: m.namn,
    epost: m.epost,
    telefon: m.telefon,
    roll: m.roll,
    aktiv: !!m.aktiv,
    kvot_timmar: m.kvot_timmar,
    kompetens: JSON.parse(m.kompetens || '[]'),
    anteckning: m.anteckning,
    startsida: m.startsida || null,
    fokus: m.fokus || null,
    uppdrag,
    // Grupperna med namn, så att medlemmen själv kan se varför hen kommer åt
    // något. "Du ser kassan för att du är med i Kioskvärdarna."
    grupper: grupper.map((g) => ({ nyckel: g.nyckel, namn: g.namn, roll_golv: g.roll_golv })),
    // Nivån grupperna lyft medlemmen till. Klienten jämför mot den, inte mot
    // `roll`, annars döljer den sidor som servern släpper igenom.
    roll_niva: rollNiva({ ...m, grupper }),
    behorigheter: behorigheterFor({ ...m, uppdrag, grupper }),
    arbetsytor: arbetsytorFor({ ...m, uppdrag, grupper }).map((n) => ({ nyckel: n, ...ARBETSYTOR[n] })),
  };
};

/**
 * Kontolistan som inloggningssidan visar för en känd enhet.
 *
 * Bara det som behövs för att känna igen sitt eget namn: namn, roll och
 * användarnamnet man annars hade skrivit. Ingen e-post, inget nummer,
 * ingen födelsedag – listan ska gå att visa på en skärm i en stuga där
 * folk står och tittar över axeln på varandra.
 *
 * Ordningen är rang först och namn sedan. Den som ska göra något i
 * systemet står högst upp; den som bara ska se sina egna pass letar i
 * bokstavsordning längre ned, och hittar sig själv där hen förväntar sig.
 */
export const inloggningskonton = () =>
  alla(`SELECT anvandarnamn, namn, roll, kategori FROM medlem
        WHERE aktiv=1 AND anvandarnamn IS NOT NULL AND anvandarnamn != ''
        ORDER BY namn`)
    .map((m) => ({
      anvandarnamn: m.anvandarnamn,
      namn: m.namn,
      roll: m.roll,
      rollnamn: ROLLNAMN[m.roll] || m.roll,
      // Funktionskonton är inloggningar och inte människor. Klienten
      // sätter dem i en egen grupp: "Kiosken" är inte en medlem som
      // letar efter sitt namn.
      funktion: m.kategori === 'funktion' || m.kategori === 'system',
    }))
    .sort((a, b) =>
      (b.funktion ? 1 : 0) - (a.funktion ? 1 : 0)
      || (RANGER[b.roll] || 0) - (RANGER[a.roll] || 0)
      || a.namn.localeCompare(b.namn, 'sv'));

export const allaMedlemmar = () =>
  alla('SELECT * FROM medlem ORDER BY aktiv DESC, namn').map(publikMedlem);
