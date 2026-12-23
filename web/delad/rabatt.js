// Medlemsrabatten, räknad på ett enda ställe.
//
// Ligger i delad kod av samma skäl som liftreglerna: kassan visar ett
// belopp innan köpet, servern drar ett belopp ur plånboken, och de måste
// vara samma tal. Räknade de var för sig blev de det inte.
//
// Kassan avrundade rabatten på hela den rabatterbara summan, servern
// avrundade rad för rad. Två artiklar à 10,05 kr med 10 procent gav 2,01
// kr i kassan och 2,02 kr på servern, och plånboken debiterades ett öre
// mindre än kundens besked. Skillnaden växer med antalet rader.
//
// Kassan hade dessutom en egen, fast lista över vilka kategorier som
// rabatteras, medan servern läser föreningens inställning. Ändrade
// klubben sin lista slutade siffrorna stämma på riktigt - inte på ett
// öre, utan på hela varor.
//
// Här avrundas EN gång, på summan. Det är också så en människa räknar:
// tio procent på 20,10 är 2,01. Ören som inte går jämnt ut fördelas med
// största rest, så att radernas rabatter alltid summerar till exakt den
// rabatt kunden fick se.

/** Hör raden till det klubben rabatterar? */
const rabatteras = (rad, kategorier) => kategorier.includes(rad.kategori || 'ovrigt');

/**
 * Rabatten i ören på en varukorg. Ett enda avrundningssteg.
 *
 * `rader` är `{ belopp_ore, kategori }`, `sats` en andel (0,1 = 10 %).
 */
export function rabattbelopp(rader, { sats, kategorier }) {
  if (!(sats > 0)) return 0;
  const grund = rader
    .filter((r) => rabatteras(r, kategorier))
    .reduce((a, r) => a + r.belopp_ore, 0);
  return Math.round(grund * sats);
}

/**
 * Samma rabatt, fördelad över raderna.
 *
 * Servern behöver den per rad, för raderna bokförs på olika intäktskonton.
 * Summan av raddelarna är alltid lika med `rabattbelopp()` ovan.
 */
export function medRabatt(rader, { sats, kategorier }) {
  const rabatt_ore = rabattbelopp(rader, { sats, kategorier });
  if (!rabatt_ore)
    return { rader: rader.map((r) => ({ ...r, rabatt_ore: 0 })), rabatt_ore: 0, sats };

  const grund = rader
    .filter((r) => rabatteras(r, kategorier))
    .reduce((a, r) => a + r.belopp_ore, 0);

  // Varje rads exakta andel, sedan golvet. Resten delas ut ett öre i taget
  // till de rader som förlorade mest på avrundningen - störst rest först,
  // och vid lika rest den rad som står först, så att samma varukorg alltid
  // ger samma fördelning.
  const delar = rader.map((r, i) => {
    if (!rabatteras(r, kategorier)) return { i, del: 0, rest: -1 };
    const exakt = (r.belopp_ore * rabatt_ore) / grund;
    const del = Math.floor(exakt);
    return { i, del, rest: exakt - del };
  });
  let kvar = rabatt_ore - delar.reduce((a, d) => a + d.del, 0);
  for (const d of [...delar].filter((d) => d.rest >= 0).sort((a, b) => b.rest - a.rest || a.i - b.i)) {
    if (kvar <= 0) break;
    d.del += 1;
    kvar -= 1;
  }

  const ut = rader.map((r, i) => ({
    ...r,
    rabatt_ore: delar[i].del,
    belopp_ore: r.belopp_ore - delar[i].del,
  }));
  return { rader: ut, rabatt_ore, sats };
}
