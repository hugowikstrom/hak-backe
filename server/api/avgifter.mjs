// Medlemsavgifter: vem ska betala, vem har betalat, och vem har glömt.
//
// Tabellen `medlemsavgift` har funnits sedan början och fylldes aldrig.
// Följden var den vanligaste vinterrutinen i en liten förening: kassören
// sitter med ett kalkylark i januari och bockar av femtionio namn mot
// kontoutdraget, mejlar påminnelser till dem hon kommer ihåg, och i mars
// vet ingen säkert vilka som är medlemmar.
//
// Tre begrepp hålls isär, och det är hela modulens poäng:
//
//   taxa     — beslutet. "Aktiv medlem 400 kr, ungdom under 20 år 250 kr."
//   avgift   — fordran på en bestämd person för en bestämd säsong.
//   betalning— verifikationen i bokföringen.
//
// Att räkna fram beloppet ur taxan vid varje visning hade varit enklare
// och fel: en höjning i mars hade då ändrat vad någon redan betalat i
// januari. Avgiften bär sitt eget belopp och sin egen förfallodag.
import { alla, en, kor, spara, transaktion, uppdatera } from '../db.mjs';
import { bokforForsaljning, INTAKTSKONTON, likadanBokford, revidera } from '../bokforing.mjs';
import { skicka, lank } from '../epost.mjs';
import { kronor } from '../pengar.mjs';
import { datum, ettAv, fel, heltal, kravTxt, num, rutt, svar, txt } from '../http.mjs';
import { idag, nu } from '../tid.mjs';

export const KATEGORIER = ['aktiv', 'stod', 'familj', 'heders', 'ledare', 'provapa'];
export const KATEGORINAMN = {
  aktiv: 'Aktiv', stod: 'Stödmedlem', familj: 'Familjemedlem',
  heders: 'Hedersmedlem', ledare: 'Ledare', provapa: 'Prova på',
};
/**
 * Konton som inte är människor.
 *
 * Provinloggningens konton och föreningens funktionskonton ("Ordförande",
 * "Kassör") är aktiva rader i medlemstabellen men ingen som betalar
 * avgift. De hoppas över helt och räknas inte ens som "saknar taxa" – en
 * lista över glömda medlemmar tappar sitt värde om den alltid innehåller
 * fem systemkonton.
 */
export const EJ_MEDLEM = ['system', 'funktion'];
export const STATUSAR = ['obetald', 'betald', 'eftergiven'];

/**
 * Säsongsbeteckningen för en dag.
 *
 * Juli bryter året: 1 januari 2027 hör till säsongen 2026/27, mitt i
 * vintern. Räknas den ur kalenderåret byter säsongen namn vid nyår, och
 * då hamnar halva indrivningen under en beteckning som ingen debiterat.
 *
 * Regeln bor här och skickas till klienten, så att server och gränssnitt
 * inte kan räkna olika.
 */
export const sasongNu = (d = idag()) => {
  const [ar, manad] = String(d).split('-').map(Number);
  const start = manad >= 7 ? ar : ar - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
};
const BETALSATT = ['swish', 'kort', 'kontant', 'faktura'];

/** Åldern på ett bestämt datum. Null när födelsedatum saknas. */
export function alderVid(fodelsedatum, pa) {
  if (!fodelsedatum) return null;
  const [fy, fm, fd] = String(fodelsedatum).split('-').map(Number);
  const [py, pm, pd] = String(pa).split('-').map(Number);
  if (!fy || !py) return null;
  let a = py - fy;
  if (pm < fm || (pm === fm && pd < fd)) a -= 1;
  return a;
}

/**
 * Taxan som gäller för en medlem.
 *
 * Den smalaste matchningen vinner: en ungdomstaxa med `max_alder` 20 går
 * före kategorins allmänna taxa. Finns ingen taxa alls för kategorin blir
 * medlemmen inte debiterad – och det rapporteras, för en medlem som tyst
 * försvinner ur debiteringen är en medlem som gratis blir medlem.
 */
export function taxaFor(medlem, taxor, pa) {
  const mina = taxor.filter((t) => t.kategori === medlem.kategori);
  const alder = alderVid(medlem.fodelsedatum, pa);
  const passar = mina.filter((t) => t.max_alder == null || (alder != null && alder < t.max_alder));
  // Lägsta max_alder först: den mest specifika regeln.
  passar.sort((a, b) => (a.max_alder ?? 999) - (b.max_alder ?? 999));
  return passar[0] || null;
}

const RAD = `SELECT a.*, m.namn, m.medlemsnummer, m.epost, m.kategori, m.aktiv AS medlem_aktiv,
                    m.malsman_epost, m.fodelsedatum
             FROM medlemsavgift a JOIN medlem m ON m.id = a.medlem_id`;

const berika = (a) => ({
  ...a,
  belopp: kronor(a.belopp_ore),
  medlem_aktiv: !!a.medlem_aktiv,
  // Försenat räknas ur datumet vid läsning. En status som ändrar sig själv
  // på natten är svår att lita på när någon frågar varför medlemskapet
  // upphörde.
  forsenad: a.status === 'obetald' && !!a.forfallodag && a.forfallodag < idag(),
  // Brevet går till målsmannen när medlemmen är ett barn utan egen adress.
  // En påminnelse till en nioåring kommer aldrig fram.
  epost_till: a.epost || a.malsman_epost || null,
});

export const avgifterna = ({ sasong, status, medlem_id } = {}) => {
  const villkor = [];
  const varden = [];
  if (sasong) { villkor.push('a.sasong=?'); varden.push(sasong); }
  if (status) { villkor.push('a.status=?'); varden.push(status); }
  if (medlem_id) { villkor.push('a.medlem_id=?'); varden.push(medlem_id); }
  return alla(
    `${RAD}${villkor.length ? ` WHERE ${villkor.join(' AND ')}` : ''} ORDER BY m.namn`,
    ...varden
  ).map(berika);
};

export const sasongerna = () =>
  alla('SELECT DISTINCT sasong FROM medlemsavgift UNION SELECT DISTINCT sasong FROM avgiftstaxa ORDER BY sasong DESC')
    .map((r) => r.sasong);

/**
 * Säsongen sidan ska landa på.
 *
 * Den senaste som faktiskt är DEBITERAD, inte den senaste som finns. En
 * taxa för nästa år läggs på vårens årsmöte och skapar en säsong långt
 * innan någon ska betala något – landade sidan där mötte kassören en tom
 * lista mitt i indrivningen.
 */
export const standardsasong = () =>
  en('SELECT sasong FROM medlemsavgift ORDER BY sasong DESC LIMIT 1')?.sasong
  ?? sasongerna()[0]
  ?? null;

export const taxorna = (sasong) =>
  alla(
    `SELECT * FROM avgiftstaxa${sasong ? ' WHERE sasong=?' : ''} ORDER BY sasong DESC, kategori, (max_alder IS NULL), max_alder`,
    ...(sasong ? [sasong] : [])
  ).map((t) => ({ ...t, belopp: kronor(t.belopp_ore) }));

/** Sammanställningen kassören faktiskt läser. */
export function lagetFor(sasong) {
  const rader = avgifterna({ sasong });
  const summa = (f) => rader.filter(f).reduce((a, r) => a + r.belopp_ore, 0);
  const obetalda = rader.filter((r) => r.status === 'obetald');
  return {
    antal: rader.length,
    betalda: rader.filter((r) => r.status === 'betald').length,
    obetalda: obetalda.length,
    eftergivna: rader.filter((r) => r.status === 'eftergiven').length,
    forsenade: rader.filter((r) => r.forsenad).length,
    // Den som aldrig fått ett brev är inte en indrivningsfråga utan en
    // utskicksfråga, och skillnaden avgör vad man gör härnäst.
    opaminda: obetalda.filter((r) => !r.paminnelser).length,
    utan_epost: obetalda.filter((r) => !r.epost_till).length,
    debiterat_ore: summa(() => true),
    betalt_ore: summa((r) => r.status === 'betald'),
    utestaende_ore: summa((r) => r.status === 'obetald'),
    debiterat: kronor(summa(() => true)),
    betalt: kronor(summa((r) => r.status === 'betald')),
    utestaende: kronor(summa((r) => r.status === 'obetald')),
  };
}

const avgiftsrad = (id) => {
  const a = en(`${RAD} WHERE a.id=?`, id);
  if (!a) throw fel(404, 'Avgiften finns inte');
  return berika(a);
};

export const rutter = [
  rutt('GET', '/api/avgifter', '@ekonomi_las', ({ res, fraga }) => {
    const sasong = txt(fraga.get('sasong'), 20) || standardsasong();
    svar(res, 200, {
      sasong,
      sasonger: sasongerna(),
      sasong_nu: sasongNu(),
      avgifter: sasong ? avgifterna({ sasong, status: fraga.get('status') || undefined }) : [],
      taxor: taxorna(sasong),
      lage: sasong ? lagetFor(sasong) : null,
      kategorinamn: KATEGORINAMN,
    });
  }),

  // ---- taxan ----
  rutt('POST', '/api/avgifter/taxa', '@ekonomi', ({ res, kropp }) => {
    const sasong = kravTxt(kropp.sasong, 'Säsong', 20);
    const kategori = ettAv(kropp.kategori, KATEGORIER, 'Kategori')
      || (() => { throw fel(400, 'Kategori krävs'); })();
    const max_alder = heltal(kropp.max_alder) ?? null;
    if (en('SELECT id FROM avgiftstaxa WHERE sasong=? AND kategori=? AND max_alder IS ?',
      sasong, kategori, max_alder))
      throw fel(409, 'Den taxan finns redan för säsongen.');
    const belopp = heltal(kropp.belopp_ore) ?? 0;
    if (belopp < 0) throw fel(400, 'En avgift är inte negativ.');
    const id = spara('avgiftstaxa', {
      sasong, kategori, max_alder,
      benamning: txt(kropp.benamning, 80),
      belopp_ore: belopp,
      forfallodag: datum(kropp.forfallodag, 'Förfallodag') ?? null,
      beslut_id: heltal(kropp.beslut_id) ?? null,
    });
    svar(res, 201, { taxor: taxorna(sasong), ny: id });
  }),

  rutt('PUT', '/api/avgifter/taxa/:id', '@ekonomi', ({ res, param, kropp }) => {
    const t = en('SELECT * FROM avgiftstaxa WHERE id=?', param.id);
    if (!t) throw fel(404, 'Taxan finns inte');
    const belopp = kropp.belopp_ore === undefined ? undefined : (heltal(kropp.belopp_ore) ?? 0);
    if (belopp !== undefined && belopp < 0) throw fel(400, 'En avgift är inte negativ.');
    uppdatera('avgiftstaxa', t.id, {
      benamning: kropp.benamning === undefined ? undefined : txt(kropp.benamning, 80),
      belopp_ore: belopp,
      forfallodag: kropp.forfallodag === undefined ? undefined : (datum(kropp.forfallodag, 'Förfallodag') ?? null),
      beslut_id: kropp.beslut_id === undefined ? undefined : (heltal(kropp.beslut_id) ?? null),
    });
    svar(res, 200, { taxor: taxorna(t.sasong) });
  }),

  rutt('DELETE', '/api/avgifter/taxa/:id', '@ekonomi', ({ res, param }) => {
    const t = en('SELECT * FROM avgiftstaxa WHERE id=?', param.id);
    if (!t) throw fel(404, 'Taxan finns inte');
    kor('DELETE FROM avgiftstaxa WHERE id=?', t.id);
    svar(res, 200, { taxor: taxorna(t.sasong) });
  }),

  /**
   * Debiteringen: skapa fordringarna för säsongen.
   *
   * Körs om utan att skada något – en medlem som redan har en avgift för
   * säsongen hoppas över, och raden som finns rörs inte. Det är avsiktligt:
   * man lägger till nya medlemmar under säsongen genom att köra om, och
   * den som redan betalat ska inte få sitt belopp omskrivet.
   *
   * `torrkor` (standard) visar vad som skulle hända. En knapp som
   * debiterar femtionio personer utan att först säga hur många och hur
   * mycket är en knapp ingen vågar trycka på.
   */
  rutt('POST', '/api/avgifter/debitera', '@ekonomi', ({ res, kropp, medlem }) => {
    const sasong = kravTxt(kropp.sasong, 'Säsong', 20);
    const pa = datum(kropp.pa) || idag();
    const taxor = alla('SELECT * FROM avgiftstaxa WHERE sasong=?', sasong);
    if (!taxor.length)
      throw fel(400, `Ingen taxa för ${sasong}. Lägg taxan först – annars vet ingen vad som ska betalas.`);

    const medlemmar = alla(
      `SELECT * FROM medlem WHERE aktiv=1 AND kategori NOT IN (${EJ_MEDLEM.map(() => '?').join(',')})
       ORDER BY namn`, ...EJ_MEDLEM);
    const nya = [];
    const fanns = [];
    const utan = [];
    for (const m of medlemmar) {
      if (en('SELECT id FROM medlemsavgift WHERE medlem_id=? AND sasong=?', m.id, sasong)) {
        fanns.push({ medlem_id: m.id, namn: m.namn });
        continue;
      }
      const t = taxaFor(m, taxor, pa);
      if (!t) { utan.push({ medlem_id: m.id, namn: m.namn, kategori: m.kategori }); continue; }
      nya.push({
        medlem_id: m.id, namn: m.namn, kategori: m.kategori,
        belopp_ore: t.belopp_ore, belopp: kronor(t.belopp_ore),
        forfallodag: t.forfallodag,
      });
    }

    const summa = nya.reduce((a, n) => a + n.belopp_ore, 0);
    if (kropp.torrkor !== false)
      return svar(res, 200, {
        sasong, skrivet: false, nya, fanns: fanns.length, utan_taxa: utan,
        summa_ore: summa, summa: kronor(summa),
      });

    transaktion(() => {
      for (const n of nya)
        spara('medlemsavgift', {
          medlem_id: n.medlem_id, sasong, belopp_ore: n.belopp_ore,
          status: n.belopp_ore === 0 ? 'eftergiven' : 'obetald',
          forfallodag: n.forfallodag ?? null,
          anteckning: n.belopp_ore === 0 ? 'Avgiftsfri enligt taxan' : null,
        });
    });
    revidera({ medlem, handelse: 'debiterade medlemsavgifter', objekt: sasong,
      detalj: { antal: nya.length, summa_ore: summa } });
    svar(res, 201, {
      sasong, skrivet: true, antal: nya.length, fanns: fanns.length, utan_taxa: utan,
      summa_ore: summa, summa: kronor(summa), lage: lagetFor(sasong),
    });
  }),

  /**
   * Betalningen.
   *
   * Bokförs i samma veva. Dubbelbokning hindras av att fordran är unik per
   * medlem och säsong och av att en betald avgift inte går att betala
   * igen – inte av den datum- och beloppsjämförelse som
   * `/api/bokforing/medlemsbetalning` använder. Den jämförelsen är rätt
   * där, eftersom en lös inbetalning inte har någon fordran att hänga på,
   * men fel här: en medlem som betalar två säsonger samma dag betalar två
   * gånger samma belopp, och det är inte ett misstag utan en ikappbetalning.
   *
   * `likadanBokford` används därför bara som varning, inte som spärr.
   */
  rutt('POST', '/api/avgifter/:id/betald', '@ekonomi', ({ res, param, kropp, medlem }) => {
    const a = avgiftsrad(param.id);
    if (a.status === 'betald') throw fel(409, `${a.namn} har redan betalat.`);
    const dag = datum(kropp.datum, 'Datum') || idag();
    const belopp = heltal(kropp.belopp_ore) ?? a.belopp_ore;
    if (belopp <= 0) throw fel(400, 'Beloppet måste vara större än noll.');
    const betalsatt = ettAv(kropp.betalsatt, BETALSATT, 'Betalsätt') || 'swish';

    const redan = likadanBokford('medlemsavgift', a.medlem_id, dag, belopp);

    const v = bokforForsaljning({
      serie: 'M', datum: dag,
      beskrivning: `Medlemsavgift ${a.sasong} ${a.namn}`,
      motpart: a.namn,
      belopp_ore: belopp,
      intaktskonto: txt(kropp.konto, 10) || INTAKTSKONTON.medlemsavgift,
      momssats: num(kropp.momssats) ?? 0,
      betalmedel: betalsatt,
      referens_slag: 'medlemsavgift',
      referens_id: a.medlem_id,
      av: medlem,
    });
    uppdatera('medlemsavgift', a.id, {
      status: 'betald', betald_tid: nu(), betalsatt,
      verifikation_id: v.id,
      belopp_ore: belopp,
    });
    svar(res, 200, {
      avgift: avgiftsrad(a.id),
      verifikation: v,
      lage: lagetFor(a.sasong),
      // Inte ett fel, men värt att nämna: samma person, samma dag, samma
      // belopp har bokförts förut. Oftast en ikappbetalning för ett annat
      // år – ibland en inbetalning som registrerats två gånger.
      varning: redan
        ? `${a.namn} har en till inbetalning på ${kronor(belopp)} den ${dag} `
          + `(${redan.serie}${redan.nummer}). Kontrollera att båda är riktiga.`
        : null,
    });
  }),

  /**
   * Eftergift, ångrad betalning och anteckningar.
   *
   * Att ÅNGRA en betalning bokför inte tillbaka något. Verifikationen står
   * kvar och rättas i bokföringen om den var fel – ett klick i matrikeln
   * ska inte kunna radera en bokförd intäkt.
   */
  rutt('PUT', '/api/avgifter/:id', '@ekonomi', ({ res, param, kropp }) => {
    const a = avgiftsrad(param.id);
    const status = ettAv(kropp.status, STATUSAR, 'Status');
    if (status === 'betald' && a.status !== 'betald')
      throw fel(400, 'Markera betalning via knappen Betald, så att den också bokförs.');
    if (a.status === 'betald' && status && status !== 'betald' && a.verifikation_id)
      throw fel(409,
        'Betalningen är bokförd. Rätta verifikationen i bokföringen först – en bokförd intäkt '
        + 'tas inte bort härifrån.');
    uppdatera('medlemsavgift', a.id, {
      status: status ?? undefined,
      belopp_ore: kropp.belopp_ore === undefined ? undefined : Math.max(0, heltal(kropp.belopp_ore) ?? 0),
      forfallodag: kropp.forfallodag === undefined ? undefined : (datum(kropp.forfallodag, 'Förfallodag') ?? null),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 500),
      betald_tid: status === 'eftergiven' ? null : undefined,
    });
    svar(res, 200, { avgift: avgiftsrad(a.id), lage: lagetFor(a.sasong) });
  }),

  rutt('DELETE', '/api/avgifter/:id', '@ekonomi', ({ res, param }) => {
    const a = avgiftsrad(param.id);
    if (a.verifikation_id)
      throw fel(409, 'Avgiften är bokförd och tas inte bort. Rätta verifikationen i bokföringen.');
    kor('DELETE FROM medlemsavgift WHERE id=?', a.id);
    svar(res, 200, { borttagen: true, lage: lagetFor(a.sasong) });
  }),

  /**
   * Påminnelsen.
   *
   * Går bara till obetalda med en adress, och räknar sig själv. Den som
   * redan fått tre brev får inte ett fjärde i samma veva: `max_paminnelser`
   * är en spärr och inte en inställning man behöver ändra.
   *
   * Brevet till ett barn går till målsmannen. En påminnelse till en
   * nioåring kommer aldrig fram, och det är inte barnets skuld.
   */
  rutt('POST', '/api/avgifter/paminnelse', '@ekonomi', async ({ res, kropp, medlem }) => {
    const sasong = kravTxt(kropp.sasong, 'Säsong', 20);
    const tak = heltal(kropp.max_paminnelser) ?? 3;
    const bara_forsenade = kropp.bara_forsenade !== false;
    const mottagare = avgifterna({ sasong, status: 'obetald' })
      .filter((a) => a.epost_till)
      .filter((a) => a.paminnelser < tak)
      .filter((a) => (bara_forsenade ? a.forsenad : true))
      .filter((a) => !heltal(kropp.medlem_id) || a.medlem_id === heltal(kropp.medlem_id));

    if (!mottagare.length)
      return svar(res, 200, {
        antal: 0, skickade: 0,
        skal: bara_forsenade
          ? 'Ingen obetald avgift har passerat sin förfallodag ännu.'
          : 'Ingen obetald avgift med e-postadress kvar att påminna.',
        lage: lagetFor(sasong),
      });

    const resultat = [];
    for (const a of mottagare) {
      const r = await skicka({
        till: a.epost_till,
        amne: `[HAK] Medlemsavgift ${a.sasong}${a.forsenad ? ' – påminnelse' : ''}`,
        text: brevAvgift(a),
        slag: 'medlemsavgift',
      });
      if (r.skickad)
        uppdatera('medlemsavgift', a.id, {
          paminnelser: (a.paminnelser || 0) + 1, paminnelse_tid: nu(),
        });
      resultat.push({ medlem_id: a.medlem_id, namn: a.namn, ...r });
    }
    revidera({ medlem, handelse: 'skickade avgiftspåminnelser', objekt: sasong,
      detalj: { antal: resultat.filter((r) => r.skickad).length } });
    svar(res, 200, {
      antal: resultat.length,
      skickade: resultat.filter((r) => r.skickad).length,
      resultat,
      lage: lagetFor(sasong),
    });
  }),

  /** Medlemmens egen avgift. Alla ska kunna se om de betalat. */
  rutt('GET', '/api/avgifter/mina', 'medlem', ({ res, medlem }) =>
    svar(res, 200, { avgifter: avgifterna({ medlem_id: medlem.id }) })),
];

/** Brevet. Kort, med beloppet, förfallodagen och hur man betalar. */
export function brevAvgift(a) {
  const rader = [
    `Hej ${a.namn.split(' ')[0]},`,
    '',
    a.forsenad
      ? `medlemsavgiften för ${a.sasong} skulle ha varit betald den ${a.forfallodag} och är inte registrerad ännu.`
      : `det här gäller medlemsavgiften för ${a.sasong}.`,
    '',
    `Belopp: ${a.belopp}`,
  ];
  if (a.forfallodag) rader.push(`Senast: ${a.forfallodag}`);
  rader.push(
    '',
    'Har du redan betalat kan brevet ha korsat inbetalningen – hör av dig så rättar vi det.',
    '',
    `Dina uppgifter: ${lank('/mina')}`,
    '',
    'Härnösands Alpina Klubb'
  );
  return rader.join('\n');
}
