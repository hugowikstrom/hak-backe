// Backis – en process: API + statisk klient.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { inloggningskonton, inloggningstyper, medlemAvKaka, publikMedlem, RANG, stadaSessioner } from './auth.mjs';
import { far, grupperFor, minstRoll, uppdragFor } from './behorighet.mjs';
import { notiser } from './notiser.mjs';
import { fel, HttpFel, lasKropp, matcha, svar } from './http.mjs';
import { ROT } from './db.mjs';

import { aktivaModuler, allaRutter, MENYGRUPPER, modulPa, publikaModuler } from './moduler.mjs';
import { foreningar, foreningAvVard, korSom, publikForening } from './foreningar.mjs';
import { provinloggningar, provinloggSkal, sakerstallProvkonton } from './provinlogg.mjs';
import { enhetskodPa, kandEnhet } from './enhet.mjs';
import { sakerstallProjekt } from './api/projekt.mjs';
import { sakerstallArbetsstallen } from './api/arbetsstalle.mjs';
import { sakerstallGenvagar } from './api/kontroll.mjs';
import { sakerstallJour } from './api/jour.mjs';
import { sakerstallArshjul } from './api/arshjul.mjs';
import { sakerstallLiftkort } from './api/skipass.mjs';
import { ARBETSYTOR } from './behorighet.mjs';

const RUTTER = allaRutter();

const PORT = Number(process.env.HAK_PORT || 8120);
const VARD = process.env.HAK_VARD || '127.0.0.1';
const DIST = join(ROT, 'web', 'dist');

/**
 * Värdnamn som landar i kontrollvyn — arbetsställen, ronder och enheter
 * i stället för administrationen. Står som en lista och inte som ett
 * specialfall: en klubb som vill ha en egen ingång ska kunna få en utan
 * att koden ändras.
 */
const KONTROLLVARDAR = (process.env.HAK_KONTROLLVARDAR || 'checkproof,kontroll')
  .split(',')
  .map((v) => v.trim().toLowerCase())
  .filter(Boolean);

const vardnamn = (req) =>
  String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();

const arKontrollvard = (req) => KONTROLLVARDAR.some((v) => vardnamn(req).startsWith(v));

/**
 * Manifestet som gör appen installerbar, skrivet per värdnamn.
 *
 * Det går inte att ha som en statisk fil, av två skäl. Backis är
 * fleranvändarsystem: appen ska heta klubbens namn på hemskärmen, inte
 * produktens. Och kontrollvyn bor på sitt eget värdnamn med `/` som
 * startsida — installeras den med `/mobil/` som start_url landar den som
 * öppnar ikonen i fel vy.
 */
function manifest(req, forening) {
  const kontroll = arKontrollvard(req);
  const rot = kontroll ? '/' : '/mobil/';
  return {
    name: kontroll ? forening.namn : `Backis Rond – ${forening.namn}`,
    // Det som får plats under ikonen. Klubbens kortnamn i kontrollvyn:
    // den som letar efter appen letar efter klubben, inte efter Backis.
    short_name: kontroll ? forening.kortnamn || forening.namn : 'Backis Rond',
    description: kontroll
      ? `Kontroller, avvikelser och ronder för ${forening.namn}.`
      : `Checklistor och ronder för ${forening.namn}.`,
    lang: 'sv',
    id: rot,
    start_url: rot,
    scope: rot,
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    // Vitt, inte grönt: färgen målar telefonens statusrad, och förlagan
    // har en vit topp med svart klocka. Grönt gjorde statusraden grön
    // och appen främmande vid första anblicken.
    theme_color: '#ffffff',
    categories: ['productivity', 'utilities'],
    icons: [
      { src: '/mobil/ikon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/mobil/ikon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/mobil/ikon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/mobil/ikon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

function statisk(res, stig) {
  const fil = join(DIST, normalize(stig).replace(/^(\.\.[/\\])+/, ''));
  if (!fil.startsWith(DIST) || !existsSync(fil) || !statSync(fil).isFile()) return false;
  const typ = MIME[extname(fil)] || 'application/octet-stream';
  const cache = /\/assets\//.test(fil) ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, { 'content-type': typ, 'cache-control': cache });
  createReadStream(fil).pipe(res);
  return true;
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const stig = url.pathname;
  // Värdnamnet avgör vilken förening begäran gäller. Allt nedan körs i den
  // föreningens skal: dess databas och dess inställningar.
  // Bakom Caddy är det X-Forwarded-Host som bär det namn gästen skrev.
  const forening = foreningAvVard(req.headers['x-forwarded-host'] || req.headers.host);

  try {
    if (stig.startsWith('/api/')) {
      return await korSom(forening, () => hanteraApi({ req, res, url, stig, forening }));
    }

    if (stig === '/halsa') return svar(res, 200, { ok: true, tid: new Date().toISOString(), forening: forening.nyckel });

    if (req.method === 'GET' || req.method === 'HEAD') {
      // Manifestet skrivs per värdnamn och går därför före den statiska
      // filen med samma namn.
      if (stig === '/manifest.webmanifest' || stig === '/mobil/manifest.webmanifest')
        return svar(res, 200, manifest(req, forening), {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'no-cache',
        });

      // Servicearbetaren måste ligga i roten för att få styra roten.
      // Samma fil, serverad på två ställen – scopet bestäms av var den
      // hämtas ifrån, inte av vad som står i den.
      if (stig === '/sw.js' && statisk(res, '/mobil/sw.js')) return;

      if (statisk(res, stig)) return;
      // Mobilappen och kiosken är egna klienter med egna startsidor.
      //
      // På kontrollvärdarna är mobilklienten dessutom startsidan: den som
      // går dit ska möta arbetsställena direkt, inte administrationen.
      // Samma byggda klient, samma data – värdnamnet väljer bara ingång.
      const kontrollvard = arKontrollvard(req);
      const skal =
        stig === '/mobil' || stig.startsWith('/mobil/')
          ? '/mobil/index.html'
          : stig === '/fik' || stig.startsWith('/fik/')
            ? '/fik/index.html'
            : kontrollvard
              ? '/mobil/index.html'
              : '/index.html';
      if (statisk(res, skal)) return;
      return svar(res, 404, { fel: 'Klienten är inte byggd. Kör npm run build.' });
    }
    throw fel(404, 'Hittades inte');
  } catch (e) {
    const status = e instanceof HttpFel ? e.status : 500;
    // En stackspårning betyder "det här skulle inte hända". Ett avsiktligt
    // `fel(503, …)` – väderstationen är inte ansluten, QR-tjänsten svarar
    // inte – skulle hända, och ska inte fylla driftloggen med stackar varje
    // gång någon öppnar sidan. Raden står kvar, stacken gör det inte.
    if (status >= 500)
      if (e instanceof HttpFel) console.error('[fel]', req.method, stig, status, e.message);
      else console.error('[fel]', req.method, stig, e);
    if (!res.headersSent) svar(res, status, { fel: e.message || 'Internt fel' });
    else res.end();
  }
});

async function hanteraApi({ req, res, url, stig, forening }) {
  // Vad plattformen består av för den här föreningen.
  if (stig === '/api/plattform' && req.method === 'GET') {
    const grundmedlem = medlemAvKaka(req.headers.cookie);
    const kand = !!kandEnhet(req.headers.cookie);
    const medlem = grundmedlem
      ? { ...grundmedlem, uppdrag: uppdragFor(grundmedlem.id), grupper: grupperFor(grundmedlem.id) }
      : null;
    return svar(res, 200, {
      forening: publikForening(forening),
      moduler: publikaModuler(forening),
      menygrupper: MENYGRUPPER,
      arbetsytor: ARBETSYTOR,
      medlem: publikMedlem(grundmedlem),
      provinlogg: provinloggningar(),
      // Kontolistan följer med bootstrapen, men bara till en känd enhet.
      // För alla andra är det ett tomt fält och inget att gissa på: en
      // kontolista är en matrikel, och den ligger inte öppet.
      enhet: { kand, mojlig: enhetskodPa() },
      konton: kand ? inloggningskonton() : [],
      // Typerna följer med till alla. De bär inget namn och ingen uppgift om
      // någon person – bara vad man kan logga in *som*. Se inloggningstyper().
      typer: inloggningstyper(),
    });
  }

  // Vad som väntar på någon just nu, för siffrorna i menyn. Egen rutt och
  // inte en del av /api/plattform: plattformen hämtas en gång, notiserna
  // om och om igen.
  if (stig === '/api/notiser' && req.method === 'GET') {
    const jag = medlemAvKaka(req.headers.cookie);
    if (!jag) throw fel(401, 'Inte inloggad');
    const medlem = { ...jag, uppdrag: uppdragFor(jag.id), grupper: grupperFor(jag.id) };
    return svar(res, 200, notiser(medlem, forening));
  }

  // PATCH och DELETE genom POST, när klienten inte kan skicka dem.
  //
  // Androids HttpURLConnection vägrar PATCH: setRequestMethod() prövar mot
  // en fast lista och kastar ProtocolException. Liftkontrollappen avslutar
  // ett svep med PATCH, och alternativen var en reflektionshack mot
  // telefonens egen HTTP-stack eller en extra rutt som bara appen använder.
  //
  // Det här öppnar ingenting: huvudet läses bara på en POST, och en POST
  // kräver redan `x-hak: 1`. Den som kan sätta det huvudet kunde lika
  // gärna ha anropat PATCH direkt.
  const override = String(req.headers['x-http-method-override'] || '').toUpperCase();
  const metod = req.method === 'POST' && ['PATCH', 'PUT', 'DELETE'].includes(override)
    ? override
    : req.method;

  const traff = matcha(RUTTER, metod, stig);
  if (!traff) throw fel(404, `Okänd slutpunkt: ${metod} ${stig}`);
  const { rutt: r, param } = traff;
  // En avstängd modul finns inte för den här föreningen.
  if (!modulPa(forening, r.modul))
    throw fel(404, `Modulen ${r.modul} är inte påslagen för ${forening.namn}`);

  const grundmedlem = medlemAvKaka(req.headers.cookie);
  // Uppdragen och grupperna följer med, så att behörighetsprövningen slipper
  // läsa om dem – far() och minstRoll() hittar dem på medlemmen.
  const medlem = grundmedlem
    ? { ...grundmedlem, uppdrag: uppdragFor(grundmedlem.id), grupper: grupperFor(grundmedlem.id) }
    : null;
  if (r.roll !== 'oppen') {
    if (!medlem) throw fel(401, 'Inte inloggad');
    if (r.roll.startsWith('@')) {
      if (!far(medlem, r.roll.slice(1))) throw fel(403, `Kräver behörigheten ${r.roll.slice(1)}`);
    } else if (!minstRoll(medlem, r.roll)) {
      throw fel(403, `Kräver rollen ${r.roll}`);
    }
  }
  /**
   * Ett konto som ska byta lösenord gör ingenting annat först.
   *
   * Spärren sitter här och inte bara i klienten, för att den ska betyda
   * något. Ett lösenord som någon annan satt är inte medlemmens – det
   * står i ett driftdokument, det sas högt i en telefon, eller det är
   * klubbens gemensamma. Tills det är bytt är kontot lånat, och ett
   * lånat konto ska inte kunna beställa arbete eller ändra i backen.
   *
   * Läsning släpps igenom med flit: den som loggar in ska se vad hen
   * kommit till medan bytesrutan ligger över. Bytet självt och
   * utloggningen måste så klart gå.
   */
  if (medlem?.byt_losen && req.method !== 'GET'
    && !(stig === '/api/jag/losenord' || stig === '/api/logga-ut'))
    throw fel(403, 'Byt lösenord först – kontot har ett lösenord du inte satt själv');

  // Enkelt CSRF-skydd: skrivningar måste komma från klienten.
  if (req.method !== 'GET' && req.headers['x-hak'] !== '1')
    throw fel(403, 'Saknar klientheader');

  // Rutter som strömmar själva får begäran oläst.
  const kropp = r.ravkropp ? {} : await lasKropp(req);
  await r.fn({ req, res, medlem, kropp, fraga: url.searchParams, param, forening });
}

server.listen(PORT, VARD, () => {
  const lista = foreningar();
  console.log(`Backis lyssnar på http://${VARD}:${PORT}`);
  console.log(
    `Föreningar: ${lista.map((f) => `${f.nyckel} (${aktivaModuler(f).length} moduler)`).join(', ')}`
  );
  stadaAllasSessioner();
  for (const f of lista) {
    try {
      korSom(f, sakerstallProjekt);
      korSom(f, sakerstallArbetsstallen);
      korSom(f, sakerstallGenvagar);
      korSom(f, sakerstallLiftkort);
      // Jouren sätts upp från miljön, inte från fröfilen: repot är publikt,
      // och en riktig människas nummer har inget i git att göra.
      korSom(f, sakerstallJour);
      // Årshjulets mall: vad som ska hända när i ett föreningsår. Sås vid
      // uppstart och inte i fröfilen – driftdatabasen är inte tom och
      // fröet körs aldrig där, så hjulet hade annars aldrig funnits i
      // den installation som faktiskt behöver det.
      korSom(f, sakerstallArshjul);
      const konton = korSom(f, sakerstallProvkonton);
      if (konton.length)
        console.log(`Provinloggning (${f.nyckel}): ${konton.map((k) => k.anvandarnamn).join(', ')}`);
      // Står den avstängd för att koderna är standardkoderna ska det
      // synas i loggen, annars letar någon efter en inloggning som
      // medvetet inte finns.
      const skal = provinloggSkal();
      if (skal) console.warn(`[provinloggning] ${skal}`);
    } catch (e) {
      console.error('[provinloggning]', f.nyckel, e.message);
    }
  }
});
/** Gamla sessioner städas i varje förenings databas. */
function stadaAllasSessioner() {
  for (const f of foreningar()) {
    try {
      korSom(f, stadaSessioner);
    } catch (e) {
      console.error('[sessionsstädning]', f.nyckel, e.message);
    }
  }
}
setInterval(stadaAllasSessioner, 6 * 3600e3).unref();

for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => server.close(() => process.exit(0)));
