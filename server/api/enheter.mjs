// Externa IoT-enheter (väderstation och givare) via Feeder-serverns API.
//
// Tjänsten ligger utanför huset, och då är två fall normala snarare än
// undantag: klubben har ingen väderstation alls, eller stationen svarar inte
// just nu. Båda ska ge ett begripligt besked och status 503 – inte en 500 med
// `Feeder-token saknas (HAK_FEEDER_TOKEN)` i klartext till webbläsaren, som
// varken säger något till den som läser eller borde sägas till den som letar.
//
// Sidan fungerar ändå: registret och givarna läses ur vår egen databas, och
// det är just när källan ligger nere man behöver se vilket värde backen
// faktiskt styr på.
import { enhet, enheter, feederPa } from '../feeder.mjs';
import { fel, rutt, svar } from '../http.mjs';

const INGEN = 'Ingen väderstation är ansluten till klubben. Givarna nedan läses ur Backis egen databas.';
const TYST = 'Väderstationen svarar inte just nu. Givarna nedan läses ur Backis egen databas.';

export const rutter = [
  rutt('GET', '/api/enheter', 'medlem', async ({ res }) => {
    if (!feederPa()) throw fel(503, INGEN);
    try {
      svar(res, 200, await enheter());
    } catch {
      throw fel(503, TYST);
    }
  }),

  rutt('GET', '/api/enheter/:id', 'medlem', async ({ res, param }) => {
    if (!feederPa()) throw fel(503, INGEN);
    try {
      svar(res, 200, await enhet(param.id));
    } catch {
      throw fel(503, TYST);
    }
  }),
];
