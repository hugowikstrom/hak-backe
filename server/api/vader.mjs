// Väder för backen: prognos (YR + SMHI) och uppmätta värden från
// backens egna givare via vader-servern.
//
// De två är avsiktligt skilda slutpunkter. Prognosen gäller en punkt
// och en ruta på kilometrar; mätvärdena gäller där lansen faktiskt
// står. Går de isär är det mätvärdet som är sant, och avvikelsen är
// i sig värd att visa — den säger hur mycket prognosen brukar bomma
// just i den här backen.
import { prognos } from '../vader.mjs';
import { prognosavvikelse, rensaCache, stationer } from '../vaderstation.mjs';
import { rutt, svar } from '../http.mjs';

export const rutter = [
  rutt('GET', '/api/vader', 'medlem', async ({ res }) => svar(res, 200, await prognos())),

  rutt('POST', '/api/vader/uppdatera', 'medlem', async ({ res }) => {
    rensaCache();
    svar(res, 200, await prognos({ tvinga: true }));
  }),

  // Uppmätt läge från backens egna väderstationer.
  rutt('GET', '/api/vader/stationer', 'medlem', async ({ res }) =>
    svar(res, 200, await stationer())
  ),

  /**
   * Allt på ett ställe för snöläggningssidan: prognos, mätvärden och
   * hur mycket de skiljer sig.
   *
   * Mätvärdena får inte kunna fälla hela svaret — en nod som tystnat
   * eller en vader-server som ligger nere ska inte ta prognosen med
   * sig. Därför allSettled och ett `fel`-fält i stället för 500.
   */
  rutt('GET', '/api/vader/allt', 'medlem', async ({ res }) => {
    const [p, s] = await Promise.allSettled([prognos(), stationer()]);
    const prognosdata = p.status === 'fulfilled' ? p.value : null;
    const uppmatt = s.status === 'fulfilled' ? s.value : null;
    svar(res, 200, {
      prognos: prognosdata,
      prognos_fel: p.status === 'rejected' ? String(p.reason?.message || p.reason) : null,
      uppmatt,
      uppmatt_fel: s.status === 'rejected' ? String(s.reason?.message || s.reason) : null,
      jamforelse: prognosavvikelse(uppmatt, prognosdata),
    });
  }),
];
