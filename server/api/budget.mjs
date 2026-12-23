// Budget och utfall: ligger vi i fas?
//
// Det är frågan kassören får på varje styrelsemöte, och den som ingen
// kunde svara på. Bokföringen visste vad som hänt men inte vad som var
// tänkt, och "vi har 180 000 kr på kontot" är en siffra utan innebörd —
// den kan betyda att året går strålande eller att liftbesiktningen inte
// är betald ännu.
//
// Två saker gör jämförelsen användbar, och båda är med flit:
//
//   1. Posten hänger på ett BAS-KONTO och inte på en text. Samma konto i
//      budgeten och i verifikationsraden, så räknar differensen sig själv.
//      Matchning på rubriker hade krävt att någon stavade likadant i
//      mars och i november.
//
//   2. Utfallet jämförs mot ÅRETS GÅNG och inte bara mot helårssiffran.
//      Att liftintäkterna ligger på 31 % av budget säger ingenting i
//      november; att de ligger på 31 % när 58 % av året gått säger allt.
//      Säsongsvikten är rå — en rak linje genom året — och det är
//      avsiktligt: en förening som vet bättre lägger in sin egen fördelning
//      den dagen den behöver den, och till dess är en rak linje mycket
//      bättre än ingen referens.
//
// Som protokollet skiljer modulen på utkast och fastställt. Styrelsens
// arbetsmaterial är ett utkast; årsmötets beslut skrivs inte om. Vill man
// ändra lägger man en reviderad budget, och då syns båda — frågan "vad
// lovade vi medlemmarna i mars" går att svara på.
import { alla, en, kor, spara, transaktion, uppdatera } from '../db.mjs';
import { kontoplan, kontosaldon } from '../bokforing.mjs';
import { kronor } from '../pengar.mjs';
import { datum, ettAv, fel, heltal, kravTxt, rutt, svar, txt } from '../http.mjs';
import { idag, nu } from '../tid.mjs';

export const STATUSAR = ['utkast', 'faststalld', 'ersatt'];

/**
 * Utfallet på ett konto, tecknat så att det går att jämföra med en budget
 * som alltid är positiv.
 *
 * En intäkt bokförs i kredit och en kostnad i debet. Budgeten vet inget om
 * det – den säger "liftkort: 180 000" och "el: 40 000" – så utfallet vänds
 * hit och inte i vyn. Ett minustecken som uppstår i gränssnittet är ett
 * minustecken ingen kan förklara.
 */
const utfallet = (rad) =>
  rad.slag === 'intakt' ? rad.kredit_ore - rad.debet_ore : rad.debet_ore - rad.kredit_ore;

/** Hur stor del av budgetperioden som gått. 0 före, 1 efter. */
export function andelGangen(fran, till, nu_ = idag()) {
  const d = (x) => new Date(`${x}T00:00:00`).getTime();
  const start = d(fran);
  const slut = d(till);
  if (!(slut > start)) return 1;
  return Math.min(1, Math.max(0, (d(nu_) - start) / (slut - start)));
}

const RAD = `SELECT b.*,
  (SELECT namn FROM medlem WHERE id=b.faststalld_av_id) AS faststalld_av,
  (SELECT beteckning FROM rakenskapsar WHERE id=b.rakenskapsar_id) AS rakenskapsar`;

export const budgetarna = () =>
  alla(`${RAD}, (SELECT count(*) FROM budgetpost p WHERE p.budget_id=b.id) AS antal_poster
          FROM budget b ORDER BY b.fran DESC, b.id DESC`)
    .map((b) => ({ ...b, aktuell: b.fran <= idag() && b.till >= idag() }));

/**
 * En budget med poster, utfall och differens.
 *
 * Utfallet läses i ETT svep över perioden och slås sedan ihop per konto.
 * En fråga per post hade varit tjugo frågor mot verifikationsraderna varje
 * gång någon öppnade sidan.
 *
 * Konton som har utfall men saknar budgetpost tas med som egna rader. Det
 * är ofta där den intressanta avvikelsen finns: en kostnad ingen räknade
 * med syns inte om man bara listar det man budgeterat.
 */
export function budgeten(id) {
  const b = en(`${RAD} FROM budget b WHERE b.id=?`, id);
  if (!b) return null;

  const konton = Object.fromEntries(kontoplan().map((k) => [k.nummer, k]));
  const utfall = new Map();
  for (const rad of kontosaldon({ fran: b.fran, till: b.till })) {
    const slag = rad.slag || konton[rad.konto]?.slag;
    if (slag !== 'intakt' && slag !== 'kostnad') continue;
    utfall.set(rad.konto, { ...rad, slag, ore: utfallet({ ...rad, slag }) });
  }

  const poster = alla(
    'SELECT * FROM budgetpost WHERE budget_id=? ORDER BY ordning, konto', b.id
  ).map((p) => {
    const k = konton[p.konto];
    const u = utfall.get(p.konto)?.ore ?? 0;
    utfall.delete(p.konto);
    return berikaPost(p, k, u, b);
  });

  // Det som hänt utan att någon budgeterat det.
  const obudgeterat = [...utfall.values()]
    .filter((u) => u.ore !== 0)
    .map((u) => berikaPost(
      { id: null, budget_id: b.id, konto: u.konto, benamning: null, belopp_ore: 0 },
      konton[u.konto] || { nummer: u.konto, namn: u.namn, slag: u.slag },
      u.ore, b
    ));

  const alla_rader = [...poster, ...obudgeterat];
  const summa = (slag, falt) =>
    alla_rader.filter((r) => r.slag === slag).reduce((a, r) => a + (r[falt] || 0), 0);

  const bi = summa('intakt', 'belopp_ore');
  const bk = summa('kostnad', 'belopp_ore');
  const ui = summa('intakt', 'utfall_ore');
  const uk = summa('kostnad', 'utfall_ore');
  const andel = andelGangen(b.fran, b.till);

  return {
    ...b,
    aktuell: b.fran <= idag() && b.till >= idag(),
    poster,
    obudgeterat,
    andel_gangen: Math.round(andel * 1000) / 1000,
    summa: {
      budget_intakter_ore: bi, budget_kostnader_ore: bk, budget_resultat_ore: bi - bk,
      utfall_intakter_ore: ui, utfall_kostnader_ore: uk, utfall_resultat_ore: ui - uk,
      budget_intakter: kronor(bi), budget_kostnader: kronor(bk), budget_resultat: kronor(bi - bk),
      utfall_intakter: kronor(ui), utfall_kostnader: kronor(uk), utfall_resultat: kronor(ui - uk),
      // Resultatet mot budget är det tal en styrelse faktiskt frågar efter.
      avvikelse_ore: (ui - uk) - (bi - bk),
      avvikelse: kronor((ui - uk) - (bi - bk)),
    },
  };
}

function berikaPost(p, k, utfall_ore, b) {
  const slag = k?.slag || 'kostnad';
  const andel = andelGangen(b.fran, b.till);
  const forvantat = Math.round((p.belopp_ore || 0) * andel);
  // Differensen tecknas så att PLUS alltid är bra för föreningen: mer
  // intäkt än budgeterat, eller mindre kostnad. En vy där ett plus ibland
  // är bra och ibland dåligt tvingar läsaren att räkna om i huvudet varje
  // rad, och då läser ingen den.
  const diff = slag === 'intakt' ? utfall_ore - p.belopp_ore : p.belopp_ore - utfall_ore;
  return {
    ...p,
    namn: p.benamning || k?.namn || p.konto,
    kontonamn: k?.namn || null,
    slag,
    belopp: kronor(p.belopp_ore || 0),
    utfall_ore,
    utfall: kronor(utfall_ore),
    // Vad man borde ligga på om året gått rakt. Noll budget ger ingen
    // förväntan: en obudgeterad rad har inget att avvika från.
    forvantat_ore: p.belopp_ore ? forvantat : null,
    forvantat: p.belopp_ore ? kronor(forvantat) : null,
    differens_ore: diff,
    differens: kronor(diff),
    andel: p.belopp_ore ? Math.round((utfall_ore / p.belopp_ore) * 100) : null,
    // Flaggan som gör listan läsbar: ligger raden tydligt fel mot årets
    // gång? Tio procentenheter är trubbigt men stabilt, och det är bättre
    // än ett larm som går varje vecka.
    avviker: !!p.belopp_ore
      && Math.abs(utfall_ore - forvantat) > Math.max(p.belopp_ore * 0.1, 100000),
  };
}

const budgetrad = (id) => {
  const b = en('SELECT * FROM budget WHERE id=?', id);
  if (!b) throw fel(404, 'Budgeten finns inte');
  return b;
};

/** En fastställd budget skrivs inte om. Lägg en reviderad i stället. */
const kravUtkast = (b) => {
  if (b.status === 'faststalld')
    throw fel(409,
      'Budgeten är fastställd och ändras inte. Skapa en reviderad budget – då syns båda, '
      + 'och vad som lovades går fortfarande att läsa.');
  if (b.status === 'ersatt')
    throw fel(409, 'Budgeten är ersatt av en senare version.');
};

export const rutter = [
  rutt('GET', '/api/budget', '@ekonomi_las', ({ res }) =>
    svar(res, 200, { budgetar: budgetarna(), konton: kontoplan() })),

  rutt('GET', '/api/budget/:id', '@ekonomi_las', ({ res, param }) => {
    const b = budgeten(Number(param.id));
    if (!b) throw fel(404, 'Budgeten finns inte');
    svar(res, 200, { ...b, konton: kontoplan() });
  }),

  /**
   * Ny budget.
   *
   * `efter` kopierar en tidigare budget eller ett tidigare års UTFALL.
   * Det senare är det som faktiskt sparar en kväll: en förening som lägger
   * sin första budget sitter annars och skriver av fjolårets resultat rad
   * för rad ur bokföringen, och gör fel på hälften.
   */
  rutt('POST', '/api/budget', '@ekonomi', ({ res, kropp, medlem }) => {
    const fran = datum(kropp.fran, 'Från') || (() => { throw fel(400, 'Från krävs'); })();
    const till = datum(kropp.till, 'Till') || (() => { throw fel(400, 'Till krävs'); })();
    if (till <= fran) throw fel(400, 'Perioden slutar före den börjar.');
    const id = transaktion(() => {
      const nytt = spara('budget', {
        beteckning: kravTxt(kropp.beteckning, 'Beteckning', 40),
        fran, till,
        rakenskapsar_id: heltal(kropp.rakenskapsar_id) ?? null,
        ersatter_id: heltal(kropp.ersatter_id) ?? null,
        anteckning: txt(kropp.anteckning, 2000),
        skapad_av_id: medlem.id,
      });
      // Den reviderade budgeten tar över, och den gamla står kvar som
      // historik. Att ta bort den hade gjort frågan "vad lovade vi i mars"
      // obesvarbar, och det är just den frågan en revisor ställer.
      const gammal = heltal(kropp.ersatter_id) && en('SELECT * FROM budget WHERE id=?', kropp.ersatter_id);
      if (gammal) uppdatera('budget', gammal.id, { status: 'ersatt', uppdaterad: nu() });

      if (kropp.efter === 'budget' && heltal(kropp.efter_id)) {
        for (const p of alla('SELECT * FROM budgetpost WHERE budget_id=?', heltal(kropp.efter_id)))
          spara('budgetpost', {
            budget_id: nytt, konto: p.konto, benamning: p.benamning,
            belopp_ore: p.belopp_ore, ordning: p.ordning,
          });
      } else if (kropp.efter === 'utfall') {
        const fg = foregaende(fran);
        const f = datum(kropp.efter_fran) || fg.fran;
        const t = datum(kropp.efter_till) || fg.till;
        const konton = Object.fromEntries(kontoplan().map((k) => [k.nummer, k]));
        let i = 0;
        for (const rad of kontosaldon({ fran: f, till: t })) {
          const slag = rad.slag || konton[rad.konto]?.slag;
          if (slag !== 'intakt' && slag !== 'kostnad') continue;
          const ore = utfallet({ ...rad, slag });
          if (ore <= 0) continue;
          spara('budgetpost', {
            budget_id: nytt, konto: rad.konto, belopp_ore: ore, ordning: (i += 10),
            anteckning: `Utfall ${f} – ${t}`,
          });
        }
      }
      return nytt;
    });
    svar(res, 201, budgeten(id));
  }),

  rutt('PUT', '/api/budget/:id', '@ekonomi', ({ res, param, kropp }) => {
    const b = budgetrad(param.id);
    kravUtkast(b);
    uppdatera('budget', b.id, {
      beteckning: kropp.beteckning === undefined ? undefined : kravTxt(kropp.beteckning, 'Beteckning', 40),
      fran: kropp.fran === undefined ? undefined : datum(kropp.fran, 'Från'),
      till: kropp.till === undefined ? undefined : datum(kropp.till, 'Till'),
      rakenskapsar_id: kropp.rakenskapsar_id === undefined ? undefined : (heltal(kropp.rakenskapsar_id) ?? null),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 2000),
      uppdaterad: nu(),
    });
    svar(res, 200, budgeten(b.id));
  }),

  rutt('DELETE', '/api/budget/:id', '@ekonomi', ({ res, param }) => {
    const b = budgetrad(param.id);
    if (b.status === 'faststalld')
      throw fel(409, 'En fastställd budget tas inte bort. Den är årsmötets beslut.');
    kor('DELETE FROM budget WHERE id=?', b.id);
    svar(res, 200, { borttagen: true });
  }),

  /**
   * Fastställandet.
   *
   * Pekar på beslutet i protokollet när det finns. "Årsmötet fastställde
   * budgeten" blir då en länk och inte en vana – och den dag en revisor
   * frågar vilket möte det var finns svaret i raden.
   */
  rutt('POST', '/api/budget/:id/faststall', '@ekonomi', ({ res, param, kropp, medlem }) => {
    const b = budgetrad(param.id);
    if (b.status === 'faststalld') throw fel(409, 'Budgeten är redan fastställd.');
    if (b.status === 'ersatt') throw fel(409, 'Budgeten är ersatt av en senare version.');
    if (!en('SELECT 1 AS x FROM budgetpost WHERE budget_id=?', b.id))
      throw fel(400, 'En budget utan poster är ingen budget.');
    const beslut_id = heltal(kropp.beslut_id) ?? null;
    if (beslut_id && !en('SELECT id FROM beslut WHERE id=?', beslut_id))
      throw fel(404, 'Beslutet finns inte');
    uppdatera('budget', b.id, {
      status: 'faststalld', faststalld_tid: nu(), faststalld_av_id: medlem.id,
      beslut_id, uppdaterad: nu(),
    });
    svar(res, 200, budgeten(b.id));
  }),

  // ---- posterna ----
  rutt('POST', '/api/budget/:id/poster', '@ekonomi', ({ res, param, kropp }) => {
    const b = budgetrad(param.id);
    kravUtkast(b);
    const konto = kravTxt(kropp.konto, 'Konto', 10);
    const k = en('SELECT * FROM konto WHERE nummer=?', konto);
    if (!k) throw fel(400, `Kontot ${konto} finns inte i kontoplanen.`);
    if (k.slag !== 'intakt' && k.slag !== 'kostnad')
      throw fel(400, `${konto} ${k.namn} är ett ${k.slag}skonto. En budget läggs på intäkter och kostnader.`);
    if (en('SELECT id FROM budgetpost WHERE budget_id=? AND konto=?', b.id, konto))
      throw fel(409, `${konto} finns redan i budgeten. Ändra beloppet på den raden i stället.`);
    const belopp = heltal(kropp.belopp_ore) ?? 0;
    if (belopp < 0)
      throw fel(400, 'Beloppet är alltid positivt – kontots slag avgör om det är intäkt eller kostnad.');
    const sist = en('SELECT coalesce(max(ordning),0) AS n FROM budgetpost WHERE budget_id=?', b.id).n;
    const id = spara('budgetpost', {
      budget_id: b.id, konto,
      benamning: txt(kropp.benamning, 80),
      belopp_ore: belopp,
      anteckning: txt(kropp.anteckning, 500),
      ordning: heltal(kropp.ordning) ?? sist + 10,
    });
    svar(res, 201, { ...budgeten(b.id), ny_post: id });
  }),

  rutt('PUT', '/api/budget/poster/:id', '@ekonomi', ({ res, param, kropp }) => {
    const p = en('SELECT * FROM budgetpost WHERE id=?', param.id);
    if (!p) throw fel(404, 'Posten finns inte');
    kravUtkast(budgetrad(p.budget_id));
    const belopp = kropp.belopp_ore === undefined ? undefined : (heltal(kropp.belopp_ore) ?? 0);
    if (belopp !== undefined && belopp < 0)
      throw fel(400, 'Beloppet är alltid positivt – kontots slag avgör om det är intäkt eller kostnad.');
    uppdatera('budgetpost', p.id, {
      benamning: kropp.benamning === undefined ? undefined : txt(kropp.benamning, 80),
      belopp_ore: belopp,
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 500),
      ordning: heltal(kropp.ordning) ?? undefined,
    });
    svar(res, 200, budgeten(p.budget_id));
  }),

  rutt('DELETE', '/api/budget/poster/:id', '@ekonomi', ({ res, param }) => {
    const p = en('SELECT * FROM budgetpost WHERE id=?', param.id);
    if (!p) throw fel(404, 'Posten finns inte');
    kravUtkast(budgetrad(p.budget_id));
    kor('DELETE FROM budgetpost WHERE id=?', p.id);
    svar(res, 200, budgeten(p.budget_id));
  }),
];

/**
 * Perioden före den här: samma period ett år tidigare.
 *
 * Används när man kopierar fjolårets utfall och inte säger vilket år man
 * menar. Ett kalenderår blir föregående kalenderår; ett brutet
 * verksamhetsår (maj–april) blir föregående maj–april.
 *
 * "Lika många dagar bakåt" hade varit enklare att skriva och fel att
 * använda: ett skottår hade förskjutit hela perioden en dag, och en
 * förening som jämför maj–april mot 30 april–29 april jämför inte med
 * något den känner igen.
 *
 * Räknas i UTC. `new Date('2027-01-01T00:00:00')` är lokal tid medan
 * `toISOString()` är UTC, och den blandningen flyttade perioden en dag
 * bakåt i varje tidszon öster om Greenwich – alltså vår.
 */
export function foregaende(fran) {
  const [y, m, d] = String(fran).split('-').map(Number);
  const tva = (n) => String(n).padStart(2, '0');
  return {
    fran: `${y - 1}-${tva(m)}-${tva(d)}`,
    // Dagen före den här perioden började.
    till: new Date(Date.UTC(y, m - 1, d) - 86400000).toISOString().slice(0, 10),
  };
}
