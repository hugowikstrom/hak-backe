// Snöläggningsronder som väntar på täckning.
//
// Talet måste till servern för att skrivas av – avskriften körs på husets
// egen maskin, inte i telefonen. Finns ingen täckning får ronden ligga kvar
// här tills den kommer tillbaka. Det som aldrig får hända är att någon står
// i backen klockan tre på natten, säger ronden, och tappar den.
import { anrop, NatverksFel } from './api.js';

const NYCKEL = 'hak-snoronder';
const lyssnare = new Set();

export const laddaVantande = () => {
  try {
    return JSON.parse(localStorage.getItem(NYCKEL) || '[]');
  } catch {
    return [];
  }
};

const skriv = (lista) => {
  localStorage.setItem(NYCKEL, JSON.stringify(lista));
  for (const l of lyssnare) l(lista);
};

export const prenumerera = (fn) => {
  lyssnare.add(fn);
  return () => lyssnare.delete(fn);
};

/** Lägger ronden på kö. Ljudet är originalhandlingen och sparas som det är. */
export function koa({ ljud, text }) {
  const post = {
    lokalId: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    ljud: ljud || null,
    text: text || null,
    tid: new Date().toISOString(),
    fel: null,
  };
  skriv([post, ...laddaVantande()]);
  return post;
}

export const taBort = (lokalId) => skriv(laddaVantande().filter((p) => p.lokalId !== lokalId));

/**
 * Skickar en köad rond. Lyckas den är den inte längre köad – den är ett
 * utkast på servern som väntar på att läsas igenom.
 */
export async function skicka(post) {
  const svar = await anrop('POST', '/api/snorond/tal', {
    ljud: post.ljud, text: post.text, kalla: 'mobil',
  });
  taBort(post.lokalId);
  return svar;
}

let gar = false;

/** Tömmer kön så långt det går. Tyst när täckningen saknas. */
export async function tom() {
  if (gar) return laddaVantande();
  gar = true;
  try {
    for (const post of laddaVantande()) {
      try {
        await skicka(post);
      } catch (e) {
        if (e instanceof NatverksFel) break;
        // Nekat av servern är inget täckningsfel. Ronden ligger kvar med
        // sitt skäl, så att den går att läsa och kasta för hand.
        skriv(laddaVantande().map((p) => (p.lokalId === post.lokalId ? { ...p, fel: e.message } : p)));
      }
    }
  } finally {
    gar = false;
  }
  return laddaVantande();
}

/** Försöker vid uppstart och när nätet kommer tillbaka. */
export function startaKo() {
  const kor = () => tom().catch(() => {});
  kor();
  window.addEventListener('online', kor);
  return () => window.removeEventListener('online', kor);
}
