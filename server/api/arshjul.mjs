// Årshjulet: vad som ska hända när, och vad som redan skulle ha hänt.
//
// Föreningsåret är detsamma varje år. Kallelsen till årsmötet ska ut tre
// veckor i förväg, liftbesiktningen före första driftdagen,
// avgiftsdebiteringen i september, bokslutet efter verksamhetsårets slut.
// Ändå upptäcks hälften av det för sent, för det står i stadgarna och i
// huvudet på den som suttit längst – och försvinner den dagen hen slutar.
//
// Två saker är medvetna val:
//
//   Punkten pekar på en SIDA. En påminnelse utan väg vidare är bara en
//   anklagelse; den som får veta att avgifterna skulle debiterats ska
//   kunna trycka sig dit och göra det.
//
//   En punkt går att HOPPA ÖVER med en anteckning, inte bara att bocka
//   av. Klubben som inte har snökanoner ska slippa en evig röd rad, och
//   skälet ska stå kvar så att nästa styrelse ser att det var ett beslut
//   och inte en glömska.
import { alla, en, kor, spara, transaktion, uppdatera } from '../db.mjs';
import { far } from '../behorighet.mjs';
import { ettAv, fel, heltal, kravTxt, rutt, svar, txt } from '../http.mjs';
import { idag, nu } from '../tid.mjs';

export const STATUSAR = ['vantar', 'pagar', 'klar', 'hoppad'];
export const STATUSNAMN = {
  vantar: 'Väntar', pagar: 'Pågår', klar: 'Klar', hoppad: 'Överhoppad',
};

/**
 * Mallen för ett alpint föreningsår.
 *
 * Verksamhetsåret löper juli–juni: en skidklubbs år går inte vid nyår,
 * för då ligger den mitt i säsongen. Därför börjar hjulet i juli.
 *
 * Månaderna är satta efter vad som måste vara GJORT, inte efter när man
 * börjar tänka på det. `forvarning_dagar` sköter resten.
 */
export const MALL = [
  ['verksamhetsar', 7, null, 'Nytt verksamhetsår börjar',
    'Räkenskapsåret och säsongen börjar om. Lägg årets budget och se över taxan.',
    'kassor', 'ekonomi_las', '/budget', 30],
  ['taxa', 8, null, 'Fastställ medlemsavgiften',
    'Taxan för säsongen ska vara beslutad innan debiteringen går ut. Beslutet hör hemma i ett protokoll.',
    'kassor', 'ekonomi', '/avgifter', 30],
  ['forsakring', 8, null, 'Förnya försäkringar och förbundsanslutning',
    'Olycksfall, egendom och ansvar. Anläggningen får inte köra utan.',
    'ordforande', 'ekonomi', '/forening', 45],
  ['debitera', 9, null, 'Debitera medlemsavgifterna',
    'Fordringarna skapas för alla aktiva medlemmar. Den som tillkommer senare fångas av en omkörning.',
    'kassor', 'ekonomi', '/avgifter', 21],
  ['traningsstart', 9, null, 'Starta träningsgrupperna',
    'Grupper, ledare och tider på plats inför barmarksträningen.',
    'sektionsansvarig', 'traning', '/traning', 30],
  ['besiktning', 10, null, 'Besiktiga liftar och anläggning',
    'Årlig besiktning före första driftdagen. Utan godkänd besiktning får liften inte gå.',
    'anlaggningsansvarig', 'anlaggning', '/underhall', 45],
  ['snoberedskap', 10, null, 'Snöläggningen redo',
    'Kanoner, pumpar och slangar genomgångna, vattendom och elavtal kontrollerade.',
    'anlaggningsansvarig', 'anlaggning', '/snoplan', 30],
  ['bemanning', 11, null, 'Lägg säsongens bemanningsschema',
    'Pass, kvoter och jour för hela vintern. Lättare nu än i december.',
    'backansvarig', 'bemanning', '/bemanning', 30],
  ['paminnelse', 12, null, 'Påminn om obetalda avgifter',
    'Första påminnelsen efter förfallodagen. Den som inte betalat vid årsskiftet ska ha hört av oss.',
    'kassor', 'ekonomi', '/avgifter', 14],
  ['sportlov', 1, null, 'Planera sportlovsveckorna',
    'Bemanning, öppettider och kiosksortiment för årets tyngsta veckor.',
    'backansvarig', 'bemanning', '/bemanning', 30],
  ['lok', 1, 25, 'Rapportera LOK-stöd för hösten',
    'Närvaron från höstterminen rapporteras till RF senast 25 februari. Underlaget finns i träningsnärvaron.',
    'sektionsansvarig', 'traning', '/traning', 30],
  ['sasongsslut', 4, null, 'Avsluta säsongen',
    'Sista driftdag, inventering av kiosk och uthyrning, avställning av liftar.',
    'anlaggningsansvarig', 'anlaggning', '/underhall', 21],
  ['bokslut', 5, null, 'Gör bokslutet',
    'Räkenskaperna avslutas och lämnas till revisorerna i god tid före årsmötet.',
    'kassor', 'ekonomi', '/ekonomi', 30],
  ['revision', 6, null, 'Revisionsberättelsen klar',
    'Revisorernas granskning ska vara färdig innan kallelsen till årsmötet går ut.',
    'revisor', 'ekonomi_las', '/ekonomi', 21],
  ['arsmoteskallelse', 6, null, 'Kalla till årsmötet',
    'Kallelsen ska ut tre veckor före mötet enligt stadgarna. Handlingarna ska följa med.',
    'sekreterare', null, '/moten', 30],
  ['arsmote', 6, null, 'Håll årsmötet',
    'Verksamhetsberättelse, bokslut, ansvarsfrihet, val och avgifter för kommande år.',
    'ordforande', null, '/moten', 21],
  ['lok_var', 8, 25, 'Rapportera LOK-stöd för våren',
    'Vårterminens närvaro rapporteras senast 25 augusti.',
    'sektionsansvarig', 'traning', '/traning', 30],
];

/** Lägger mallens punkter. Idempotent: rör inte en punkt som redan finns. */
export function sakerstallArshjul() {
  transaktion(() => {
    for (const [i, [nyckel, manad, dag, rubrik, beskrivning, ansvar, behorighet, sida, forvarning]]
      of MALL.entries()) {
      if (en('SELECT id FROM arshjulspunkt WHERE nyckel=?', nyckel)) continue;
      spara('arshjulspunkt', {
        nyckel, manad, dag, rubrik, beskrivning, ansvar, behorighet, sida,
        forvarning_dagar: forvarning, ordning: (i + 1) * 10,
      });
    }
  });
}

/**
 * Vilket verksamhetsår en månad hör till.
 *
 * Juli bryter året: juli 2026 till juni 2027 är verksamhetsåret 2026/27.
 * Utan det hamnar årsmötet i juni i ett annat år än budgeten i juli, och
 * hjulet blir en lista i stället för en cykel.
 */
export const verksamhetsar = (d = idag()) => {
  const [ar, manad] = String(d).split('-').map(Number);
  return manad >= 7 ? ar : ar - 1;
};

/** Datumet en punkt ska vara klar, i ett bestämt verksamhetsår. */
export function forfallodag(punkt, ar = verksamhetsar()) {
  // Månader från juli och framåt ligger i verksamhetsårets första
  // kalenderår, månader till och med juni i nästa.
  const kalenderar = punkt.manad >= 7 ? ar : ar + 1;
  const sista = new Date(Date.UTC(kalenderar, punkt.manad, 0)).getUTCDate();
  const dag = Math.min(punkt.dag || sista, sista);
  return `${kalenderar}-${String(punkt.manad).padStart(2, '0')}-${String(dag).padStart(2, '0')}`;
}

const dagarMellan = (a, b) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * Hjulet för ett verksamhetsår.
 *
 * Varje punkt får sitt datum, sin status och sitt läge. Läget är det som
 * gör listan läsbar: `forsenad` och `snart` är de enda två som kräver
 * något av någon i dag.
 */
export function hjulet(ar = verksamhetsar(), dag = idag()) {
  const punkter = alla('SELECT * FROM arshjulspunkt WHERE aktiv=1 ORDER BY manad, ordning, id');
  const atgarder = Object.fromEntries(
    alla(`SELECT a.*, m.namn AS klar_av FROM arshjulsatgard a
          LEFT JOIN medlem m ON m.id = a.klar_av_id WHERE a.ar=?`, ar)
      .map((a) => [a.punkt_id, a])
  );
  return punkter.map((p) => {
    const atgard = atgarder[p.id] || null;
    // En uttrycklig kvittering vinner över härledningen: den som bockat
    // av eller hoppat över har sagt något systemet inte kan veta.
    const bevis = atgard ? null : harled(p.nyckel, ar);
    const status = atgard?.status || (bevis ? 'klar' : 'vantar');
    const forfaller = forfallodag(p, ar);
    const kvar = dagarMellan(dag, forfaller);
    const avslutad = status === 'klar' || status === 'hoppad';
    return {
      ...p,
      aktiv: !!p.aktiv,
      egen: !!p.egen,
      ar,
      forfaller,
      dagar_kvar: kvar,
      status,
      atgard_id: atgard?.id ?? null,
      anteckning: atgard?.anteckning ?? null,
      klar_tid: atgard?.klar_tid ?? null,
      klar_av: atgard?.klar_av ?? null,
      // Systemet läste det ur databasen i stället för att någon bockade
      // av. `bevis` säger vad som räknades, så att påståendet går att
      // granska i stället för att bara tros.
      harledd: !!bevis,
      bevis: bevis || null,
      forsenad: !avslutad && kvar < 0,
      snart: !avslutad && kvar >= 0 && kvar <= p.forvarning_dagar,
      avslutad,
    };
  });
}

/** Sammanfattningen: vad som brinner, vad som närmar sig, hur långt året gått. */
export function lagetFor(ar = verksamhetsar(), dag = idag()) {
  const rader = hjulet(ar, dag);
  return {
    ar,
    beteckning: `${ar}/${String(ar + 1).slice(2)}`,
    antal: rader.length,
    klara: rader.filter((r) => r.status === 'klar').length,
    harledda: rader.filter((r) => r.harledd).length,
    hoppade: rader.filter((r) => r.status === 'hoppad').length,
    forsenade: rader.filter((r) => r.forsenad).length,
    snart: rader.filter((r) => r.snart).length,
  };
}

/**
 * Punkter systemet kan svara på själv.
 *
 * Utan det här möter den som öppnar hjulet första gången nio röda rader
 * för saker som redan är gjorda: budgeten ÄR lagd, avgifterna ÄR
 * debiterade, årsmötet ÄR hållet. Ett verktyg som anklagar en för arbete
 * man utfört lär en att strunta i dess varningar, och då är hela hjulet
 * förlorat.
 *
 * Varje härledning returnerar en mening som säger VAD som räknades, inte
 * bara att den är klar. "Klar" utan belägg är ett påstående man inte kan
 * granska – och den som ska lita på hjulet måste kunna se varför det
 * tycker som det gör.
 *
 * En uttrycklig kvittering vinner alltid: den som bockat av eller hoppat
 * över en punkt har sagt något systemet inte kan veta.
 */
const HARLEDNING = {
  verksamhetsar: (ar) => {
    const b = en(`SELECT beteckning FROM budget
                  WHERE status='faststalld' AND fran <= ? AND till >= ?
                  ORDER BY fran DESC LIMIT 1`, `${ar}-12-31`, `${ar}-07-01`);
    return b && `Budget ${b.beteckning} är fastställd.`;
  },
  taxa: (ar, sasong) => {
    const n = en('SELECT count(*) AS n FROM avgiftstaxa WHERE sasong=?', sasong).n;
    return n && `${n} ${n === 1 ? 'taxa är lagd' : 'taxor är lagda'} för ${sasong}.`;
  },
  debitera: (ar, sasong) => {
    const n = en('SELECT count(*) AS n FROM medlemsavgift WHERE sasong=?', sasong).n;
    return n && `${n} avgifter är debiterade för ${sasong}.`;
  },
  paminnelse: (ar, sasong) => {
    const r = en(`SELECT count(*) AS n FROM medlemsavgift
                  WHERE sasong=? AND paminnelser > 0`, sasong);
    const kvar = en(`SELECT count(*) AS n FROM medlemsavgift
                     WHERE sasong=? AND status='obetald' AND paminnelser = 0`, sasong);
    // Påminnelsen är klar först när ingen obetald står opåmind. Att
    // skicka till halva listan är inte att ha påmint.
    return r.n && !kvar.n && `${r.n} påminnelser är utskickade för ${sasong}.`;
  },
  arsmoteskallelse: (ar) => {
    const m = en(`SELECT titel, kallelse_tid FROM mote
                  WHERE slag='arsmote' AND datum >= ? AND datum <= ? AND kallelse_tid IS NOT NULL
                  ORDER BY datum LIMIT 1`, `${ar}-07-01`, `${ar + 1}-06-30`);
    return m && `Kallelsen till ${m.titel} gick ut ${String(m.kallelse_tid).slice(0, 10)}.`;
  },
  arsmote: (ar) => {
    const m = en(`SELECT titel, datum, status FROM mote
                  WHERE slag='arsmote' AND datum >= ? AND datum <= ?
                    AND status IN ('genomfort','justerat')
                  ORDER BY datum DESC LIMIT 1`, `${ar}-07-01`, `${ar + 1}-06-30`);
    return m && `${m.titel} hölls ${m.datum}${m.status === 'justerat' ? ' och protokollet är justerat' : ''}.`;
  },
  bemanning: (ar) => {
    // Vinterns pass: december till mars.
    const n = en(`SELECT count(*) AS n FROM pass
                  WHERE publicerad=1 AND datum >= ? AND datum <= ?`,
    `${ar}-12-01`, `${ar + 1}-03-31`).n;
    return n >= 20 && `${n} pass är publicerade för vintern.`;
  },
  traningsstart: (ar) => {
    const n = en(`SELECT count(*) AS n FROM traningstillfalle
                  WHERE datum >= ? AND datum <= ?`, `${ar}-08-01`, `${ar}-12-31`).n;
    return n && `${n} träningstillfällen är inlagda för hösten.`;
  },
};

/** Vad systemet själv kan se om en punkt. Tyst när det inte vet. */
function harled(nyckel, ar) {
  const fn = HARLEDNING[nyckel];
  if (!fn) return null;
  const sasong = `${ar}/${String(ar + 1).slice(2)}`;
  try {
    const bevis = fn(ar, sasong);
    return bevis ? String(bevis) : null;
  } catch {
    // En härledning som faller får aldrig ta hjulet med sig. Punkten
    // visas då som vanligt och någon får bocka av den för hand.
    return null;
  }
}

const punkten = (id) => {
  const p = en('SELECT * FROM arshjulspunkt WHERE id=?', heltal(id));
  if (!p) throw fel(404, 'Punkten finns inte');
  return p;
};

/** Åtgärdsraden för en punkt och ett år, skapad vid behov. */
function atgarden(punkt_id, ar) {
  const f = en('SELECT * FROM arshjulsatgard WHERE punkt_id=? AND ar=?', punkt_id, ar);
  if (f) return f;
  const id = spara('arshjulsatgard', { punkt_id, ar, status: 'vantar' });
  return en('SELECT * FROM arshjulsatgard WHERE id=?', id);
}

/** Får medlemmen kvittera punkten? Den som äger arbetet, eller en ansvarig. */
const farKvittera = (medlem, punkt) =>
  medlem?.roll === 'admin'
  || (punkt.behorighet ? far(medlem, punkt.behorighet) : false)
  || (medlem?.uppdrag || []).map((u) => u.slag ?? u).includes(punkt.ansvar)
  || far(medlem, 'behorighetsstyrning');

export const rutter = [
  /**
   * Hela hjulet, och vad som gäller just nu.
   *
   * Alla medlemmar får läsa det. Ett årshjul som bara ordföranden ser är
   * ett årshjul som bara ordföranden gör något åt, och hela poängen är
   * att arbetet ska gå att ta över.
   */
  rutt('GET', '/api/arshjul', 'medlem', ({ res, fraga, medlem }) => {
    const ar = heltal(fraga.get('ar')) ?? verksamhetsar();
    const rader = hjulet(ar).map((r) => ({ ...r, far_kvittera: farKvittera(medlem, r) }));
    svar(res, 200, {
      ar,
      lage: lagetFor(ar),
      punkter: rader,
      // Det som kräver något i dag, i den ordning det brinner.
      nu: rader.filter((r) => r.forsenad || r.snart)
        .sort((a, b) => a.dagar_kvar - b.dagar_kvar),
      statusnamn: STATUSNAMN,
      mitt: rader.filter((r) => r.far_kvittera && !r.avslutad).length,
    });
  }),

  /** Kvittera, påbörja eller hoppa över en punkt. */
  rutt('PUT', '/api/arshjul/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    const p = punkten(param.id);
    if (!farKvittera(medlem, p))
      throw fel(403, `Den punkten hör till ${p.ansvar || 'någon annan'}.`);
    const ar = heltal(kropp.ar) ?? verksamhetsar();
    const status = ettAv(kropp.status, STATUSAR, 'Status') || 'klar';
    if (status === 'hoppad' && !txt(kropp.anteckning))
      throw fel(400,
        'Skriv varför punkten hoppas över. En överhoppad punkt utan skäl ser nästa år ut som en glömska.');
    const a = atgarden(p.id, ar);
    uppdatera('arshjulsatgard', a.id, {
      status,
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 500),
      klar_tid: status === 'klar' || status === 'hoppad' ? nu() : null,
      klar_av_id: status === 'klar' || status === 'hoppad' ? medlem.id : null,
    });
    svar(res, 200, { punkter: hjulet(ar), lage: lagetFor(ar) });
  }),

  // ---- mallen ----
  rutt('POST', '/api/arshjul', '@behorighetsstyrning', ({ res, kropp }) => {
    const nyckel = (txt(kropp.nyckel, 40) || `egen-${Date.now()}`).toLowerCase();
    if (en('SELECT id FROM arshjulspunkt WHERE nyckel=?', nyckel))
      throw fel(409, 'Den nyckeln finns redan.');
    const manad = heltal(kropp.manad);
    if (!manad || manad < 1 || manad > 12) throw fel(400, 'Månad 1–12 krävs.');
    const id = spara('arshjulspunkt', {
      nyckel,
      rubrik: kravTxt(kropp.rubrik, 'Rubrik', 120),
      beskrivning: txt(kropp.beskrivning, 500),
      manad,
      dag: heltal(kropp.dag) ?? null,
      ansvar: txt(kropp.ansvar, 40) ?? null,
      behorighet: txt(kropp.behorighet, 40) ?? null,
      sida: txt(kropp.sida, 80) ?? null,
      forvarning_dagar: heltal(kropp.forvarning_dagar) ?? 30,
      ordning: heltal(kropp.ordning) ?? 999,
      egen: 1,
    });
    svar(res, 201, { punkter: hjulet(), ny: id });
  }),

  rutt('PUT', '/api/arshjul/punkter/:id', '@behorighetsstyrning', ({ res, param, kropp }) => {
    const p = punkten(param.id);
    const manad = kropp.manad === undefined ? undefined : heltal(kropp.manad);
    if (manad !== undefined && (!manad || manad < 1 || manad > 12))
      throw fel(400, 'Månad 1–12 krävs.');
    uppdatera('arshjulspunkt', p.id, {
      rubrik: kropp.rubrik === undefined ? undefined : kravTxt(kropp.rubrik, 'Rubrik', 120),
      beskrivning: kropp.beskrivning === undefined ? undefined : txt(kropp.beskrivning, 500),
      manad,
      dag: kropp.dag === undefined ? undefined : (heltal(kropp.dag) ?? null),
      ansvar: kropp.ansvar === undefined ? undefined : (txt(kropp.ansvar, 40) ?? null),
      sida: kropp.sida === undefined ? undefined : (txt(kropp.sida, 80) ?? null),
      forvarning_dagar: kropp.forvarning_dagar === undefined
        ? undefined : (heltal(kropp.forvarning_dagar) ?? 30),
      aktiv: kropp.aktiv === undefined ? undefined : (kropp.aktiv ? 1 : 0),
    });
    svar(res, 200, { punkter: hjulet(), lage: lagetFor() });
  }),

  /**
   * Mallens punkter stängs av, de tas inte bort.
   *
   * Klubben som inte har snökanoner ska slippa en evig röd rad – men den
   * som slår på snöläggningen om tre år ska hitta punkten igen i stället
   * för att uppfinna den på nytt.
   */
  rutt('DELETE', '/api/arshjul/punkter/:id', '@behorighetsstyrning', ({ res, param }) => {
    const p = punkten(param.id);
    if (!p.egen) {
      uppdatera('arshjulspunkt', p.id, { aktiv: 0 });
      return svar(res, 200, {
        avstangd: true,
        meddelande: 'Punkten hör till mallen och stängdes av i stället för att tas bort.',
        punkter: hjulet(),
      });
    }
    kor('DELETE FROM arshjulspunkt WHERE id=?', p.id);
    svar(res, 200, { borttagen: true, punkter: hjulet() });
  }),
];
