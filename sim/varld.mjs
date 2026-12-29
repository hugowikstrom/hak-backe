// Simuleringens värld: en server, ett gäng personer, och sättet de talar
// med systemet.
//
// Allt går genom det riktiga HTTP-API:t. Att skriva direkt i databasen
// hade gått fortare och funnit ingenting – det är i rutterna, i
// behörigheterna och i ordningen mellan anrop som felen bor.

import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

export class Varld {
  constructor({ db, port = 8481 }) {
    this.sokvag = db;
    this.port = port;
    this.bas = `http://127.0.0.1:${port}`;
    this.kakor = new Map();      // persona -> sessionskaka
    this.jag = null;             // vem som är inloggad just nu
    this.handelser = [];         // allt som hänt, för rapporten
    this.fynd = [];              // det som gick fel
  }

  async starta() {
    // Porten måste vara vår. En kvarglömd server från en tidigare körning
    // svarar lika glatt, pekar på en annan databas, och bär ett mättat
    // tak – och då ljuger simuleringen om allt den mäter. Det här kostade
    // en timmes felsökning innan spärren fanns.
    await this.kravPortenLedig();

    this.process = spawn('node', ['server/index.mjs'], {
      env: { ...process.env, HAK_DB: this.sokvag, HAK_PORT: String(this.port), HAK_VARD: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.serverlogg = [];
    const fanga = (d) => this.serverlogg.push(String(d));
    this.process.stdout.on('data', fanga);
    this.process.stderr.on('data', fanga);

    this.process.on('exit', (kod, signal) => {
      this.serverdog = { kod, signal };
    });

    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (this.serverdog)
        throw new Error(
          `Servern dog direkt (kod ${this.serverdog.kod}, signal ${this.serverdog.signal}):\n`
            + this.serverlogg.join('')
        );
      try {
        const r = await fetch(`${this.bas}/api/fik/meny`);
        if (r.status < 500) return;
      } catch { /* servern är inte uppe än */ }
    }
    throw new Error('Servern startade inte:\n' + this.serverlogg.join(''));
  }

  /** Vägrar fortsätta om något annat redan lyssnar på porten. */
  async kravPortenLedig() {
    const { createServer } = await import('node:net');
    await new Promise((los, avvisa) => {
      const prov = createServer();
      prov.once('error', (e) =>
        avvisa(new Error(
          e.code === 'EADDRINUSE'
            ? `Port ${this.port} är upptagen. Något lyssnar där redan – troligen en server från en `
              + `tidigare körning. Simuleringen vägrar starta, för annars mäter den fel server.\n`
              + `Hitta den med:  ss -lptn 'sport = :${this.port}'`
            : `Kunde inte pröva port ${this.port}: ${e.message}`
        ))
      );
      prov.once('listening', () => prov.close(los));
      prov.listen(this.port, '127.0.0.1');
    });
  }

  stoppa() {
    // SIGKILL och inte SIGTERM: en server som hänger kvar förgiftar nästa
    // körning, och det finns ingenting i en simulering värt att spara
    // genom en mjuk avstängning.
    try { this.process?.kill('SIGKILL'); } catch { /* redan död */ }
    try { this.db?.close?.(); } catch { /* redan stängd */ }
  }

  /** En läsande koppling till databasen, för invarianterna. */
  oppnaDb() {
    this.db = new DatabaseSync(this.sokvag);
    return this.db;
  }

  // --- Anrop ---------------------------------------------------------------

  async anrop(metod, stig, kropp, { som = this.jag, tyst = false } = {}) {
    const huvuden = { accept: 'application/json' };
    if (metod !== 'GET') { huvuden['x-hak'] = '1'; huvuden['content-type'] = 'application/json'; }
    const kaka = som ? this.kakor.get(som) : null;
    if (kaka) huvuden.cookie = kaka;

    const svar = await fetch(this.bas + stig, {
      method: metod,
      headers: huvuden,
      body: kropp === undefined ? undefined : JSON.stringify(kropp),
    });
    const text = await svar.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }

    // En 5xx är ett fynd: servern ska aldrig krascha på indata den själv
    // skickat ut i ett formulär. Undantaget är 503, som i det här huset
    // betyder "den externa tjänsten finns inte eller svarar inte" – ett
    // avsiktligt besked om något utanför koden, inte en krasch. Simuleringen
    // kör med flit utan väderstation, och den sanningen ska inte räknas som
    // ett fel trettio gånger per säsong.
    if (svar.status >= 500 && svar.status !== 503 && !tyst) {
      this.notera('serverfel', `${metod} ${stig} gav ${svar.status}`, { som, kropp, svar: data });
    }
    return { status: svar.status, data, ok: svar.status < 400 };
  }

  /** Som anrop(), men ett oväntat fel blir ett fynd i stället för ett kast. */
  async gor(metod, stig, kropp, val = {}) {
    const r = await this.anrop(metod, stig, kropp, val);
    if (!r.ok && !val.fårMisslyckas) {
      this.notera('oväntat avslag', `${metod} ${stig} gav ${r.status}: ${r.data?.fel ?? ''}`,
        { som: val.som ?? this.jag, kropp });
    }
    return r;
  }

  async loggaIn(persona, anvandarnamn, losenord) {
    const svar = await fetch(`${this.bas}/api/logga-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hak': '1' },
      body: JSON.stringify({ anvandarnamn, losenord }),
    });
    const kaka = (svar.headers.get('set-cookie') || '').split(';')[0];
    if (!kaka || svar.status >= 400) {
      this.notera('inloggning', `${persona} (${anvandarnamn}) kom inte in: ${svar.status}`);
      return false;
    }
    this.kakor.set(persona, kaka);
    return true;
  }

  somm(persona) { this.jag = persona; return this; }

  /**
   * Hämtar vars och ens faktiska behörigheter ur systemet.
   *
   * Simuleringen gissade dem länge ur rollnamnet, och gissade fel: `sara`
   * heter "vanlig medlem" i persongalleriet men är med i gruppen
   * Liftansvariga, som bär behörigheten `incident` och rollgolvet
   * backansvarig. Fyrtio simulerade dagar rapporterade därför trettiosex
   * "behörighetshål" som i själva verket var systemet som gjorde rätt.
   *
   * Behörigheten har fyra källor – roll, uppdrag, kompetens och grupp – och
   * den enda som vet summan är servern. Alltså frågar vi den.
   */
  async kartlaggBehorigheter() {
    this.behorigheter = new Map();
    const forra = this.jag;
    for (const persona of this.kakor.keys()) {
      this.somm(persona);
      const r = await this.anrop('GET', '/api/jag');
      this.behorigheter.set(persona, new Set(r.data?.medlem?.behorigheter || r.data?.behorigheter || []));
    }
    this.jag = forra;
    return this.behorigheter;
  }

  /**
   * Personans rollnivå just nu, hämtad färskt.
   *
   * Dagskartan räcker inte här: `rollgolvetAdministrerar()` delar ut en grupp
   * mitt i dag 2, och ett prov som mäter en rollspärr måste veta nivån vid
   * den sekund det körs. Annars utpekas en backansvarig som vanlig medlem.
   */
  async nivaNu(persona) {
    const forra = this.jag;
    this.somm(persona);
    const r = await this.anrop('GET', '/api/jag');
    this.jag = forra;
    return r.data?.medlem?.roll_niva ?? 0;
  }

  /** Har personan behörigheten? Enligt servern, inte enligt rollnamnet. */
  far(persona, behorighet) {
    return Boolean(this.behorigheter?.get(persona)?.has(behorighet));
  }

  /** De av kandidaterna som har behörigheten. */
  med(behorighet, kandidater) {
    return kandidater.filter((k) => this.far(k, behorighet));
  }

  /** De av kandidaterna som saknar den. Tom lista är ett svar, inte ett fel. */
  utan(behorighet, kandidater) {
    return kandidater.filter((k) => this.behorigheter?.has(k) && !this.far(k, behorighet));
  }

  notera(slag, text, extra) {
    this.fynd.push({ slag, text, extra, nar: new Date().toISOString() });
  }

  handelse(text) { this.handelser.push(text); }
}

/**
 * Simuleringens dag noll, räknat mot systemklockan.
 *
 * Normalt noll: dag `n` ligger `n` dygn fram från i dag, och en körning
 * fyller framtiden. Ska i stället en säsong som HAR hänt skrivas in måste
 * serverns egen klocka backas (`faketime`), och då pekar systemklockan på
 * det dygn som spelas just nu. Förskjutningen säger vilket dygn det är, så
 * att `dag(n)` fortsätter betyda samma datum oavsett var klockan står.
 *
 * Utan förskjutning beter sig allt exakt som förut.
 */
let forskjutning = 0;
export const sattForskjutning = (n) => { forskjutning = n; };

/** Hjälp: ett datum n dagar från simuleringens dag noll, lokal tid. */
export const dag = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n - forskjutning);
  return d.toLocaleDateString('sv-SE');
};

/**
 * Är simuleringens dag n en helgdag?
 *
 * En alpin klubb lever två olika liv. Lördag och söndag är backen öppen,
 * fiket går varmt och gästerna kommer; måndag till fredag läggs snö,
 * maskiner servas och ingen står i liftkön. Körs allt på samma profil
 * hittar simuleringen varken helgens trängsel eller vardagens tomhet.
 */
export const helg = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n - forskjutning);
  return d.getDay() === 0 || d.getDay() === 6;
};

/** Deterministisk slump, så att en körning går att upprepa. */
export function slumpare(fro = 20261223) {
  let x = fro;
  return () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x / 0x7fffffff;
  };
}
