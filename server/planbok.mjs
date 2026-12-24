// Medlemmarnas plånbok.
//
// Poängen är att slippa en swishavgift per korv: medlemmen fyller på en gång
// och handlar många gånger. Pengarna är klubbens skuld till medlemmen tills
// de handlas upp, och bokförs därefter – därför konto 2420.
import { alla, en, spara, transaktion } from './db.mjs';
import {
  bokfor, bokforAffar, bokforRattelse, BETALKONTON, INTAKTSKONTON, verifikationFor,
} from './bokforing.mjs';
import { kronor } from './pengar.mjs';
import { fel } from './http.mjs';
import { idag } from './tid.mjs';
import { medRabatt as delatMedRabatt } from '../web/delad/rabatt.js';

export const PLANBOKSKONTO = '2420';
export const SLAG = ['insattning', 'kop', 'aterbetalning', 'justering'];

/** Inställningar som klubben kan ändra utan att någon rör koden. */
const STANDARD = {
  medlemsrabatt_procent: '10',
  rabatterade_kategorier: 'mat,dryck,fika,godis',
  planbok_min_insattning: '10000',
  // Vilken vy mobilen visar. Det är ett klubbval och inte ett per-telefon-val:
  // kontrollvyn kallar ett ärende "avvikelse" och numrerar det D000123 medan
  // backsystemet säger "ärende 123". Två ordförråd i samma klubb gör att
  // backansvarig inte kan säga vad hen menar i telefon.
  kontrollvy: '0',
};

export function installning(nyckel) {
  const rad = en('SELECT varde FROM installning WHERE nyckel=?', nyckel);
  return rad ? rad.varde : STANDARD[nyckel];
}

export function sattInstallning(nyckel, varde, beskrivning = null) {
  if (en('SELECT nyckel FROM installning WHERE nyckel=?', nyckel))
    en('UPDATE installning SET varde=?, beskrivning=coalesce(?, beskrivning) WHERE nyckel=? RETURNING nyckel', String(varde), beskrivning, nyckel);
  else spara('installning', { nyckel, varde: String(varde), beskrivning });
  return installning(nyckel);
}

export const installningar = () => ({
  ...STANDARD,
  ...Object.fromEntries(alla('SELECT nyckel, varde FROM installning').map((r) => [r.nyckel, r.varde])),
});

export const rabattsats = () => Math.max(0, Math.min(90, Number(installning('medlemsrabatt_procent')) || 0)) / 100;
export const rabatteradeKategorier = () =>
  String(installning('rabatterade_kategorier') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const saldo = (medlem_id) =>
  en('SELECT coalesce(sum(belopp_ore),0) AS s FROM planbokstransaktion WHERE medlem_id=?', medlem_id).s;

export const historik = (medlem_id, antal = 100) =>
  alla('SELECT * FROM planbokstransaktion WHERE medlem_id=? ORDER BY id DESC LIMIT ?', medlem_id, antal).map((t) => ({
    ...t,
    belopp: kronor(t.belopp_ore),
    saldo_efter: kronor(t.saldo_efter_ore),
  }));

/** Allt klubben är skyldig medlemmarna just nu. */
export const totaltSaldo = () =>
  en('SELECT coalesce(sum(belopp_ore),0) AS s FROM planbokstransaktion').s;

/**
 * Alla aktiva medlemmars plånböcker, också de tomma.
 *
 * Tidigare lämnade den här frågan ut bara plånböcker med pengar i, och det
 * gjorde den oanvändbar för den som står i luckan: den vanligaste åtgärden
 * är att fylla på en plånbok som är tom. Den som bara vill se skulden
 * räknar på `totaltSaldo()` i stället.
 */
export const alla_saldon = () =>
  alla(
    `SELECT m.id, m.namn, m.medlemsnummer,
            coalesce(sum(p.belopp_ore),0) AS saldo_ore,
            max(p.skapad) AS senast
     FROM medlem m LEFT JOIN planbokstransaktion p ON p.medlem_id=m.id
     WHERE m.aktiv=1 GROUP BY m.id
     ORDER BY saldo_ore DESC, m.namn`
  ).map((r) => ({ ...r, saldo: kronor(r.saldo_ore) }));

function skriv({ medlem_id, slag, belopp_ore, beskrivning, referens_slag = null, referens_id = null, verifikation_id = null, av }) {
  const nytt = saldo(medlem_id) + belopp_ore;
  const id = spara('planbokstransaktion', {
    medlem_id,
    slag,
    belopp_ore,
    saldo_efter_ore: nytt,
    beskrivning,
    referens_slag,
    referens_id,
    verifikation_id,
    av_id: av?.id ?? null,
    av: av?.namn ?? 'systemet',
  });
  return { ...en('SELECT * FROM planbokstransaktion WHERE id=?', id), saldo_ore: nytt };
}

/** Påfyllning: pengarna in på bankkontot, skulden till medlemmen upp. */
export function fyllPa({ medlem, belopp_ore, betalmedel = 'swish', av, anteckning }) {
  const minsta = Number(installning('planbok_min_insattning')) || 0;
  if (!Number.isFinite(belopp_ore) || belopp_ore < minsta)
    throw fel(400, `Minsta påfyllning är ${kronor(minsta)}`);
  if (!BETALKONTON[betalmedel]) throw fel(400, `Okänt betalmedel: ${betalmedel}`);

  // Bokföringen och plånboksraden är EN affär. Delas de kan verifikationen
  // bli skriven utan att saldot följer med: böckerna säger att medlemmen
  // har pengar hos klubben, plånboken säger noll, och ingen av dem har fel
  // på egen hand.
  return transaktion(() => {
    const verifikation = bokfor({
      serie: 'M',
      datum: idag(),
      beskrivning: `Påfyllning av plånbok, ${medlem.namn}`,
      motpart: medlem.namn,
      rader: [
        { konto: BETALKONTON[betalmedel], debet_ore: belopp_ore, beskrivning: `Påfyllning med ${betalmedel}` },
        { konto: PLANBOKSKONTO, kredit_ore: belopp_ore, beskrivning: 'Skuld till medlem' },
      ],
      referens_slag: 'planbok',
      referens_id: medlem.id,
      av,
    });

    return skriv({
      medlem_id: medlem.id,
      slag: 'insattning',
      belopp_ore,
      beskrivning: anteckning || `Påfyllt med ${betalmedel}`,
      referens_slag: 'planbok',
      verifikation_id: verifikation.id,
      av,
    });
  });
}

/**
 * Rabatten gäller bara det som klubben bestämt – liftkort säljs till samma
 * pris för alla. Returnerar rader med rabatterat pris och summan som dras.
 *
 * Själva räkningen bor i web/delad/rabatt.js, för kassan visar beloppet
 * innan köpet och servern drar det. Räknade de var för sig stämde de inte.
 */
export function medRabatt(rader) {
  return delatMedRabatt(rader, { sats: rabattsats(), kategorier: rabatteradeKategorier() });
}

/** Köp ur plånboken: skulden ned, intäkten upp. */
export function betalaMedPlanbok({ medlem, rader, beskrivning, serie = 'K', referens_slag, referens_id, av }) {
  const brutto = rader.reduce((a, r) => a + r.belopp_ore, 0);
  const nu = saldo(medlem.id);
  if (brutto > nu)
    throw fel(409, `Plånboken räcker inte: ${kronor(nu)} kvar, ${kronor(brutto)} att betala`);

  // Verifikationen och uttaget hör ihop. Skrivs bara den ena har klubben
  // bokfört en intäkt som ingen betalat, eller dragit pengar som inte
  // syns i böckerna.
  return transaktion(() => {
    const verifikation = bokforAffar({
      serie,
      datum: idag(),
      beskrivning,
      motpart: medlem.namn,
      rader,
      betalmedel: 'planbok',
      referens_slag,
      referens_id,
      av,
    });

    const rad = skriv({
      medlem_id: medlem.id,
      slag: 'kop',
      belopp_ore: -brutto,
      beskrivning,
      referens_slag,
      referens_id,
      verifikation_id: verifikation.id,
      av,
    });
    return { transaktion: rad, verifikation };
  });
}

/** Återbetalning till medlem, t.ex. när någon slutar. */
/**
 * Lägger pengar i plånboken för en händelse som bokförs någon annanstans –
 * i dag ett godkänt utlägg som medlemmen vill ha till plånboken i stället
 * för till banken. Den som anropar har redan skapat verifikationen och
 * skickar med den; plånboken får bara sin rad och sitt nya saldo.
 */
export function krediteraPlanbok({ medlem, belopp_ore, beskrivning, referens_slag = null, referens_id = null, verifikation_id = null, av }) {
  if (!Number.isFinite(belopp_ore) || belopp_ore <= 0) throw fel(400, 'Beloppet måste vara större än noll');
  return skriv({
    medlem_id: medlem.id,
    slag: 'insattning',
    belopp_ore,
    beskrivning,
    referens_slag,
    referens_id,
    verifikation_id,
    av,
  });
}

export function aterbetala({ medlem, belopp_ore, betalmedel = 'swish', av, anteckning }) {
  // Kontrollen prövade bara taket. Ett negativt belopp passerade, och
  // raden skrivs som -belopp_ore - alltså blev en återbetalning på
  // -500 kr en insättning på 500 kr som ingen betalat in.
  if (!Number.isInteger(belopp_ore) || belopp_ore <= 0)
    throw fel(400, 'Återbetalningen måste vara ett positivt belopp');
  const nu = saldo(medlem.id);
  if (belopp_ore > nu) throw fel(409, `Plånboken innehåller bara ${kronor(nu)}`);
  // Samma skäl som vid påfyllning: skrivs verifikationen men inte raden
  // har böckerna betalat ut pengar som medlemmen fortfarande kan handla
  // för.
  return transaktion(() => {
    const verifikation = bokfor({
      serie: 'M',
      datum: idag(),
      beskrivning: `Återbetalning ur plånbok, ${medlem.namn}`,
      motpart: medlem.namn,
      rader: [
        { konto: PLANBOKSKONTO, debet_ore: belopp_ore, beskrivning: 'Skulden till medlem minskar' },
        { konto: BETALKONTON[betalmedel], kredit_ore: belopp_ore, beskrivning: `Utbetalt med ${betalmedel}` },
      ],
      referens_slag: 'planbok',
      referens_id: medlem.id,
      av,
    });
    return skriv({
      medlem_id: medlem.id,
      slag: 'aterbetalning',
      belopp_ore: -belopp_ore,
      beskrivning: anteckning || `Återbetalt med ${betalmedel}`,
      referens_slag: 'planbok',
      verifikation_id: verifikation.id,
      av,
    });
  });
}

/**
 * Backa en affär som avbrutits efter att den bokförts.
 *
 * En order eller ett hyresavtal kunde sättas till `avbruten` sedan
 * betalningen bokförts. Affären försvann då ur kassans summering medan
 * verifikationen låg kvar: kassarapporten visade 0 kr, bokföringen
 * 250 kr. Betalades den ur plånboken fick kunden dessutom aldrig
 * tillbaka pengarna.
 *
 * Bokföring backas aldrig genom att en rad stryks - en bokförd post ska
 * gå att följa i efterhand. Därför en motverifikation, och en insättning
 * tillbaka i plånboken när det var därifrån pengarna togs.
 *
 * Är affären obokförd, eller redan backad, händer ingenting. Att avbryta
 * en order två gånger ska inte vara ett fel.
 */
export function backaAffar({ referens_slag, referens_id, anledning, av }) {
  const v = verifikationFor(referens_slag, referens_id);
  if (!v) return null;
  if (en('SELECT id FROM verifikation WHERE rattar_id=?', v.id)) return null;

  return transaktion(() => {
    const rattelse = bokforRattelse({ verifikation_id: v.id, anledning, av });
    const uttag = en(
      `SELECT * FROM planbokstransaktion
        WHERE referens_slag=? AND referens_id=? AND slag='kop' ORDER BY id LIMIT 1`,
      referens_slag, referens_id
    );
    if (uttag) {
      const kund = en('SELECT * FROM medlem WHERE id=?', uttag.medlem_id);
      if (kund)
        krediteraPlanbok({
          medlem: kund,
          belopp_ore: -uttag.belopp_ore,
          beskrivning: anledning,
          referens_slag,
          referens_id,
          verifikation_id: rattelse.id,
          av,
        });
    }
    return rattelse;
  });
}
