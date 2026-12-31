// Projektsidan: vad klubben bygger, varför, och var det står.
//
// Mottagaren är den medlem som *inte* är insatt. Därför är ordningen
// omvänd mot en vanlig projektsida: syftet och filmerna först, delarna
// som kort man kan öppna, och formalia — tidplan, kravspecifikation,
// rapporter till styrelsen — längst ned under en egen rubrik.
//
// Sidan går att läsa utan inloggning. Att lämna en idé gör det inte, och
// den som inte är inloggad får veta varför i stället för att mötas av en
// knapp som inte gör något.
import { useEffect, useState } from 'react';
import { useInspelning } from '../../delad/inspelning.js';
import { api } from '../api.js';
import { useJag } from '../app.jsx';
import { Textning, Bricka, Falt, Kort, Lada, Ruta, Text, Tomt, useHamta, useNotis, Val, Vanta } from '../delar/bitar.jsx';
import { langDatum } from '../nytta.js';

const STATUSFARG = {
  ide: 'svag',
  planerad: '',
  byggs: 'info',
  provas: 'varning',
  i_drift: 'ok',
};

// Samma ordning som serverns STATUSAR. Står här och inte hämtas, för
// dellådan hämtar en del och inte hela sidan.
const STATUSNAMN = {
  ide: 'Idé',
  planerad: 'Planerad',
  byggs: 'Byggs',
  provas: 'Provas',
  i_drift: 'I drift',
};

export function Projekt() {
  const jag = useJag();
  const { data, laddar, uppdatera } = useHamta(() => api.hamta('/api/projekt'));
  const [oppen, sattOppen] = useState(null);
  const [visaFormalia, sattVisaFormalia] = useState(false);

  if (laddar && !data) return <Vanta />;
  if (!data) return <Tomt>Projektsidan kunde inte läsas.</Tomt>;

  const text = (nyckel) => data.texter.find((t) => t.nyckel === nyckel);
  const syfte = text('syfte');
  const ovriga = data.texter.filter((t) => t.nyckel !== 'syfte');
  const idrift = data.delar.filter((d) => d.status === 'i_drift').length;

  return (
    <>
      {/* ---- Vad det här är ---- */}
      <section className="projekthuvud">
        <span className="etikett">{data.forening.namn}</span>
        <h1>{syfte?.rubrik || 'Projektet'}</h1>
        {syfte && <Stycken text={syfte.text} klass="ingress" />}
        {data.film && (
          <video
            className="projektfilm oversikt"
            controls
            preload="metadata"
            poster={`/api/hjalp/affisch/${data.film.nyckel}`}
            src={`/api/hjalp/film/${data.film.nyckel}`}
          >
            <Textning src={data.film.textning} />
          </video>
        )}
        <div className="rad gap-8 hopp" style={{ marginTop: 4 }}>
          <Bricka farg="ok">{idrift} delar i drift</Bricka>
          <Bricka>{data.delar.length} totalt</Bricka>
          {!data.inloggad && (
            <span className="liten svag">Du läser utan att vara inloggad — det går bra.</span>
          )}
        </div>
      </section>

      {/* ---- Delarna ---- */}
      <Kort
        titel="Så här är det byggt"
        undertext="Tryck på den del du är nyfiken på. De flesta har en film."
        tat
      >
        <div className="delrutnat">
          {data.delar.map((d) => (
            <Delkort key={d.nyckel} d={d} oppna={() => sattOppen(d.nyckel)} />
          ))}
        </div>
      </Kort>

      {/* ---- Varför, bidra, avgränsning ---- */}
      <div className="tva">
        {ovriga.map((t) => (
          <Kort key={t.nyckel} titel={t.rubrik}>
            <Stycken text={t.text} />
            {t.nyckel === 'bidra' && !data.inloggad && (
              <div className="meddelande info" style={{ marginTop: 8 }}>
                Logga in för att lämna en idé. Har du inget konto — hör av dig till
                backansvarig, eller prata med någon i styrelsen.
              </div>
            )}
          </Kort>
        ))}
      </div>

      {/* ---- Formalia, för den som vill ---- */}
      <Kort
        titel="Tidplan och dokument"
        undertext="För styrelsen och den som vill läsa noggrant"
        verktyg={
          <button className="liten" onClick={() => sattVisaFormalia((v) => !v)}>
            {visaFormalia ? 'Dölj' : 'Visa'}
          </button>
        }
      >
        {visaFormalia ? (
          <Formalia delar={data.delar} inloggad={data.inloggad} />
        ) : (
          <p className="svag" style={{ margin: 0 }}>
            Kravspecifikation, tidplan och rapporter till styrelsen — som PDF.
          </p>
        )}
      </Kort>

      {oppen && (
        <Del
          nyckel={oppen}
          stang={() => sattOppen(null)}
          andrat={uppdatera}
          jag={jag}
        />
      )}
    </>
  );
}

/** Blankrad blir nytt stycke. Texterna skrivs av människor, inte i markdown. */
const Stycken = ({ text, klass }) => (
  <>
    {String(text || '')
      .split(/\n\s*\n/)
      .filter(Boolean)
      .map((s, i) => (
        <p key={i} className={klass}>{s}</p>
      ))}
  </>
);

function Delkort({ d, oppna }) {
  return (
    <button className="delkort" onClick={oppna}>
      <header>
        <Bricka farg={STATUSFARG[d.status]}>{d.statusnamn}</Bricka>
        {d.film && <span className="liten svag">▶ film</span>}
        {d.ideer > 0 && <span className="liten svag">{d.ideer} idéer</span>}
      </header>
      <h3>{d.rubrik}</h3>
      <p>{d.sammanfattning}</p>
    </button>
  );
}

// ---------------------------------------------------------------------------
// En del: film, text, och idéerna som lämnats vid den
// ---------------------------------------------------------------------------

function Del({ nyckel, stang, andrat, jag }) {
  const { data, laddar, uppdatera } = useHamta(() => api.hamta(`/api/projekt/del/${nyckel}`), [nyckel]);
  const [andrar, sattAndrar] = useState(false);

  if (laddar && !data) return <Lada titel="Hämtar …" stang={stang} bred><Vanta /></Lada>;
  if (!data) return null;

  return (
    <Lada
      titel={data.rubrik}
      stang={stang}
      bred
      fot={
        <>
          {data.far_andra && (
            <button onClick={() => sattAndrar((v) => !v)}>
              {andrar ? 'Dölj läget' : 'Ändra läget'}
            </button>
          )}
          <span className="vaxa" />
          <button className="primar" onClick={stang}>Stäng</button>
        </>
      }
    >
      <div className="rad gap-8 hopp" style={{ marginBottom: 10 }}>
        <Bricka farg={STATUSFARG[data.status]}>{data.statusnamn}</Bricka>
        {data.driftsatt && <Bricka farg="ok">I drift sedan {langDatum(data.driftsatt)}</Bricka>}
        {!data.modul_pa && <Bricka farg="varning">Inte påslagen hos er</Bricka>}
      </div>

      {andrar && (
        <Lage del={data} klar={() => { sattAndrar(false); uppdatera(); andrat(); }} />
      )}

      {data.film && (
        <video
          className="projektfilm"
          controls
          preload="metadata"
          poster={`/api/hjalp/affisch/${data.film.nyckel}`}
          src={`/api/hjalp/film/${data.film.nyckel}`}
        >
          <Textning src={data.film.textning} />
        </video>
      )}

      {data.varfor && (
        <div className="box-varfor">
          <span className="etikett">Varför</span>
          <Stycken text={data.varfor} />
        </div>
      )}
      <Stycken text={data.text} />

      <Ideer del={data} uppdatera={() => (uppdatera(), andrat())} jag={jag} />
    </Lada>
  );
}

/**
 * Delens läge: status och de datum gantt-vyn ritar.
 *
 * Fanns inte förrän nu, och det var ett hål med en följd: statusen sätts
 * en gång när delen sås ur katalogen och kunde sedan aldrig ändras. En del
 * som stod som "Byggs" i maj stod kvar som "Byggs" i december, för
 * rutten fanns men ingen knapp ledde dit. Sidan hävdar på två ställen att
 * "datumen är förslag tills styrelsen beslutat dem" — nu går det att
 * besluta dem.
 */
function Lage({ del, klar }) {
  const notis = useNotis();
  const [f, sattF] = useState({
    status: del.status,
    planerad_start: del.planerad_start || '',
    planerad_klar: del.planerad_klar || '',
    provas_fran: del.provas_fran || '',
    driftsatt: del.driftsatt || '',
    beslutad: !!del.beslutad,
  });
  const [sparar, sattSparar] = useState(false);
  const satt = (k) => (v) => sattF((g) => ({ ...g, [k]: v }));

  const spara = async () => {
    sattSparar(true);
    try {
      await api.spara(`/api/projekt/del/${del.nyckel}`, {
        status: f.status,
        planerad_start: f.planerad_start || null,
        planerad_klar: f.planerad_klar || null,
        provas_fran: f.provas_fran || null,
        driftsatt: f.driftsatt || null,
        beslutad: f.beslutad,
      });
      notis('Läget är sparat');
      klar();
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSparar(false);
    }
  };

  return (
    <section className="box-varfor" style={{ marginBottom: 12 }}>
      <span className="etikett">Läge och tidplan</span>
      <Val
        etikett="Status"
        varde={f.status}
        satt={satt('status')}
        tomtext={null}
        poster={Object.entries(STATUSNAMN).map(([varde, text]) => ({ varde, text }))}
      />
      <div className="faltrad">
        <Text etikett="Planerad start" typ="date" varde={f.planerad_start} satt={satt('planerad_start')} />
        <Text etikett="Planerad klar" typ="date" varde={f.planerad_klar} satt={satt('planerad_klar')} />
      </div>
      <div className="faltrad">
        <Text etikett="Provas från" typ="date" varde={f.provas_fran} satt={satt('provas_fran')} />
        <Text etikett="Driftsatt" typ="date" varde={f.driftsatt} satt={satt('driftsatt')} />
      </div>
      <Ruta etikett="Datumen är beslutade av styrelsen" pa={f.beslutad} satt={satt('beslutad')} />
      <div className="knapprad" style={{ marginTop: 8 }}>
        <button className="primar" disabled={sparar} onClick={spara}>
          {sparar ? 'Sparar …' : 'Spara läget'}
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Idéerna: skriv, eller prata in
// ---------------------------------------------------------------------------

function Ideer({ del, uppdatera, jag }) {
  const notis = useNotis();
  const [text, sattText] = useState('');
  const [arbetar, sattArbetar] = useState(false);
  const { spelar, ljud, sekunder, fel: mikrofel, starta, stoppa, nollstall } = useInspelning();

  useEffect(() => { if (mikrofel) notis(mikrofel, 'fel'); }, [mikrofel]);

  // Ljudet kommer tillbaka asynkront efter stoppet. Så fort det finns
  // skickas idén iväg – den som pratat in något ska inte behöva trycka en
  // gång till för att det ska hända något.
  useEffect(() => {
    if (!ljud) return;
    skicka({ ljud, sekunder });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ljud]);

  const skicka = async (extra = {}) => {
    if (!text.trim() && !extra.ljud) return notis('Skriv eller prata in något först', 'fel');
    sattArbetar(true);
    try {
      await api.skapa('/api/ideer', {
        text: text.trim() || null,
        kategori: 'ovrigt',
        projektdel_id: del.id,
        rubrik: del.rubrik,
        ...extra,
      });
      sattText('');
      nollstall();
      notis('Tack — den är inlämnad och läses av en människa');
      uppdatera();
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattArbetar(false);
    }
  };

  return (
    <section className="ideruta">
      <h4>Vad tycker du om den här delen?</h4>
      {jag ? (
        <>
          <p className="liten svag" style={{ margin: '0 0 8px' }}>
            Saknas något? Är det krångligt? En halv minut räcker, och du behöver inte
            formulera dig fint.
          </p>
          <Falt etikett="">
            <textarea
              rows={2}
              value={text}
              onChange={(e) => sattText(e.target.value)}
              placeholder="Skriv här, eller tryck Prata in"
              disabled={spelar}
            />
          </Falt>
          <div className="knapprad">
            <button
              className={spelar ? 'fara' : ''}
              disabled={arbetar}
              onClick={spelar ? stoppa : starta}
            >
              {spelar ? `■ Stoppa och skicka (${sekunder} s)` : '🎤 Prata in'}
            </button>
            <button className="primar" disabled={arbetar || spelar || !text.trim()} onClick={() => skicka()}>
              {arbetar ? 'Skickar …' : 'Skicka'}
            </button>
          </div>
        </>
      ) : (
        <div className="meddelande info">
          Logga in för att lämna en idé. Du kan läsa allt utan konto.
        </div>
      )}

      {del.ideer?.length > 0 && (
        <div className="idelista">
          {del.ideer.map((i) => (
            <Idepost key={i.id} ide={i} farAndra={del.far_andra} uppdatera={uppdatera} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * En inlämnad idé, och svaret på den.
 *
 * Svaret är hela löftet sidan ger: "en människa läser det här". Rutten
 * POST /api/projekt/ide/:id/svar fanns, men ingen klient hade en knapp
 * till den, så svarsrutan nedan kunde bara fyllas genom ett anrop för
 * hand. Den som lämnat en idé såg följaktligen aldrig något svar.
 */
function Idepost({ ide, farAndra, uppdatera }) {
  const notis = useNotis();
  const [svarar, sattSvarar] = useState(false);
  const [svar, sattSvar] = useState(ide.anteckning || '');
  const [sparar, sattSparar] = useState(false);

  const skicka = async () => {
    if (!svar.trim()) return notis('Skriv ett svar först', 'fel');
    sattSparar(true);
    try {
      await api.skapa(`/api/projekt/ide/${ide.id}/svar`, { svar: svar.trim(), status: 'granskad' });
      notis('Svaret är sparat och syns för den som lämnade idén');
      sattSvarar(false);
      uppdatera();
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSparar(false);
    }
  };

  return (
    <article className={`idepost${ide.egen ? ' egen' : ''}`}>
      <header>
        <strong>{ide.skapad_av || 'Medlem'}</strong>
        <span className="liten svag">{String(ide.skapad).slice(0, 10)}</span>
        {ide.inspelad ? <Bricka farg="info">inspelad</Bricka> : null}
        {ide.egen && <Bricka farg="info">din</Bricka>}
        <span className="vaxa" />
        {farAndra && !svarar && (
          <button className="liten tom" onClick={() => sattSvarar(true)}>
            {ide.anteckning ? 'Ändra svaret' : 'Svara'}
          </button>
        )}
      </header>
      <p>{ide.text}</p>
      {ide.anteckning && !svarar && (
        <div className="svar">
          <span className="etikett">Svar</span>
          <p>{ide.anteckning}</p>
        </div>
      )}
      {svarar && (
        <div className="svar">
          <span className="etikett">Svar</span>
          <Falt etikett="">
            <textarea
              rows={2}
              value={svar}
              onChange={(e) => sattSvar(e.target.value)}
              placeholder="Vi tar med det här till nästa styrelsemöte."
            />
          </Falt>
          <p className="liten svag" style={{ margin: '0 0 6px' }}>
            Svaret syns för inlämnaren och för inloggade medlemmar här på sidan.
          </p>
          <div className="knapprad">
            <button className="tom liten" onClick={() => { sattSvarar(false); sattSvar(ide.anteckning || ''); }}>
              Avbryt
            </button>
            <button className="primar liten" disabled={sparar} onClick={skicka}>
              {sparar ? 'Sparar …' : 'Spara svaret'}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Tidplan och dokument
// ---------------------------------------------------------------------------

function Formalia({ delar, inloggad }) {
  const medDatum = delar.filter((d) => d.planerad_start || d.planerad_klar || d.driftsatt);
  // Gantt ritar bara det som har datum. Står nio delar i drift utan datum
  // ser diagrammet ut som ett projekt där ingenting hänt ännu – och det är
  // raka motsatsen till sanningen. Alltså säger vi vad som inte är ritat.
  const utanDatum = delar.length - medDatum.length;
  return (
    <div className="kolumn" style={{ gap: 14 }}>
      <Gantt delar={medDatum} />
      {!!utanDatum && !!medDatum.length && (
        <p className="liten svag" style={{ margin: '-8px 0 0' }}>
          {utanDatum} {utanDatum === 1 ? 'del har' : 'delar har'} inga datum och syns inte i
          diagrammet — {delar.filter((d) => d.status === 'i_drift' && !d.driftsatt).length} av dem
          är redan i drift.
        </p>
      )}
      <div>
        <h4>Dokument</h4>
        <p className="liten svag" style={{ margin: '0 0 8px' }}>
          Skrivs ut ur systemet och är alltid aktuella — de speglar sidan ovan.
        </p>
        <div className="knapprad">
          <a className="knapp" href="/api/projekt/dokument/kravspecifikation.pdf">Kravspecifikation (PDF)</a>
          <a className="knapp" href="/api/projekt/dokument/tidplan.pdf">Tidplan och gantt (PDF)</a>
          {inloggad && (
            <a className="knapp" href="/api/projekt/dokument/styrelserapport.pdf">Rapport till styrelsen (PDF)</a>
          )}
        </div>
        {!inloggad && (
          <p className="liten svag" style={{ marginTop: 6 }}>
            Rapporten till styrelsen kräver inloggning.
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Gantt i ren CSS-grid. Inget diagrambibliotek: staplarna är tolv kolumner
 * och en rad per del, och det är allt diagrammet behöver vara.
 */
function Gantt({ delar }) {
  if (!delar.length)
    return <Tomt>Tidplanen är inte satt ännu. Datumen beslutas av styrelsen.</Tomt>;

  const obeslutade = delar.filter((d) => !d.beslutad);
  const alla = delar.flatMap((d) => [d.planerad_start, d.planerad_klar, d.provas_fran, d.driftsatt]).filter(Boolean).sort();
  const fran = new Date(alla[0]);
  const till = new Date(alla[alla.length - 1]);
  const spann = Math.max(1, (till - fran) / 86400000);
  const andel = (d) => ((new Date(d) - fran) / 86400000 / spann) * 100;

  const manader = [];
  for (let d = new Date(fran.getFullYear(), fran.getMonth(), 1); d <= till; d.setMonth(d.getMonth() + 1))
    manader.push({ namn: d.toLocaleDateString('sv-SE', { month: 'short' }), vid: andel(d.toISOString().slice(0, 10)) });

  return (
    <div className="gantt">
      <div className="gantt-skala">
        {manader.map((m, i) => (
          <span key={i} style={{ left: `${Math.max(0, m.vid)}%` }}>{m.namn}</span>
        ))}
      </div>
      {delar.map((d) => {
        const start = d.planerad_start || d.provas_fran || d.driftsatt;
        const slut = d.driftsatt || d.planerad_klar || d.provas_fran || start;
        return (
          <div key={d.nyckel} className="gantt-rad">
            <span className="namn">{d.rubrik}</span>
            <span className="spar">
              <span
                className={`stapel ${d.status}`}
                style={{ left: `${andel(start)}%`, width: `${Math.max(2, andel(slut) - andel(start))}%` }}
                title={`${langDatum(start)} – ${langDatum(slut)}`}
              />
            </span>
          </div>
        );
      })}
      {/* Raden stod förut alltid, oavsett vad styrelsen gjort. Varje del
          bär sitt eget `beslutad`, och en plan som säger "förslag" om
          datum som ÄR beslutade underminerar de datum den vill att man
          ska planera efter. */}
      {obeslutade.length === 0 ? (
        <p className="liten svag" style={{ margin: '8px 0 0' }}>
          Datumen är beslutade av styrelsen.
        </p>
      ) : (
        <p className="liten svag" style={{ margin: '8px 0 0' }}>
          {obeslutade.length === delar.length
            ? 'Datumen är förslag tills styrelsen beslutat dem.'
            : `${obeslutade.length} av ${delar.length} ritade delar har datum som styrelsen `
              + 'ännu inte beslutat — de är förslag.'}
        </p>
      )}
    </div>
  );
}
