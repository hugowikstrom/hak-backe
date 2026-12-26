// Kända enheter: vilken telefon, surfplatta eller dator som får se
// kontolistan på inloggningssidan.
//
// VARFÖR DEN FINNS. Inloggningssidan visar klubbens konton, så att den
// som står i stugan med vantar på väljer sitt namn i stället för att
// stava sig igenom ett användarnamn i mörker. Men en kontolista är en
// matrikel: namn och roll på varje medlem. Den får inte ligga öppet på
// internet.
//
// Därför två steg. Enheten blir *känd* en gång, genom att någon skriver
// klubbkoden. Sedan, och bara sedan, visas listan och man väljer sitt
// konto. En främmande enhet ser ingen lista alls och måste logga in på
// det gamla sättet: användarnamn och lösenord.
//
// Kakan är enhetens, inte medlemmens. Den överlever utloggningen med
// flit – stugans surfplatta byter användare femton gånger om dagen, och
// koden ska inte skrivas femton gånger.
import { randomBytes } from 'node:crypto';
import { en, kor, spara } from './db.mjs';
import { lasKaka } from './auth.mjs';
import { nu } from './tid.mjs';

const KAKA = 'hak_enhet';
const DYGN = 86400e3;

/**
 * Klubbkoden. Den som gör en främmande enhet känd.
 *
 * Den är en *klubbkod* och inte ett lösenord: den delas av alla och
 * öppnar ingen enskild persons konto. Det den öppnar är kontolistan, och
 * därefter går vem som helst in som vem som helst på just den enheten.
 *
 * DEN STÅR INTE I KODEN, och får aldrig göra det. Repot är publikt, och
 * en kod i en fil som vem som helst kan läsa är ingen kod – den som
 * läser repot skulle få både matrikeln och en väg in som administratör.
 * Samma hål fanns en gång i provinloggningen; se server/provinlogg.mjs.
 *
 * Utan HAK_ENHETSKOD är hela vägen avstängd: ingen kontolista, inget
 * val, och inloggning med användarnamn och lösenord som förut.
 */
export const ENHETSKOD = process.env.HAK_ENHETSKOD || null;

/** Är kontovalet påslaget alls? Klienten frågar innan den erbjuder det. */
export const enhetskodPa = () => !!ENHETSKOD;

/** Hur länge en enhet minns att den är känd. En säsong, som sessionen. */
const ENHETSDYGN = Number(process.env.HAK_ENHETSDYGN || 180);

/** Enheten som kakan pekar på, eller null. Bumpar `senast`. */
export function kandEnhet(kakrad) {
  const id = lasKaka(kakrad, KAKA);
  if (!id) return null;
  const e = en(`SELECT * FROM enhet WHERE id=? AND giltig_t > datetime('now')`, id);
  if (!e) return null;
  // En gång per dygn räcker. Annars blir varje bildhämtning en skrivning.
  if (!e.senast || Date.now() - new Date(e.senast).getTime() > DYGN)
    kor('UPDATE enhet SET senast=? WHERE id=?', nu(), id);
  return e;
}

export const arKand = (kakrad) => !!kandEnhet(kakrad);

/**
 * Gör enheten känd, om koden stämmer. Returnerar kakan att sätta.
 *
 * Jämförelsen är avsiktligt enkel: koden är inte hemlig på det sätt ett
 * lösenord är, den är tryckt på en lapp i stugan. Spärren mot den som
 * gissar sitter i rutten, inte här.
 */
export function godkannEnhet(kod, { namn = null, agent = null } = {}) {
  if (!ENHETSKOD || String(kod || '') !== ENHETSKOD) return null;
  const id = randomBytes(24).toString('base64url');
  spara('enhet', {
    id,
    namn,
    agent: String(agent || '').slice(0, 200) || null,
    senast: nu(),
    giltig_t: new Date(Date.now() + ENHETSDYGN * DYGN).toISOString(),
  });
  return id;
}

/** Enheten glömmer att den är känd. Lappen får skrivas igen. */
export function glomEnhet(kakrad) {
  const id = lasKaka(kakrad, KAKA);
  if (id) kor('DELETE FROM enhet WHERE id=?', id);
}

export const sattEnhetskaka = (id) =>
  `${KAKA}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ENHETSDYGN * 86400}`;
export const rensaEnhetskaka = () => `${KAKA}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

export const stadaEnheter = () => kor(`DELETE FROM enhet WHERE giltig_t <= datetime('now')`);
