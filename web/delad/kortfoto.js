// Kortnumret ur ett foto: krympningen i telefonen, tolkningen på servern.
//
// Varför krympa först: en modern telefonkamera ger tolv megapixel och fem
// megabyte. Det tar en halv minut att skicka över ett liftkö-4G, och
// tesseract blir inte bättre av det – den läser ett tryckt nummer lika bra
// på 1600 punkters bredd. Det som kostar tid här kostar tid med en kö
// bakom sig.
//
// Bilden lämnar aldrig telefonen i sitt original, och servern sparar
// ingenting av den.

/** Största sidan på bilden som skickas. Räcker för tryckta siffror. */
const MAXSIDA = 1600;

/**
 * Filen från kameran, krympt och omkodad till en data-URL.
 *
 * JPEG med flit, också när originalet är PNG: ett foto komprimeras tio
 * gånger bättre som JPEG, och artefakterna syns inte på ett tryckt tal.
 */
export function krympBild(fil, maxsida = MAXSIDA) {
  return new Promise((klar, fel) => {
    const url = URL.createObjectURL(fil);
    const bild = new Image();
    bild.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const skala = Math.min(1, maxsida / Math.max(bild.width, bild.height));
        const duk = document.createElement('canvas');
        duk.width = Math.max(1, Math.round(bild.width * skala));
        duk.height = Math.max(1, Math.round(bild.height * skala));
        duk.getContext('2d').drawImage(bild, 0, 0, duk.width, duk.height);
        klar(duk.toDataURL('image/jpeg', 0.85));
      } catch (e) {
        fel(e);
      }
    };
    bild.onerror = () => {
      URL.revokeObjectURL(url);
      fel(new Error('Bilden gick inte att läsa'));
    };
    bild.src = url;
  });
}

/**
 * Fotot in, kandidater ut.
 *
 * `skicka` är klientens eget POST – de tre klienterna har var sin, och den
 * här filen ska inte känna till någon av dem.
 */
export async function lasKortfoto(fil, skicka) {
  const data = await krympBild(fil);
  return skicka('/api/kortfoto', { data });
}

/** Vad en säkerhetsgrad betyder för den som ska trycka på rätt rad. */
export const SAKERHET = {
  last: 'läst ur streckkoden',
  kand: 'känt kort',
  gissad: 'avläst, kontrollera',
};
