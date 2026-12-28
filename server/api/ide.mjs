// Idélådan: skriv eller prata in en idé. En människa läser och skickar
// vidare till Backlog – inget hamnar där automatiskt.
import { execFile } from 'node:child_process';
import { createReadStream, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { alla, en, spara, uppdatera } from '../db.mjs';
import { far } from '../behorighet.mjs';
import { revidera } from '../bokforing.mjs';
import { hamtaAvskrift, LJUDKATALOG as LJUD, minnsAvskrift, sparaLjud, transkribera } from '../tal.mjs';
import { ettAv, fel, kravTxt, rutt, svar, txt } from '../http.mjs';
import { nu } from '../tid.mjs';

const kor = promisify(execFile);

const BACKLOG = process.env.HAK_BACKLOG || '/home/hugo/.local/bin/backlog';
const PROJEKT = process.env.HAK_BACKLOG_PROJEKT || 'inbox';
const KATEGORIER = ['backen', 'fiket', 'uthyrning', 'traning', 'ekonomi', 'ovrigt'];
const STATUSAR = ['ny', 'granskad', 'skickad', 'levererad', 'godkand', 'gor_om', 'avfard'];
/**
 * Vem som bygger idén.
 *
 * `claude` och `codex` är de två agenterna klubben bygger med; `manuell`
 * är en människa. Valet står på idén och inte bara i Backlog, för att
 * rapporten ska hitta tillbaka hit när arbetet är gjort.
 */
const UTFORARE = ['claude', 'codex', 'manuell'];

export const hamtaIde = (id) => en('SELECT * FROM ide WHERE id=?', id);
export const ideer = ({ status, antal = 200 } = {}) =>
  alla(
    `SELECT * FROM ide ${status ? 'WHERE status=?' : ''} ORDER BY skapad DESC LIMIT ?`,
    ...(status ? [status] : []),
    antal
  );

export const rutter = [
  rutt('GET', '/api/ideer', 'medlem', ({ res, fraga }) =>
    svar(res, 200, {
      ideer: ideer({ status: fraga.get('status') || null }),
      kategorier: KATEGORIER,
      backlog_projekt: PROJEKT,
    })
  ),

  /**
   * Avskrift i förväg: du ska få se vad mikrofonen hörde.
   *
   * Förut gick vägen rakt igenom — man talade in, tryckte Lämna in, och
   * fick se avskriften först efteråt när idén var inlämnad. Hörde
   * tal-till-texten fel stod felet kvar i lådan som ens egna ord, och
   * det enda man kunde göra var att lämna in en ny idé som rättade den
   * förra. Nu stannar ljudet här först: du läser, rättar i din egen
   * text, och skickar sedan.
   *
   * Ljudfilen sparas direkt, för den är det som gäller om avskriften
   * blev dålig. Själva avskriften stannar på servern — se
   * minnsAvskrift() i server/tal.mjs för varför.
   */
  rutt('POST', '/api/ideer/avskrift', 'medlem', async ({ res, kropp }) => {
    const { namn, bytes } = await sparaLjud(kropp.ljud);
    const r = await transkribera(bytes, namn);
    minnsAvskrift(namn, r.text);
    svar(res, 200, { ljudfil: namn, text: r.text, fel: r.fel, sekunder: kropp.sekunder || null });
  }),

  rutt('POST', '/api/ideer', 'medlem', async ({ res, kropp, medlem }) => {
    let ljudfil = null;
    let transkript = null;
    let sttfel = null;
    // Kom ljudet via avskriftsrutten är det redan skrivet av. Att göra om
    // det hade betytt en andra tur till tal-till-texten för samma ljud,
    // och ett transkript som kan skilja sig från det inlämnaren just läste.
    const redan = kropp.ljudfil ? hamtaAvskrift(kropp.ljudfil) : null;
    if (redan) {
      ljudfil = redan.ljudfil;
      transkript = redan.text;
    } else if (kropp.ljud) {
      const { namn, bytes } = await sparaLjud(kropp.ljud);
      ljudfil = namn;
      const r = await transkribera(bytes, namn);
      transkript = r.text;
      sttfel = r.fel;
    }
    const text = txt(kropp.text, 4000);
    if (!text && !transkript && !ljudfil) throw fel(400, 'Skriv eller spela in något först');
    const id = spara('ide', {
      rubrik: txt(kropp.rubrik, 120),
      text,
      transkript,
      ljudfil,
      sekunder: kropp.sekunder ? Number(kropp.sekunder) : null,
      kategori: ettAv(kropp.kategori, KATEGORIER, 'Kategori') || 'ovrigt',
      // Idéer från projektsidan hör till den del de lämnades vid.
      projektdel_id: kropp.projektdel_id ? Number(kropp.projektdel_id) : null,
      // Var i appen den lämnades. "Det funkar inte" är obrukbart; "det
      // funkar inte på Bemanning" går att göra något åt.
      sida: txt(kropp.sida, 60),
      skapad_av_id: medlem.id,
      skapad_av: medlem.namn,
    });
    svar(res, 201, { ...hamtaIde(id), stt_fel: sttfel });
  }),

  rutt('GET', '/api/ideer/:id/ljud', 'medlem', ({ res, param }) => {
    const i = hamtaIde(param.id);
    if (!i?.ljudfil) throw fel(404, 'Ingen inspelning');
    const typ = { webm: 'audio/webm', ogg: 'audio/ogg', mp4: 'audio/mp4', wav: 'audio/wav' }[i.ljudfil.split('.').pop()];
    const fil = join(LJUD, i.ljudfil);
    res.writeHead(200, { 'content-type': typ || 'application/octet-stream', 'content-length': statSync(fil).size });
    createReadStream(fil).pipe(res);
  }),

  rutt('PUT', '/api/ideer/:id', 'medlem', ({ res, param, kropp, medlem }) => {
    const i = hamtaIde(param.id);
    if (!i) throw fel(404, 'Idén finns inte');
    const egen = i.skapad_av_id === medlem.id;
    // Utvecklaren ändrar fritt: hen är den som ska bygga idén och behöver
    // kunna skärpa rubriken, rätta ett transkript som hörde fel och sätta
    // kategorin innan arbetet beställs.
    if (!egen && !far(medlem, 'utveckling')
      && !far(medlem, 'bemanning') && !far(medlem, 'medlemsregister'))
      throw fel(403, 'Bara den som lämnat idén, en ansvarig eller en utvecklare ändrar den');
    uppdatera('ide', i.id, {
      rubrik: kropp.rubrik === undefined ? undefined : txt(kropp.rubrik, 120),
      // Transkriptet rörs aldrig – det är inlämnarens egna ord.
      text: kropp.text === undefined ? undefined : txt(kropp.text, 4000),
      kategori: ettAv(kropp.kategori, KATEGORIER, 'Kategori'),
      status: ettAv(kropp.status, STATUSAR, 'Status'),
      anteckning: kropp.anteckning === undefined ? undefined : txt(kropp.anteckning, 1000),
    });
    svar(res, 200, hamtaIde(i.id));
  }),

  /** Backlogprojekten, så att idén hamnar rätt. */
  rutt('GET', '/api/ideer/backlog/projekt', 'medlem', async ({ res }) => {
    try {
      const { stdout } = await kor(BACKLOG, ['project', 'list', '--json'], { timeout: 10000 });
      const data = JSON.parse(stdout);
      svar(res, 200, Array.isArray(data) ? data : data.projects || []);
    } catch {
      svar(res, 200, [{ alias: PROJEKT, name: 'Inkorg' }]);
    }
  }),

  /**
   * Exekverar idén: lägger den i Backlog, där den blir byggd.
   *
   * INGET HÄNDER AV SIG SJÄLVT. En idé som lämnas in blir liggande tills
   * någon läser den och trycker på knappen – det finns ingen tråd, inget
   * schema och ingen regel som plockar upp en idé på egen hand. Den som
   * talar in "vi borde kunna sälja säsongskort i appen" ska inte riskera
   * att det byggs i natt för att hen sa det högt.
   *
   * Och det är den som ska bygga som exekverar, inte var och en som råkar
   * ha bemanningsbehörighet. Att lägga något i Backlog är att beställa
   * arbete, och beställningen hör ihop med utförandet: behörigheten
   * `utveckling` bärs av administratören och av den som har uppdraget
   * utvecklare. Se BEHORIGHETER i server/behorighet.mjs.
   */
  rutt('POST', '/api/ideer/:id/backlog', 'medlem', async ({ res, param, kropp, medlem }) => {
    if (!far(medlem, 'utveckling'))
      throw fel(403, 'Bara en utvecklare eller administratören exekverar en idé');
    const i = hamtaIde(param.id);
    if (!i) throw fel(404, 'Idén finns inte');
    if (i.backlog_ref) throw fel(409, `Idén ligger redan i Backlog som ${i.backlog_ref}`);
    const rubrik = kravTxt(kropp.rubrik || i.rubrik || (i.text || i.transkript || '').slice(0, 80), 'Rubrik', 120);
    const projekt = txt(kropp.projekt, 40) || PROJEKT;
    const utforare = ettAv(kropp.utforare, UTFORARE, 'Utförare') || 'claude';
    const beskrivning = [
      kropp.beskrivning || i.text || '',
      i.transkript && i.transkript !== i.text ? `\n\nOrdagrant inspelat:\n${i.transkript}` : '',
      `\n\nIdé #${i.id} ur Backiss idélåda, inlämnad av ${i.skapad_av || 'okänd'} ${i.skapad}.`,
    ].join('');

    try {
      // Argumenten går som array – texten är talad och inte skriven av någon,
      // och ska aldrig kunna tolkas som flaggor av skalet.
      const { stdout } = await kor(
        BACKLOG,
        [
          'task', 'add',
          '--project', projekt,
          '--title', rubrik,
          '--description', beskrivning,
          '--label', 'idelada',
          // Etiketten är hur byggaren hittar sina uppgifter: scripts/bygg-ideer.mjs
          // frågar Backlog efter `claude` respektive `codex`.
          '--label', utforare,
          '--source', 'hak-idelada',
          '--type', ettAv(kropp.typ, ['task', 'bug', 'issue', 'improvement', 'feature', 'chore', 'spike'], 'Typ') || 'task',
          '--as', `human:${medlem.anvandarnamn}`,
          '--json',
        ],
        { timeout: 20000 }
      );
      const skapad = JSON.parse(stdout);
      const ref = skapad.seq ? `${skapad.project?.alias || projekt}-${skapad.seq}` : skapad.id;
      uppdatera('ide', i.id, {
        status: 'skickad',
        backlog_projekt: projekt,
        backlog_ref: ref,
        skickad_tid: nu(),
        skickad_av: medlem.namn,
        utforare,
      });
      revidera({ medlem, handelse: 'skickade idé till Backlog', objekt: ref, detalj: rubrik });
      svar(res, 200, { ...hamtaIde(i.id), utskrift: stdout.trim().slice(0, 500) });
    } catch (e) {
      throw fel(502, `Backlog svarade inte: ${String(e.stderr || e.message || e).slice(0, 300)}`);
    }
  }),

  /**
   * Rapporten: vad som faktiskt gjordes.
   *
   * VARFÖR VARJE IDÉ FÅR EN. Den som talar in en idé i liften hör annars
   * aldrig av systemet igen. Idén försvinner in i en backlog, något byggs
   * kanske, och nästa gång hen ser appen är den förändrad utan att någon
   * sagt att det var hens förtjänst – eller oförändrad utan att någon
   * sagt varför. Båda tystnaderna lär folk att det inte är lönt att
   * lämna en idé.
   *
   * Rapporten skrivs av den som byggt — en människa, eller agenten genom
   * scripts/bygg-ideer.mjs — och den är inte ett kvitto utan en fråga:
   * blev det det du menade? Svaret ger `/svar` nedan.
   */
  rutt('POST', '/api/ideer/:id/rapport', 'medlem', ({ res, param, kropp, medlem }) => {
    if (!far(medlem, 'utveckling'))
      throw fel(403, 'Bara den som byggt rapporterar');
    const i = hamtaIde(param.id);
    if (!i) throw fel(404, 'Idén finns inte');
    const text = kravTxt(kropp.text, 'Rapport', 4000);
    uppdatera('ide', i.id, {
      status: 'levererad',
      rapport: text,
      rapport_tid: nu(),
      rapport_av: medlem.namn,
      utforare: ettAv(kropp.utforare, UTFORARE, 'Utförare') || i.utforare || undefined,
      // Ett nytt varv börjar med blankt svar: det gamla "gör om" hör till
      // förra rapporten och ska inte stå kvar som dom över den nya.
      svar: null,
      svar_tid: null,
      svar_av: null,
    });
    svar(res, 200, hamtaIde(i.id));
  }),

  /**
   * Inlämnarens svar: blev det bra, eller ska något göras om?
   *
   * Det är den som lämnade idén som svarar. Hen vet vad hen menade, och
   * ingen annan kan avgöra om bygget träffade det. Utvecklaren får svara
   * också, för idéer som kommer från ett funktionskonto som ingen läser.
   *
   * Ett "gör om" nollar backlog-referensen. Då går idén att exekvera på
   * nytt, och rundräknaren visar hur många varv den gått — en idé på
   * tredje varvet var inte förstådd från början.
   */
  rutt('POST', '/api/ideer/:id/svar', 'medlem', ({ res, param, kropp, medlem }) => {
    const i = hamtaIde(param.id);
    if (!i) throw fel(404, 'Idén finns inte');
    if (i.skapad_av_id !== medlem.id && !far(medlem, 'utveckling'))
      throw fel(403, 'Bara den som lämnade idén svarar på rapporten');
    if (!i.rapport) throw fel(409, 'Det finns ingen rapport att svara på än');
    const godkant = kropp.ok === true || kropp.ok === 'true';
    const text = txt(kropp.text, 2000);
    if (!godkant && !text) throw fel(400, 'Skriv vad som ska göras om');
    uppdatera('ide', i.id, {
      status: godkant ? 'godkand' : 'gor_om',
      svar: text || null,
      svar_tid: nu(),
      svar_av: medlem.namn,
      ...(godkant ? {} : { backlog_ref: null, rundor: (i.rundor || 0) + 1 }),
    });
    svar(res, 200, hamtaIde(i.id));
  }),
];
