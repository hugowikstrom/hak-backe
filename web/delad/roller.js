// Rollernas ordning, och frågan "räcker min nivå?".
//
// Ligger i delad kod för att de tre klienterna annars skriver av den var
// för sig, och en avskrift glider. Det hade redan hänt: mobilappen bar en
// egen tabell utan `volontar` och `tranare`, och med backansvarig på 2 där
// servern har 3. En tränare som öppnade mobilen jämfördes mot en nivå som
// inte fanns i tabellen, blev noll, och fick mindre än en vanlig medlem.
//
// Nivån som ska jämföras är `roll_niva` och inte `roll`. Skillnaden är
// tillträdesgruppernas rollgolv: en medlem i "Liftansvariga" har rollen
// medlem och nivån backansvarig, och servern släpper igenom henne. Läser
// klienten `roll` döljer den knappar servern hade svarat på.

/** Samma ordning som server/behorighet.mjs. Ändras den, ändras båda. */
export const RANG = {
  medlem: 1,
  volontar: 1,
  tranare: 2,
  backansvarig: 3,
  anlaggningsansvarig: 4,
  admin: 5,
};

export const ROLLNAMN = {
  medlem: 'Medlem',
  volontar: 'Volontär',
  tranare: 'Tränare',
  backansvarig: 'Backansvarig',
  anlaggningsansvarig: 'Anläggningsansvarig',
  admin: 'Administratör',
};

/**
 * Når medlemmen upp till rollen?
 *
 * Faller tillbaka på den egna rollen när `roll_niva` saknas – en session
 * från före fältet infördes ska inte tappa sina knappar.
 */
export const minstRoll = (medlem, roll) =>
  (medlem?.roll_niva ?? RANG[medlem?.roll] ?? 0) >= (RANG[roll] ?? 99);

/** Har medlemmen behörigheten? Servern har redan räknat ihop listan. */
export const far = (medlem, behorighet) => (medlem?.behorigheter || []).includes(behorighet);
