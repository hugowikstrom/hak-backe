// Snöläggningsronden: prata, läs igenom, bekräfta.
//
// Ronden är rapporten från den som går vallen under ett snöpass. Tre steg,
// aldrig fler: tal in, utkast att rätta, bekräftelse. Steget i mitten
// skapar ingen mätning. Ett obekräftat utkast är inte dokumentation, och
// siffror som ingen människa sett får aldrig hamna i mätserien – det är ur
// den snöläggningen styrs.
//
// Ronden äger ingen egen tabell. Mätvärdena hör hemma i `matning`,
// berättelsen i `driftpost` med slag `rond`, och avvikelser blir ärenden.
// Journalen pekar på ronden; den är inte en kopia av den.
import { aktuellForening, alla, en, kor, spara, uppdatera } from '../db.mjs';
import { aiPa, matchaUtrustning, tolka, utrustningskandidater } from '../ai.mjs';
import { fel, heltal, num, rutt, svar, txt } from '../http.mjs';
import { sparaBytes, sparaLjud, talPa, transkribera } from '../tal.mjs';
import { maskinPa, platser } from '../platser.mjs';
import { plats, prognos } from '../vader.mjs';
import { kompletteraMatning, klartecken, wetbulb } from '../snoteknik.mjs';
import { nu } from '../tid.mjs';
import { skapaArende } from './arenden.mjs';
import { uppmatt } from './givare.mjs';
import { nulage as jourNulage } from './jour.mjs';
import { jourfraga } from '../jour.mjs';
import { modulPa } from '../moduldata.mjs';
import {
  DRIFTFALT, GRANSER, MARKFALT, VADERFALT, nastaOmslag, produktionsfonster, prognosord, sammanfatta,
  tal, utkast, valjPosition,
} from '../snorond.mjs';

/** Wetbulb ur ronden: den rapporterade om den finns, annars framräknad. */
const vatkula = (v) => v.wetbulb ?? wetbulb(v.lufttemp, v.luftfukt, v.barometer ?? undefined);

/** Hur gammal föregående rond får vara innan en kopia blir tveksam. */
const KOPIA_TIMMAR = 12;

/** "3,5 timmar" eller "50 dagar" – aldrig "1191,9 timmar". */
const alderstext = (timmar) =>
  timmar < 48 ? `${tal(timmar)} timmar` : `${Math.round(timmar / 24)} dagar`;

const MATFALT = [...VADERFALT, ...DRIFTFALT, ...MARKFALT];

const MATNING_SQL = `
  SELECT m.*, u.namn AS utrustning, p.namn AS plats, me.namn AS av
    FROM matning m
    LEFT JOIN utrustning u ON u.id=m.utrustning_id
    LEFT JOIN snoplats p ON p.id=m.snoplats_id
    LEFT JOIN medlem me ON me.id=m.av_id`;

/** Föregående rond: den senaste mätningen, med hur gammal den är. */
export function foregaende() {
  const m = en(`${MATNING_SQL} ORDER BY m.tid DESC, m.id DESC LIMIT 1`);
  if (!m) return null;
  const alder = Math.max(0, Math.round((Date.now() - new Date(String(m.tid).replace(' ', 'T')).getTime()) / 36e5 * 10) / 10);
  return {
    ...kompletteraMatning(m),
    kopierat: m.kopierat ? JSON.parse(m.kopierat) : null,
    alder_timmar: alder,
    alder_text: alderstext(alder),
    // En rond från i förrgår är inte "förra ronden". Då är det inte längre
    // sant att ingenting ändrats, och appen ska säga det i stället för att
    // kopiera siffror vidare.
    duger_att_kopiera: alder <= KOPIA_TIMMAR,
    for_gammal_text: alder <= KOPIA_TIMMAR ? null
      : `Förra ronden är ${alderstext(alder)} gammal – driftvärdena kopieras inte, fyll i dem själv.`,
  };
}

/**
 * Det som är trasigt just nu.
 *
 * Ligger överst på rondskärmen, i rött. Den som går vallen ska se vad som
 * redan är rapporterat innan hen rapporterar det igen – och ska slippa
 * upptäcka en känd säkerhetsrisk med foten.
 */
const oppnaAvvikelser = () =>
  alla(`SELECT a.id, a.titel, a.allvarlighet, a.prioritet, a.status, a.skapad,
               u.namn AS utrustning, o.namn AS omrade
          FROM arende a
          LEFT JOIN utrustning u ON u.id=a.utrustning_id
          LEFT JOIN omrade o ON o.id=a.omrade_id
         WHERE a.status NOT IN ('atgardad','stangd')
         ORDER BY CASE a.allvarlighet
                    WHEN 'sakerhetsrisk' THEN 0 WHEN 'driftstopp' THEN 1
                    WHEN 'begransar' THEN 2 ELSE 3 END,
                  a.prioritet, a.skapad DESC`);

const oppetPass = () =>
  en(`SELECT s.*, m.namn AS ansvarig FROM snopass s
      LEFT JOIN medlem m ON m.id=s.ansvarig_id
      WHERE s.status='pagar' ORDER BY s.start DESC LIMIT 1`);

/**
 * Läget innan man börjar prata: var prognosen gäller, hur de närmaste fyra
 * timmarna ser ut, när det slår om, vad backens egna givare säger och vad
 * förra ronden hade för värden.
 *
 * Prognosen får aldrig falla för att en givare tystnat, och tvärtom.
 */
export async function lage({ lat, lon, hojd } = {}) {
  const backen = plats();
  const punkt = valjPosition({ lat, lon, hojd }, backen);

  const [p, m] = await Promise.allSettled([
    prognos({ punkt: { lat: punkt.lat, lon: punkt.lon, hojd: punkt.hojd, namn: punkt.namn } }),
    uppmatt(),
  ]);
  const prognosdata = p.status === 'fulfilled' ? p.value : null;
  const matt = m.status === 'fulfilled' ? m.value : null;

  // Omslaget söks i hela den prognos som finns, inte bara i fyra timmar:
  // frågan är när det närmast går att starta eller måste stoppas, och svaret
  // ligger ibland längre bort än fönstret man tittar i.
  const serie = prognosdata?.h48?.punkter || [];

  return {
    punkt,
    nu: nu(),
    pass: oppetPass(),
    prognos: prognosdata && {
      plats: prognosdata.plats,
      uppdaterad: prognosdata.uppdaterad,
      kallor: prognosdata.kallor,
      nu: prognosdata.nu,
      h4: prognosdata.h4,
      // h12 bär varje källas egen serie i `kallor` på varje timme. Det är
      // den grafen för YR och den för SMHI ritas ur – ett medelvärde kan
      // inte visa att källorna är oense.
      h12: prognosdata.h12,
    },
    prognos_fel: p.status === 'rejected' ? String(p.reason?.message || p.reason) : null,
    omslag: nastaOmslag(serie),
    // Omslaget säger när det vänder härnäst; fönstren säger vad natten
    // räcker till. Den som planerar behöver båda.
    fonster: produktionsfonster(serie),
    // Prognosen i tre eller fyra meningar: håller det, åt vilket håll går
    // det, och är något på väg som gör att man ska passa upp.
    ord: prognosord(serie),
    avvikelser: oppnaAvvikelser(),
    uppmatt: matt?.lage ?? null,
    uppmatt_fel: m.status === 'rejected' ? String(m.reason?.message || m.reason) : null,
    forra: foregaende(),
    platser: platser(),
    utrustning: alla(`SELECT id, namn, typ, status FROM utrustning
                      WHERE aktiv=1 AND typ IN ('lans','flakt','pumpstation','kompressor')
                      ORDER BY ordning, namn`),
  };
}

export const SCHEMA_ROND = {
  type: 'object',
  properties: {
    andringar: {
      type: 'array',
      description: 'det rapportören säger att hen ändrat; tom lista om inget ändrats',
      items: {
        type: 'object',
        properties: {
          utrustning: { type: ['string', 'null'], description: 'namnet som nämns, annars null' },
          vad: { type: ['string', 'null'], description: 'vad som ändrades, med rapportörens egna ord' },
        },
      },
    },
    avvikelser: {
      type: 'array',
      description: 'det som avviker och behöver åtgärdas; tom lista om inget avviker',
      items: {
        type: 'object',
        properties: {
          utrustning: { type: ['string', 'null'] },
          vad: { type: ['string', 'null'] },
          allvarlighet: { type: ['string', 'null'], enum: ['sakerhetsrisk', 'driftstopp', 'begransar', 'kosmetisk', null] },
          atgardad: { type: ['boolean', 'null'], description: 'true bara om rapportören säger att hen löst det' },
        },
      },
    },
    matvarden: {
      type: 'object',
      description: 'endast värden som uttryckligen sägs med siffra; annars null',
      properties: Object.fromEntries(Object.keys(GRANSER).map((f) => [f, { type: ['number', 'null'] }])),
    },
    anteckning: { type: ['string', 'null'], description: 'det som inte ryms i fälten, en mening' },
  },
};

export const SYSTEM_ROND = `Du strukturerar en talad snöläggningsrond från en skidanläggning.
Rapportören går vallen och berättar hur det går. En människa läser ditt utkast och rättar det
innan något sparas. Du avgör ingenting.

- Fyll bara i det som faktiskt sägs. Saknas uppgiften ska fältet vara null och listan vara tom.
- "Inga avvikelser" betyder att inget avviker. Det betyder INTE att något är kontrollerat,
  och det är inte en åtgärd.
- Mätvärden fylls bara i när ett tal nämns. "Trycket var bra" är ingen siffra – lämna null.
- Skilj på vad rapportören ändrat (andringar) och vad som är fel (avvikelser).
- Är maskinens namn otydligt, lämna utrustning som null så får personalen välja.`;

/** AI:ns siffror tas bara emot för fält som talregeln lämnat tomma. */
function fyllLuckor(varden, ravarden) {
  const fran_ai = [];
  for (const [falt, g] of Object.entries(GRANSER)) {
    if (varden[falt] != null) continue;
    const v = ravarden?.[falt];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v < g.min || v > g.max) continue;
    varden[falt] = Math.round(v * 10) / 10;
    fran_ai.push(falt);
  }
  return fran_ai;
}

/**
 * Kopplar ett namn ur talet till en maskin eller en position i backen.
 *
 * `text` är det modellen plockade ut, och hela transkriptet efter det:
 * maskinens namn sägs ofta i en annan sats än felet ("kanon fyra hade isat
 * igen" blir avvikelsen "isat igen"), och då står namnet bara i talet.
 *
 * Bara entydiga träffar räknas. Nämns två kanoner är det en fråga till
 * människan, inte ett svar – `valj` säger att frågan måste ställas.
 */
function slaUppObjekt(namn, text, utr, pl) {
  const u = matchaUtrustning(namn, utr);
  if (u) return { utrustning_id: u.id, utrustning: u.namn, snoplats_id: null, plats: null };
  const p = matchaUtrustning(namn, pl);
  if (p) {
    const maskin = maskinPa(p.id);
    return { utrustning_id: maskin?.id ?? null, utrustning: maskin?.namn ?? null, snoplats_id: p.id, plats: p.namn };
  }
  const kandidater = utrustningskandidater(text || '', utr);
  if (kandidater.length === 1)
    return { utrustning_id: kandidater[0].id, utrustning: kandidater[0].namn, snoplats_id: null, plats: null };
  const platskandidater = utrustningskandidater(text || '', pl);
  if (!kandidater.length && platskandidater.length === 1) {
    const p = platskandidater[0];
    const maskin = maskinPa(p.id);
    return { utrustning_id: maskin?.id ?? null, utrustning: maskin?.namn ?? null, snoplats_id: p.id, plats: p.namn };
  }
  return {
    utrustning_id: null, utrustning: null, snoplats_id: null, plats: null,
    valj: !!namn || kandidater.length > 1 || platskandidater.length > 1,
    namnda: [...kandidater, ...platskandidater].map((k) => ({ id: k.id, namn: k.namn })),
  };
}

/** Utkastet med AI:ns tolkning inlagd. Allt bär varifrån det kommer. */
async function byggUtkast({ transkript, forra }) {
  const u = utkast({ tal: transkript, forra });
  const utr = alla('SELECT id, namn, typ FROM utrustning WHERE aktiv=1');
  const pl = platser().map((p) => ({ id: p.id, namn: p.namn }));

  let ai = null;
  let ai_fel = null;
  let ai_modell = null;
  if (transkript && aiPa()) {
    const r = await tolka({ system: SYSTEM_ROND, text: transkript, schema: SCHEMA_ROND });
    ai_fel = r.fel;
    ai_modell = r.modell;
    ai = r.data;
  }

  const fran_ai = ai ? fyllLuckor(u.varden, ai.matvarden) : [];
  const vk = vatkula(u.varden);

  return {
    ...u,
    varden: u.varden,
    wetbulb: vk,
    klartecken: klartecken(vk),
    fran_ai,
    // Ett enda objekt i hela ronden får svara för alla punkter; nämns flera
    // får varje punkt leta i sin egen mening först och i talet sedan.
    andringar: (ai?.andringar || [])
      .filter((a) => a?.vad || a?.utrustning)
      .map((a) => ({
        vad: txt(a.vad, 300),
        ...slaUppObjekt(a.utrustning, `${a.vad || ''} ${transkript}`, utr, pl),
      })),
    avvikelser: (ai?.avvikelser || [])
      .filter((a) => a?.vad || a?.utrustning)
      .map((a) => ({
        vad: txt(a.vad, 300),
        allvarlighet: a.allvarlighet || null,
        atgardad: a.atgardad === true,
        ...slaUppObjekt(a.utrustning, `${a.vad || ''} ${transkript}`, utr, pl),
      })),
    anteckning: txt(ai?.anteckning, 500) || null,
    ai_fel,
    ai_modell,
  };
}

const medForslag = (p) => p && { ...p, forslag: p.forslag ? JSON.parse(p.forslag) : null };

export const hamtaRond = (id) =>
  medForslag(en(
    `SELECT d.*, m.namn AS av, b.namn AS bekraftad_av
       FROM driftpost d
       LEFT JOIN medlem m ON m.id=d.av_id
       LEFT JOIN medlem b ON b.id=d.bekraftad_av_id
      WHERE d.id=? AND d.slag='rond'`,
    id
  ));

/**
 * Det som händer med en rond oavsett om den talats, skrivits eller spelats
 * in: jourfrågan först, sedan utkastet, sedan en obekräftad driftpost.
 *
 * Ingen mätning skapas här. Mätserien är det snöläggningen styrs ur, och
 * ingen siffra hamnar i den utan att en människa sett den.
 */
async function taEmotRond({ res, medlem, transkript, ljudfil, stt_fel, kalla }) {
  if (!transkript && !ljudfil) throw fel(400, 'Spela in eller skriv något först');

  // "Ring jour" är inte en rond. Sades bara det ska ingen mätning och
  // inget utkast uppstå av det – bara numret fram. Sades det mitt i en
  // rond gäller båda: ronden skrivs, och jouren följer med svaret.
  //
  // Har klubben ingen jourmodul är "ring jour" bara ord i ronden. Att
  // tysta ronden då hade kastat bort det någon sagt, för ett svar appen
  // ändå inte kan ge.
  const jour = modulPa(aktuellForening(), 'jour')
    ? jourfraga(transkript)
    : { begard: false, enbart: false };
  if (jour.begard && jour.enbart) {
    svar(res, 200, { jour: jourNulage(), rond: null, transkript, stt_fel, tal_pa: talPa() });
    return;
  }

  const forra = foregaende();
  const forslag = transkript
    ? await byggUtkast({ transkript, forra: forra?.duger_att_kopiera ? forra : null })
    : null;

  const id = spara('driftpost', {
    tid: nu(),
    slag: 'rond',
    av_id: medlem?.id ?? null,
    pass_id: null,
    transkript,
    ljudfil,
    forslag: forslag ? JSON.stringify(forslag) : null,
    ai_modell: forslag?.ai_modell ?? null,
    bekraftad: null,
    kalla: kalla === 'mobil' ? 'mobil' : 'webb',
  });

  svar(res, 201, {
    rond: hamtaRond(id),
    forra,
    stt_fel,
    ai_fel: forslag?.ai_fel ?? null,
    tal_pa: talPa(),
    jour: jour.begard ? jourNulage() : null,
  });
}

export const rutter = [
  rutt('GET', '/api/snorond/lage', 'medlem', async ({ res, fraga }) =>
    svar(res, 200, await lage({
      lat: num(fraga.get('lat')), lon: num(fraga.get('lon')), hojd: num(fraga.get('hojd')),
    }))
  ),

  rutt('GET', '/api/snorond', 'medlem', ({ res, fraga }) =>
    svar(res, 200, alla(
      `SELECT d.id, d.tid, d.text, d.transkript, d.bekraftad, d.matning_id,
              m.namn AS av, mt.lufttemp, mt.luftfukt, mt.wetbulb, mt.kopierat
         FROM driftpost d
         LEFT JOIN medlem m ON m.id=d.av_id
         LEFT JOIN matning mt ON mt.id=d.matning_id
        WHERE d.slag='rond' ORDER BY d.tid DESC, d.id DESC LIMIT ?`,
      Math.min(200, heltal(fraga.get('antal'), 50))
    ).map((r) => ({ ...r, kopierat: r.kopierat ? JSON.parse(r.kopierat) : null })))
  ),

  /**
   * Steg ett: talet in. Ljudet sparas först och skrivs av sedan – går
   * avskriften fel finns inspelningen kvar, och den som gick ronden slipper
   * gå om den. Ingen mätning skapas här.
   */
  rutt('POST', '/api/snorond/tal', 'medlem', async ({ res, kropp, medlem }) => {
    let ljudfil = null;
    let transkript = txt(kropp.text) || null;
    let stt_fel = null;
    if (kropp.ljud) {
      const { namn, bytes } = sparaLjud(kropp.ljud);
      ljudfil = namn;
      const r = await transkribera(bytes, namn);
      if (r.text) transkript = r.text;
      stt_fel = r.fel;
    }
    await taEmotRond({ res, medlem, transkript, ljudfil, stt_fel, kalla: kropp.kalla });
  }),

  /**
   * Samma sak, men med ljudet som ljud.
   *
   * Mobilen spelar in en Blob. Att base64-koda den till en data-URL och
   * packa den i JSON gör begäran en tredjedel större, lägger en kodning
   * och en avkodning i vägen, och ger felmeddelandet "Ljudet måste
   * skickas som data-URL" till någon som bara tryckte på en knapp i
   * backen. Här går bytes rakt in och vidare till Whisper.
   *
   * Data-URL-vägen ovan står kvar: idélådan och driftjournalen går den,
   * och de ska inte behöva skrivas om för den här knappens skull.
   */
  rutt(
    'POST',
    '/api/snorond/ljud',
    'medlem',
    async ({ req, res, fraga, medlem }) => {
      const typ = String(req.headers['content-type'] || '').split(';')[0].trim();
      if (!/^audio\//.test(typ)) throw fel(415, 'Skicka ljudet med content-type audio/…');

      const bitar = [];
      let n = 0;
      for await (const b of req) {
        n += b.length;
        if (n > 25_000_000) throw fel(413, 'Inspelningen är för lång');
        bitar.push(b);
      }
      const bytes = Buffer.concat(bitar);
      if (!bytes.length) throw fel(400, 'Tom inspelning');

      const { namn } = sparaBytes(bytes, typ);
      const r = await transkribera(bytes, namn);
      await taEmotRond({
        res, medlem,
        transkript: r.text || null,
        ljudfil: namn,
        stt_fel: r.fel,
        kalla: fraga.get('kalla'),
      });
    },
    { ravkropp: true }
  ),

  /** Samma tolkning utan att något sparas – för att rätta och räkna om. */
  rutt('POST', '/api/snorond/tolka', 'medlem', async ({ res, kropp }) => {
    const transkript = txt(kropp.text);
    if (!transkript) throw fel(400, 'Skriv något att tolka');
    const forra = foregaende();
    svar(res, 200, {
      forslag: await byggUtkast({ transkript, forra: forra?.duger_att_kopiera ? forra : null }),
      forra,
    });
  }),

  /**
   * Steg två: människan bekräftar. Här – och bara här – blir ronden en
   * mätning i serien. Värdena som kommer in är de som stod på skärmen när
   * någon tryckte, inte de AI:n föreslog.
   */
  rutt('POST', '/api/snorond/:id/bekrafta', 'medlem', ({ res, param, kropp, medlem }) => {
    const rond = hamtaRond(param.id);
    if (!rond) throw fel(404, 'Ronden finns inte');
    if (rond.bekraftad) throw fel(409, 'Ronden är redan bekräftad');

    const varden = {};
    for (const f of MATFALT) {
      const v = kropp.varden?.[f];
      if (v == null || v === '') continue;
      if (f === 'snokvalitet' || f === 'vind_riktning') { varden[f] = txt(v, 12); continue; }
      const tal = num(v);
      const g = GRANSER[f];
      if (tal == null) continue;
      if (g && (tal < g.min || tal > g.max))
        throw fel(400, `${g.namn} ${tal} ${g.enhet} ligger utanför det rimliga (${g.min}–${g.max}).`);
      varden[f] = tal;
    }
    if (!Object.keys(varden).length && !txt(kropp.text))
      throw fel(400, 'En rond utan mätvärden måste åtminstone säga något i text.');

    // Kopieringen ska gå att se i efterhand: vilka fält, och från vilken rad.
    const kopierade = (Array.isArray(kropp.kopierade) ? kropp.kopierade : [])
      .filter((f) => DRIFTFALT.includes(f) && varden[f] != null);
    const fran = heltal(kropp.fran_matning_id);

    const pass = oppetPass();
    const snoplats_id = heltal(kropp.snoplats_id);
    const matning_id = spara('matning', {
      tid: rond.tid,
      snopass_id: pass?.id ?? null,
      snoplats_id,
      utrustning_id: heltal(kropp.utrustning_id) ?? (snoplats_id ? maskinPa(snoplats_id)?.id ?? null : null),
      omrade_id: heltal(kropp.omrade_id),
      ...varden,
      wetbulb: vatkula(varden),
      anteckning: txt(kropp.anteckning) || null,
      av_id: medlem?.id ?? null,
      kalla: 'rond',
      kopierat: kopierade.length ? JSON.stringify(kopierade) : null,
      fran_matning_id: kopierade.length ? fran : null,
    });

    // Avvikelser blir ärenden – men bara de rapportören låtit stå kvar
    // ibockade. En avvikelse som är åtgärdad på plats är ingen öppen punkt.
    const arenden = [];
    for (const a of Array.isArray(kropp.avvikelser) ? kropp.avvikelser : []) {
      if (!a?.skapa_arende) continue;
      const rubrik = txt(a.titel, 160) || txt(a.vad, 160);
      if (!rubrik) continue;
      // Ärendelistan läses utan ronden bredvid. Står maskinen inte redan i
      // texten sätts den först, så att raden går att förstå ensam.
      const objekt = heltal(a.snoplats_id)
        ? en('SELECT namn FROM snoplats WHERE id=?', heltal(a.snoplats_id))?.namn
        : heltal(a.utrustning_id)
          ? en('SELECT namn FROM utrustning WHERE id=?', heltal(a.utrustning_id))?.namn
          : null;
      const titel = objekt && !rubrik.toLowerCase().includes(objekt.toLowerCase())
        ? `${objekt} – ${rubrik}`.slice(0, 160)
        : rubrik;
      arenden.push(skapaArende({
        titel,
        beskrivning: txt(a.vad) || null,
        typ: 'fel',
        allvarlighet: a.allvarlighet || 'begransar',
        utrustning_id: heltal(a.utrustning_id),
        snoplats_id: heltal(a.snoplats_id),
      }, medlem));
    }

    uppdatera('driftpost', rond.id, {
      text: txt(kropp.text) || sammanfatta({
        varden, wetbulb: vatkula(varden),
        oforandrat: !!kopierade.length, kopierade, avvikelse: arenden.length > 0,
      }),
      matning_id,
      arende_id: arenden[0]?.id ?? null,
      utrustning_id: heltal(kropp.utrustning_id),
      snoplats_id,
      pass_id: pass?.id ?? null,
      bekraftad: nu(),
      bekraftad_av_id: medlem?.id ?? null,
    });

    svar(res, 201, {
      rond: hamtaRond(rond.id),
      matning: kompletteraMatning(en(`${MATNING_SQL} WHERE m.id=?`, matning_id)),
      arenden: arenden.map((a) => ({ id: a.id, titel: a.titel })),
      kopierade,
    });
  }),

  rutt('DELETE', '/api/snorond/:id', 'medlem', ({ res, param, medlem }) => {
    const rond = hamtaRond(param.id);
    if (!rond) throw fel(404, 'Ronden finns inte');
    if (rond.bekraftad) throw fel(409, 'En bekräftad rond kan inte kastas – rätta mätningen i stället.');
    if (rond.av_id !== medlem.id && medlem.roll === 'medlem')
      throw fel(403, 'Du kan bara kasta dina egna utkast');
    kor('DELETE FROM driftpost WHERE id=?', rond.id);
    svar(res, 200, { borttagen: rond.id });
  }),
];
