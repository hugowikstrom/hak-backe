// Idélådan: skriv eller prata in en idé.
//
// INGENTING HÄNDER AV SIG SJÄLVT. En inlämnad idé blir liggande tills en
// människa har läst den, och det är administratören som *exekverar* den,
// alltså lägger den i Backlog där den blir byggd. Den som talar in "vi
// borde kunna sälja säsongskort i appen" ska inte riskera att det byggs i
// natt för att hen sa det högt.
//
// Granskning och exekvering är därför två olika saker, och två olika
// behörigheter: styrelsen och de ansvariga läser, svarar och avfärdar;
// bara den som ska bygga – utvecklaren eller administratören – trycker
// på Exekvera.
import { useEffect, useRef, useState } from 'react';
import { useInspelning } from '../../delad/inspelning.js';
import { api } from '../api.js';
import { useJag } from '../app.jsx';
import { Bricka, Kort, Lada, Nyckeltal, Text, Tomt, useHamta, useNotis, Val, Vanta } from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { far, tidpunkt } from '../nytta.js';

const KATEGORINAMN = {
  backen: 'Backen', fiket: 'Fiket', uthyrning: 'Uthyrningen',
  traning: 'Träningen', ekonomi: 'Ekonomi', ovrigt: 'Övrigt',
};
const STATUS = {
  ny: { namn: 'Ny', farg: 'varning' },
  granskad: { namn: 'Läst', farg: 'info' },
  skickad: { namn: 'Byggs', farg: 'info' },
  levererad: { namn: 'Väntar på ditt svar', farg: 'varning' },
  godkand: { namn: 'Klar', farg: 'ok' },
  gor_om: { namn: 'Görs om', farg: 'fara' },
  avfard: { namn: 'Avfärdad', farg: '' },
};
// "Väntar på ditt svar" gäller den som lämnade idén. Alla andra såg
// samma ord och trodde att frågan var ställd till dem.
const statusnamn = (ide, jag) =>
  ide.status === 'levererad' && ide.skapad_av_id !== jag?.id
    ? 'Väntar på inlämnarens svar'
    : STATUS[ide.status]?.namn;
const UTFORARNAMN = { claude: 'Claude', codex: 'Codex', manuell: 'För hand' };
// En idé som beställts men inte rapporterats, eller rapporterats men inte
// besvarats, är inte klar. Används för att veta när Exekvera ska visas.
const PAGANG = new Set(['skickad', 'levererad']);

export function Ideer() {
  const jag = useJag();
  const notis = useNotis();
  const lista = useHamta(() => api.hamta('/api/ideer'));
  const [valt, sattValt] = useState(null);
  // Utvecklaren får ändra fritt: hen ska bygga idén och behöver kunna
  // rätta ett transkript som hörde fel innan arbetet beställs.
  const far_granska = far(jag, 'utveckling') || far(jag, 'bemanning') || far(jag, 'medlemsregister');
  // Att exekvera är att beställa arbete, och beställningen hör ihop med
  // utförandet. Behörigheten bärs av administratören och av den som har
  // uppdraget utvecklare – se BEHORIGHETER i server/behorighet.mjs.
  const far_exekvera = far(jag, 'utveckling');

  if (lista.laddar && !lista.data) return <Vanta />;
  const ideer = lista.data.ideer;

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Idélådan</h1>
          <div className="undertext">
            Skriv eller prata in. Ingen idé är för liten – styrelsen läser och skickar vidare till Backlog.
          </div>
        </div>
      </div>

      <div className="tva">
        <NyIde
          kategorier={lista.data.kategorier}
          klar={(i) => {
            lista.uppdatera();
            notis(i.transkript ? 'Tack! Inspelningen är uppskriven.' : 'Tack för idén!');
          }}
        />

        <Kort>
          <div className="rad gap-16 hopp">
            <Nyckeltal etikett="Nya" varde={ideer.filter((i) => i.status === 'ny').length} farg="varning" />
            <Nyckeltal etikett="Lästa" varde={ideer.filter((i) => i.status === 'granskad').length} />
            <Nyckeltal etikett="Exekverade" varde={ideer.filter((i) => i.status === 'skickad').length} farg="ok" />
          </div>
          <p className="liten svag" style={{ marginTop: 10, marginBottom: 0 }}>
            Inspelningen sparas som ljudfil och skrivs av ordagrant av husets egen tal-till-text. Både ljudet och
            den ordagranna texten finns kvar även om någon putsar texten efteråt.
          </p>
        </Kort>
      </div>

      <Kort titel="Inkomna idéer" undertext={`${ideer.length} stycken`} tat>
        <Tabell
          rader={ideer}
          maxhojd="55vh"
          tomtext="Ingen idé ännu. Var först."
          vidKlick={(i) => sattValt(i)}
          kolumner={[
            { falt: 'skapad', rubrik: 'När', visa: (i) => <span className="num">{tidpunkt(i.skapad)}</span> },
            {
              falt: 'rubrik', rubrik: 'Idé',
              visa: (i) => (
                <div className="kolumn" style={{ gap: 1 }}>
                  <strong>{i.rubrik || (i.text || i.transkript || '').slice(0, 60)}</strong>
                  <span className="liten svag">{(i.text || i.transkript || '').slice(0, 90)}</span>
                </div>
              ),
            },
            { falt: 'kategori', rubrik: 'Gäller', visa: (i) => KATEGORINAMN[i.kategori] || i.kategori },
            { falt: 'skapad_av', rubrik: 'Av' },
            { falt: 'ljudfil', rubrik: 'Ljud', visa: (i) => (i.ljudfil ? <Bricka>🎤</Bricka> : '') },
            { falt: 'status', rubrik: 'Status', visa: (i) => <Bricka farg={STATUS[i.status]?.farg}>{statusnamn(i, jag)}</Bricka> },
            { falt: 'backlog_ref', rubrik: 'Backlog', visa: (i) => (i.backlog_ref ? <span className="num">{i.backlog_ref}</span> : '–') },
          ]}
        />
      </Kort>

      {valt && (
        <IdeLada
          ide={valt}
          farGranska={far_granska}
          farExekvera={far_exekvera}
          stang={() => sattValt(null)}
          uppdaterat={() => { lista.uppdatera(); sattValt(null); }}
        />
      )}
    </>
  );
}

function NyIde({ kategorier, klar }) {
  const notis = useNotis();
  const [text, sattText] = useState('');
  const [rubrik, sattRubrik] = useState('');
  const [kategori, sattKategori] = useState('ovrigt');
  const [skickar, sattSkickar] = useState(false);
  const { spelar, ljud, sekunder, fel: mikrofel, starta: startaInspelning, stoppa, nollstall } = useInspelning();
  // Avskriften görs direkt när man slutar prata, inte först vid inlämning.
  // Tal-till-text hör fel ibland, och transkriptet behålls som inlämnarens
  // ordagranna ord — hörde den fel stod felet kvar som något man sagt.
  const [avskrift, sattAvskrift] = useState(null);
  const [skriverAv, sattSkriverAv] = useState(false);

  useEffect(() => mikrofel && notis(mikrofel, 'fel'), [mikrofel]);

  const stoppaOchSkriva = async () => {
    const inspelat = await stoppa();
    if (!inspelat) return;
    sattSkriverAv(true);
    try {
      const r = await api.skapa('/api/ideer/avskrift', { ljud: inspelat, sekunder });
      sattAvskrift(r);
      if (r.text) sattText((t) => (t ? `${t}\n${r.text}` : r.text));
      else notis(r.fel ? `Kunde inte skriva av: ${r.fel}` : 'Inget hördes.', 'varning');
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSkriverAv(false);
    }
  };

  const skicka = async () => {
    sattSkickar(true);
    try {
      const i = await api.skapa('/api/ideer', {
        rubrik: rubrik || null,
        text: text || null,
        kategori,
        // Är ljudet redan avskrivet räcker filnamnet: servern minns vad
        // den hörde, och slipper fråga tal-till-texten en andra gång om
        // samma inspelning. Se minnsAvskrift() i server/tal.mjs.
        ...(avskrift ? { ljudfil: avskrift.ljudfil } : { ljud }),
        sekunder: avskrift || ljud ? sekunder : null,
      });
      sattText('');
      sattRubrik('');
      sattAvskrift(null);
      nollstall();
      if (i.stt_fel) notis(`Ljudet sparades, men kunde inte skrivas av: ${i.stt_fel}`, 'fel');
      klar(i);
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSkickar(false);
    }
  };

  return (
    <Kort titel="Ny idé" undertext="Skriv, eller håll in och prata">
      <div className="faltrad">
        <Text etikett="Rubrik (frivillig)" varde={rubrik} satt={sattRubrik} placeholder="Vad handlar det om?" />
        <Val
          etikett="Gäller"
          varde={kategori}
          satt={sattKategori}
          tomtext={null}
          poster={kategorier.map((k) => ({ varde: k, text: KATEGORINAMN[k] || k }))}
        />
      </div>
      <label className="falt">
        <span>Idén</span>
        <textarea
          rows={4}
          value={text}
          onChange={(e) => sattText(e.target.value)}
          placeholder="Skriv här, eller spela in och se vad som hördes."
        />
      </label>
      {avskrift?.text && (
        <p className="liten svagare" style={{ marginTop: -4 }}>
          Så här hördes det. Rätta fritt – inspelningen följer med ändå, och
          det ordagranna sparas orört.
        </p>
      )}

      <div className="rad hopp">
        {spelar ? (
          <button className="fara" onClick={stoppaOchSkriva}>
            ⏹ Stoppa ({sekunder} s)
          </button>
        ) : (
          <button onClick={startaInspelning} disabled={skriverAv}>
            {avskrift ? '🎤 Spela in mer' : '🎤 Spela in'}
          </button>
        )}
        {skriverAv && <span className="liten svag">Skriver av …</span>}
        {ljud && !spelar && (
          <>
            <audio controls src={ljud} style={{ height: 32 }} />
            <button className="tom" onClick={() => { nollstall(); sattAvskrift(null); }}>
              Ta bort inspelningen
            </button>
          </>
        )}
        <span className="vaxa" />
        <button className="primar" disabled={skickar || (!text.trim() && !ljud)} onClick={skicka}>
          {skickar ? 'Skickar …' : 'Lämna in'}
        </button>
      </div>
    </Kort>
  );
}

function IdeLada({ ide, farGranska, farExekvera, stang, uppdaterat }) {
  const notis = useNotis();
  const jag = useJag();
  // Det är den som lämnade idén som avgör om bygget blev det hen menade.
  // Utvecklaren får svara också, för idéer från ett funktionskonto som
  // ingen läser.
  const minEgen = ide.skapad_av_id === jag?.id;
  const farSvara = ide.status === 'levererad' && (minEgen || farExekvera);

  const svara = async (ok) => {
    try {
      await api.skapa(`/api/ideer/${ide.id}/svar`, { ok, text: ok ? undefined : f.gorom });
      notis(ok ? 'Tack. Idén är klar.' : 'Noterat — den görs om.');
      uppdaterat();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };
  const projekt = useHamta(() => api.hamta('/api/ideer/backlog/projekt'));
  const [f, sattF] = useState({
    rubrik: ide.rubrik || (ide.text || ide.transkript || '').slice(0, 80),
    text: ide.text || '',
    anteckning: ide.anteckning || '',
    projekt: ide.backlog_projekt || 'inbox',
    utforare: ide.utforare || 'claude',
    rapport: ide.rapport || '',
    gorom: '',
  });
  const satt = (k) => (v) => sattF((g) => ({ ...g, [k]: v }));

  const spara = async (extra = {}) => {
    try {
      await api.spara(`/api/ideer/${ide.id}`, { rubrik: f.rubrik, text: f.text, anteckning: f.anteckning, ...extra });
      uppdaterat();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  return (
    <Lada
      bred
      titel={ide.rubrik || 'Idé'}
      stang={stang}
      fot={
        <>
          {!PAGANG.has(ide.status) && farGranska && (
            <button className="fara" onClick={() => spara({ status: 'avfard' })}>Avfärda</button>
          )}
          <span className="vaxa" />
          {/* Spara märker en NY idé som läst – när den som läser är någon som
              granskar. Förut sattes "Läst" alltid: även när inlämnaren
              rättade ett stavfel i sin egen idé, och även på en idé som
              redan var klar. */}
          <button onClick={() => spara(farGranska && ide.status === 'ny' && !minEgen ? { status: 'granskad' } : {})}>Spara</button>
          {/* Rapporten skrivs när bygget är gjort. Knappen finns bara när
              det finns något att rapportera om. */}
          {farExekvera && PAGANG.has(ide.status) && (
            <button
              disabled={!f.rapport.trim()}
              onClick={async () => {
                try {
                  await api.skapa(`/api/ideer/${ide.id}/rapport`, { text: f.rapport, utforare: f.utforare });
                  notis('Rapporten är skickad. Nu är det inlämnaren som svarar.');
                  uppdaterat();
                } catch (e) {
                  notis(e.message, 'fel');
                }
              }}
            >
              {ide.rapport ? 'Ny rapport' : 'Rapportera'}
            </button>
          )}
          {!PAGANG.has(ide.status) && farExekvera && (
            <button
              className="primar"
              onClick={async () => {
                try {
                  const r = await api.skapa(`/api/ideer/${ide.id}/backlog`, {
                    rubrik: f.rubrik, beskrivning: f.text, projekt: f.projekt, utforare: f.utforare,
                  });
                  notis(`Exekverad: ${UTFORARNAMN[r.utforare] || r.utforare} bygger den, Backlog ${r.backlog_ref}.`);
                  uppdaterat();
                } catch (e) {
                  notis(e.message, 'fel');
                }
              }}
            >
              {ide.rundor ? 'Exekvera igen' : 'Exekvera'}
            </button>
          )}
        </>
      }
    >
      {farSvara && (
        <div className="svarsruta">
          <h4>{minEgen ? 'Blev det som du menade?' : 'Väntar på inlämnarens svar'}</h4>
          <p className="liten svag">
            {ide.rapport_av} rapporterade vad som gjordes. Läs det nedan och svara.
          </p>
          <label className="falt">
            <span>Om något ska göras om – vad?</span>
            <textarea rows={2} value={f.gorom} onChange={(e) => satt('gorom')(e.target.value)} />
          </label>
          <div className="rad">
            <button className="primar" onClick={() => svara(true)}>Det blev bra</button>
            <button className="fara" disabled={!f.gorom.trim()} onClick={() => svara(false)}>
              Gör om
            </button>
          </div>
        </div>
      )}

      <div className="rad hopp">
        <Bricka farg={STATUS[ide.status]?.farg}>{statusnamn(ide, jag)}</Bricka>
        <Bricka>{KATEGORINAMN[ide.kategori] || ide.kategori}</Bricka>
        <span className="liten svag">Inlämnad {tidpunkt(ide.skapad)} av {ide.skapad_av}</span>
        {ide.sida && <Bricka>Från {ide.sida}</Bricka>}
        {ide.backlog_ref && <Bricka farg="ok">Backlog {ide.backlog_ref}</Bricka>}
        {ide.utforare && <Bricka>{UTFORARNAMN[ide.utforare] || ide.utforare}</Bricka>}
        {!!ide.rundor && <Bricka farg="varning">Varv {ide.rundor + 1}</Bricka>}
      </div>

      {ide.ljudfil && (
        <div>
          <h4>Inspelning</h4>
          <audio controls src={`/api/ideer/${ide.id}/ljud`} style={{ width: '100%' }} />
        </div>
      )}

      {ide.transkript && (
        <div>
          <h4>Ordagrant uppskrivet</h4>
          <p className="brodtext" style={{ background: 'var(--yta-3)', padding: 10, borderRadius: 6 }}>{ide.transkript}</p>
          <p className="liten svagare">Den här texten ändras aldrig – den är inlämnarens egna ord.</p>
        </div>
      )}

      <Text etikett="Rubrik" varde={f.rubrik} satt={satt('rubrik')} />
      <label className="falt">
        <span>Idén, som den ska stå i Backlog</span>
        <textarea rows={5} value={f.text} onChange={(e) => satt('text')(e.target.value)} />
      </label>
      {/* Fältet hette "Styrelsens anteckning" och lät som en intern rad.
          Det är samma kolumn som projektsidan publicerar under rubriken
          "Svar" för varje inloggad medlem – inklusive den som lämnade
          idén. Ett fält som betyder två saker på två sidor skrivs förr
          eller senare som det ena och läses som det andra. */}
      <label className="falt">
        <span>Svar till den som lämnat idén</span>
        <textarea rows={2} value={f.anteckning} onChange={(e) => satt('anteckning')(e.target.value)} />
      </label>
      <p className="liten svag" style={{ marginTop: -4 }}>
        Syns för inlämnaren. Lämnades idén på projektsidan syns svaret där för inloggade
        medlemmar — skriv det som ett svar och inte som en intern anteckning.
      </p>
      {farExekvera && ide.status !== 'skickad' && (
        <Val
          etikett="Backlogprojekt"
          varde={f.projekt}
          satt={satt('projekt')}
          tomtext={null}
          poster={(projekt.data || [{ alias: 'inbox', name: 'Inkorg' }]).map((p) => ({
            varde: p.alias || p,
            text: `${p.alias || p}${p.name ? ` – ${p.name}` : ''}`,
          }))}
        />
      )}
      {farExekvera && (
        <Val
          etikett="Vem bygger den"
          varde={f.utforare}
          satt={satt('utforare')}
          tomtext={null}
          poster={[
            { varde: 'claude', text: 'Claude' },
            { varde: 'codex', text: 'Codex' },
            { varde: 'manuell', text: 'För hand' },
          ]}
        />
      )}

      {/* Rapporten: vad som faktiskt gjordes. Står under idén, för den
          läses i det sammanhanget — "blev det det jag menade?" */}
      {ide.rapport && (
        <div>
          <h4>Vad som gjordes</h4>
          <p className="brodtext" style={{ background: 'var(--yta-3)', padding: 10, borderRadius: 6 }}>{ide.rapport}</p>
          <p className="liten svagare">
            {ide.rapport_av} · {tidpunkt(ide.rapport_tid)}
            {ide.utforare ? ` · ${UTFORARNAMN[ide.utforare] || ide.utforare}` : ''}
          </p>
        </div>
      )}
      {ide.svar && (
        <div>
          <h4>{ide.status === 'godkand' ? 'Inlämnarens svar' : 'Ska göras om'}</h4>
          <p className="brodtext">{ide.svar}</p>
          <p className="liten svagare">{ide.svar_av} · {tidpunkt(ide.svar_tid)}</p>
        </div>
      )}
      {farExekvera && PAGANG.has(ide.status) && (
        <label className="falt">
          <span>Rapport: vad gjordes?</span>
          <textarea rows={4} value={f.rapport} onChange={(e) => satt('rapport')(e.target.value)} />
        </label>
      )}
    </Lada>
  );
}
