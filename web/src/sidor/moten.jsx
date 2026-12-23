// Möten: kallelsen, dagordningen, protokollet och justeringen.
//
// Sidan är byggd runt det sekreteraren faktiskt gör, i den ordning hen gör
// det. Ett möte går genom fyra lägen och vyn visar bara det som hör till
// läget man är i:
//
//   planerat  → sätt tid, plats och röstlängd, bygg dagordningen
//   kallat    → kallelsen har gått ut; dagordningen går fortfarande att röra
//   genomfört → skriv anteckningar under varje punkt, lägg in besluten
//   justerat  → läsvy. Här ändras ingenting mer.
//
// Det hade varit lättare att visa alla fält hela tiden. Men en sekreterare
// som sitter med datorn under mötet ska inte leta efter anteckningsfältet
// bland tolv andra, och en justerare ska inte kunna råka skriva i ett
// protokoll som redan är klart.
import { useMemo, useState } from 'react';
import { api } from '../api.js';
import { useJag } from '../app.jsx';
import {
  Bricka, Falt, Kort, Lada, Nyckeltal, Ruta, Text, Tomt, useHamta, useNotis, Val, Vanta,
} from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { idag, langDatum } from '../nytta.js';

const STATUSFARG = {
  planerat: '', kallat: 'info', genomfort: 'varning', justerat: 'ok', installt: 'fara',
};
const STATUSTEXT = {
  planerat: 'Planerat', kallat: 'Kallat', genomfort: 'Genomfört',
  justerat: 'Justerat', installt: 'Inställt',
};
const PUNKTSLAG = {
  punkt: 'Punkt', beslut: 'Beslutspunkt', rapport: 'Rapport', information: 'Information',
};
const UTFALL = { bifall: 'Bifall', avslag: 'Avslag', bordlagt: 'Bordlagt', aterremiss: 'Återremiss' };
const BESLUTSSTATUS = { oppet: 'Öppet', pagar: 'Pågår', klart: 'Klart', avskrivet: 'Avskrivet' };
const NARVARO = {
  narvarande: 'Närvarande', anmalt_forhinder: 'Anmält förhinder', franvarande: 'Frånvarande',
};

/** Dagar kvar. Negativt betyder att mötet varit. */
const dagarTill = (d) =>
  Math.round((new Date(`${d}T00:00:00`) - new Date(`${idag()}T00:00:00`)) / 86400000);

export function Moten() {
  const jag = useJag();
  const notis = useNotis();
  const { data, laddar, uppdatera } = useHamta(() => api.hamta('/api/moten'));
  const medlemmar = useHamta(() => api.hamta('/api/medlemmar'));
  const [oppet, sattOppet] = useState(null);
  const [nytt, sattNytt] = useState(false);

  if (laddar && !data) return <Vanta />;
  if (!data) return <Tomt>Mötena gick inte att hämta.</Tomt>;

  const { moten, far_skriva, slagnamn, frister } = data;
  const kommande = moten.filter((m) => m.datum >= idag() && m.status !== 'installt');
  const hallna = moten.filter((m) => m.datum < idag() || m.status === 'installt');

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Möten</h1>
          <div className="undertext">
            Kallelse, dagordning, protokoll och justering
          </div>
        </div>
        {far_skriva && (
          <button className="primar" onClick={() => sattNytt(true)}>Nytt möte</button>
        )}
      </div>

      {/* Nästa möte först och stort: det är det sekreteraren arbetar med.
          En lista där nästa möte ligger på rad fyra bland fjolårets
          protokoll är en lista man skrollar i varje gång. */}
      {!!kommande.length && (
        <NastaMote
          mote={kommande[kommande.length - 1]}
          frist={frister[kommande[kommande.length - 1].slag] ?? 7}
          oppna={() => sattOppet(kommande[kommande.length - 1].id)}
        />
      )}

      {kommande.length > 1 && (
        <Kort titel="Fler kommande möten" tat>
          <Moteslista moten={kommande.slice(0, -1)} oppna={sattOppet} slagnamn={slagnamn} />
        </Kort>
      )}

      <Kort
        titel={far_skriva ? 'Hållna möten' : 'Justerade protokoll'}
        undertext={far_skriva ? undefined : 'Protokollen blir läsbara när de är justerade.'}
        tat
      >
        {hallna.length
          ? <Moteslista moten={hallna} oppna={sattOppet} slagnamn={slagnamn} />
          : <Tomt>Inga möten ännu.</Tomt>}
      </Kort>

      {oppet && (
        <MotesLada
          id={oppet}
          medlemmar={medlemmar.data || []}
          stang={() => sattOppet(null)}
          uppdaterat={uppdatera}
        />
      )}
      {nytt && (
        <NyttMote
          slagnamn={slagnamn}
          frister={frister}
          medlemmar={medlemmar.data || []}
          jag={jag}
          stang={() => sattNytt(false)}
          klar={(m) => { sattNytt(false); uppdatera(); sattOppet(m.id); notis('Mötet är upplagt.'); }}
        />
      )}
    </>
  );
}

/**
 * Nästa möte, med det som är på väg att gå fel.
 *
 * Kallelsefristen räknas ner här och inte i en lista, för det är en sak man
 * måste se innan den passerat. Ett årsmöte som kallats för sent kan
 * upphävas, och det upptäcks annars på mötet.
 */
function NastaMote({ mote, frist, oppna }) {
  const kvar = dagarTill(mote.datum);
  const sen = !mote.kallelse_tid && kvar < frist;
  return (
    <Kort
      titel={mote.titel_visas}
      undertext={`${langDatum(mote.datum)}${mote.start ? ` kl ${mote.start}` : ''}${mote.plats ? ` · ${mote.plats}` : ''}`}
      verktyg={<button className="liten primar" onClick={oppna}>Öppna</button>}
    >
      <div className="rad hopp gap-16">
        <Nyckeltal etikett="Dagar kvar" varde={kvar} />
        <Nyckeltal etikett="Punkter" varde={mote.antal_punkter} />
        <Nyckeltal etikett="Kallade" varde={mote.narvarande} />
        {/* Kallelsen är ett ja eller nej och inte en siffra. Som
            `Nyckeltal` blev "Ej skickad" lika stort som antalet dagar och
            drog blicken från det som faktiskt är ett tal. */}
        <div className="nyckeltal">
          <span className="etikett">Kallelse</span>
          <div className="brickrad" style={{ marginTop: 4 }}>
            <Bricka farg={mote.kallelse_tid ? 'ok' : sen ? 'fara' : 'varning'}>
              {mote.kallelse_tid ? 'Skickad' : sen ? 'Sen' : 'Ej skickad'}
            </Bricka>
          </div>
        </div>
      </div>
      {sen && (
        <div className="meddelande fara">
          Kallelsen skulle ha gått ut senast {frist} dagar före mötet och det är {kvar} dagar kvar.
          Ett möte som kallats för sent kan behöva tas om.
        </div>
      )}
      {!mote.antal_punkter && (
        <div className="meddelande info liten">Dagordningen är tom. Öppna mötet och fyll i den.</div>
      )}
    </Kort>
  );
}

function Moteslista({ moten, oppna, slagnamn }) {
  return (
    <Tabell
      rader={moten}
      vidKlick={(m) => oppna(m.id)}
      kolumner={[
        {
          falt: 'datum',
          rubrik: 'Datum',
          visa: (m) => (
            <>
              <strong>{m.datum}</strong>
              <div className="liten svag">{slagnamn[m.slag] || m.slag}</div>
            </>
          ),
        },
        { falt: 'titel_visas', rubrik: 'Möte' },
        {
          falt: 'status',
          rubrik: 'Läge',
          visa: (m) => <Bricka farg={STATUSFARG[m.status]}>{STATUSTEXT[m.status] || m.status}</Bricka>,
        },
        { falt: 'antal_punkter', rubrik: 'Punkter', sifra: true },
        {
          falt: 'oppna_beslut',
          rubrik: 'Beslut',
          sifra: true,
          visa: (m) =>
            m.antal_beslut
              ? <span title={`${m.oppna_beslut} inte avslutade`}>
                  {m.antal_beslut}{m.oppna_beslut ? ` (${m.oppna_beslut} kvar)` : ''}
                </span>
              : <span className="svagare">–</span>,
        },
      ]}
      standardsort={{ falt: 'datum', riktning: -1 }}
    />
  );
}

// ---------------------------------------------------------------------------
// Mötet självt
// ---------------------------------------------------------------------------

/**
 * Lådan där mötet förs.
 *
 * Fyra flikar, inte för att dela upp utan för att det är fyra olika
 * arbetspass: innan mötet (tid, plats, kallade), under mötet
 * (dagordningen, en rad i taget), besluten, och protokollet som faller ut.
 * Fliken man landar på väljs av mötets läge – under ett pågående möte är
 * dagordningen det enda man vill se.
 */
function MotesLada({ id, medlemmar, stang, uppdaterat }) {
  const notis = useNotis();
  const { data: m, laddar, sattData, uppdatera } = useHamta(() => api.hamta(`/api/moten/${id}`), [id]);
  const [flik, sattFlik] = useState(null);

  if (laddar && !m) return <Lada titel="Möte" stang={stang}><Vanta /></Lada>;
  if (!m) return null;

  const las = m.status === 'justerat';
  const skriv = m.far_skriva && !las;
  const aktiv = flik || (m.status === 'planerat' ? 'infor' : m.status === 'justerat' ? 'protokoll' : 'dagordning');

  const andra = async (falt) => {
    try {
      sattData(await api.spara(`/api/moten/${m.id}`, falt));
      uppdaterat();
    } catch (e) {
      notis(e.message, 'fel');
      uppdatera();
    }
  };

  const gor = async (fn, meddelande) => {
    try {
      const svar = await fn();
      if (svar?.id) sattData(svar);
      else uppdatera();
      uppdaterat();
      if (meddelande) notis(meddelande);
      return svar;
    } catch (e) {
      notis(e.message, 'fel');
      return null;
    }
  };

  return (
    <Lada
      titel={m.titel_visas}
      stang={stang}
      bred
      fot={
        <div className="rad hopp" style={{ width: '100%' }}>
          <Bricka farg={STATUSFARG[m.status]}>{STATUSTEXT[m.status] || m.status}</Bricka>
          {m.far_skriva && <Lagesknappar mote={m} gor={gor} notis={notis} />}
        </div>
      }
    >
      <div className="kolumn gap-16">
        <nav className="flikar">
          {[
            ['infor', 'Inför mötet'],
            ['dagordning', `Dagordning (${m.punkter.length})`],
            ['beslut', `Beslut (${m.beslut.length})`],
            ['protokoll', 'Protokoll'],
          ].map(([n, t]) => (
            <button key={n} className={aktiv === n ? 'aktiv' : ''} onClick={() => sattFlik(n)}>{t}</button>
          ))}
        </nav>

        {aktiv === 'infor' && (
          <Infor mote={m} medlemmar={medlemmar} skriv={skriv} andra={andra} gor={gor} notis={notis} />
        )}
        {aktiv === 'dagordning' && (
          <Dagordning mote={m} medlemmar={medlemmar} skriv={skriv} gor={gor} />
        )}
        {aktiv === 'beslut' && (
          <Besluten mote={m} medlemmar={medlemmar} skriv={skriv} las={las} gor={gor} />
        )}
        {aktiv === 'protokoll' && <Protokollet mote={m} />}
      </div>
    </Lada>
  );
}

/** Knapparna som flyttar mötet framåt. En i taget, den som är i tur. */
function Lagesknappar({ mote, gor, notis }) {
  const [bekraftar, sattBekraftar] = useState(false);
  if (mote.status === 'justerat')
    return <span className="liten svag">Justerat {mote.justerat_tid}</span>;

  if (mote.status === 'genomfort') {
    const hinder = !mote.justerare_id
      ? 'Utse en justerare under "Inför mötet".'
      : mote.justerare_id === mote.sekreterare_id
        ? 'Justeraren får inte vara den som förde protokollet.'
        : null;
    return (
      <div className="rad" style={{ gap: 8, alignItems: 'center' }}>
        {hinder && <span className="liten svag">{hinder}</span>}
        {!bekraftar ? (
          <button className="primar liten" disabled={!!hinder} onClick={() => sattBekraftar(true)}>
            Justera protokollet
          </button>
        ) : (
          <>
            <span className="liten">Justeringen går inte att ångra.</span>
            <button className="tom liten" onClick={() => sattBekraftar(false)}>Avbryt</button>
            <button
              className="primar liten"
              onClick={async () => {
                const r = await gor(() => api.skapa(`/api/moten/${mote.id}/justera`), 'Protokollet är justerat.');
                if (r) sattBekraftar(false);
              }}
            >
              Ja, justera
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="knapprad">
      <button
        className="liten"
        onClick={() => gor(() => api.spara(`/api/moten/${mote.id}`, { status: 'installt' }), 'Mötet är inställt.')}
      >
        Ställ in
      </button>
      <button
        className="primar liten"
        onClick={() => gor(() => api.spara(`/api/moten/${mote.id}`, { status: 'genomfort' }),
          'Mötet är markerat som hållet. Skriv in anteckningarna under varje punkt.')}
      >
        Mötet är hållet
      </button>
    </div>
  );
}

/** Inför mötet: tid, plats, funktionärer och röstlängd. */
function Infor({ mote: m, medlemmar, skriv, andra, gor, notis }) {
  const [valj, sattValj] = useState('');
  const namnlista = medlemmar.map((x) => ({ varde: String(x.id), text: x.namn }));
  const kvar = medlemmar.filter((x) => !m.narvaro.some((n) => n.medlem_id === x.id));
  const kvar_frist = dagarTill(m.datum);

  return (
    <>
      <section>
        <h4>Tid och plats</h4>
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Text etikett="Datum" typ="date" varde={m.datum} satt={(v) => andra({ datum: v })} disabled={!skriv} />
          <Text etikett="Från" typ="time" varde={m.start || ''} satt={(v) => andra({ start: v })} disabled={!skriv} />
          <Text etikett="Till" typ="time" varde={m.slut || ''} satt={(v) => andra({ slut: v })} disabled={!skriv} />
        </div>
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Text etikett="Plats" varde={m.plats || ''} satt={(v) => andra({ plats: v })} disabled={!skriv} />
          <Text etikett="Länk (distansmöte)" varde={m.lank || ''} satt={(v) => andra({ lank: v })} disabled={!skriv} />
        </div>
      </section>

      <section>
        <h4>Vem gör vad</h4>
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Val etikett="Mötesordförande" varde={String(m.ordforande_id || '')}
            satt={(v) => andra({ ordforande_id: v || null })} poster={namnlista} disabled={!skriv} />
          <Val etikett="Sekreterare" varde={String(m.sekreterare_id || '')}
            satt={(v) => andra({ sekreterare_id: v || null })} poster={namnlista} disabled={!skriv} />
        </div>
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Val etikett="Justerare" varde={String(m.justerare_id || '')}
            satt={(v) => andra({ justerare_id: v || null })} poster={namnlista} disabled={!skriv} />
          <Val etikett="Justerare 2 (årsmöte)" varde={String(m.justerare2_id || '')}
            satt={(v) => andra({ justerare2_id: v || null })} poster={namnlista} disabled={!skriv} />
        </div>
        {/* Den vanligaste formfelet i ett föreningsprotokoll, och det
            upptäcks annars först när justeringen vägras. */}
        {m.justerare_id && m.justerare_id === m.sekreterare_id && (
          <div className="meddelande varning liten">
            Justeraren är samma person som förde protokollet. Justeringens mening är att någon annan
            intygar att det står rätt – välj en annan.
          </div>
        )}
      </section>

      <section>
        <h4>Kallade och närvaro ({m.narvaro.filter((n) => n.lage === 'narvarande').length})</h4>
        {skriv && (
          <div className="rad" style={{ alignItems: 'flex-end' }}>
            <Val etikett="Lägg till" varde={valj} satt={sattValj} tomtext="– välj medlem –"
              poster={kvar.map((x) => ({ varde: String(x.id), text: x.namn }))} />
            <button
              className="liten"
              disabled={!valj}
              onClick={async () => {
                await gor(() => api.spara(`/api/moten/${m.id}/narvaro`, { medlem_id: Number(valj) }));
                sattValj('');
              }}
            >
              Lägg till
            </button>
            <button
              className="liten"
              title="Alla med förtroendeuppdrag. Suppleanter kommer in utan rösträtt."
              onClick={async () => {
                const r = await gor(() => api.skapa(`/api/moten/${m.id}/kalla-styrelsen`));
                if (r) notis(r.lagda ? `${r.lagda} personer tillagda.` : 'Alla var redan med.');
              }}
            >
              Kalla styrelsen
            </button>
          </div>
        )}
        {m.narvaro.length ? (
          <Tabell
            rader={m.narvaro}
            nyckel={(n) => n.medlem_id}
            kolumner={[
              {
                falt: 'namn',
                rubrik: 'Medlem',
                visa: (n) => (
                  <>
                    {n.namn}
                    {n.roll && <span className="liten svag"> · {n.roll}</span>}
                  </>
                ),
              },
              {
                falt: 'lage',
                rubrik: 'Närvaro',
                visa: (n) => (skriv ? (
                  <select
                    value={n.lage}
                    onChange={(e) => gor(() => api.spara(`/api/moten/${m.id}/narvaro`,
                      { medlem_id: n.medlem_id, lage: e.target.value }))}
                  >
                    {Object.entries(NARVARO).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                  </select>
                ) : NARVARO[n.lage]),
              },
              {
                falt: 'rostratt',
                rubrik: 'Rösträtt',
                visa: (n) => (skriv ? (
                  <Ruta etikett="" pa={n.rostratt} satt={(v) => gor(() => api.spara(
                    `/api/moten/${m.id}/narvaro`, { medlem_id: n.medlem_id, lage: n.lage, rostratt: v }))} />
                ) : (n.rostratt ? 'Ja' : 'Nej')),
              },
              ...(skriv ? [{
                falt: 'bort',
                rubrik: '',
                sortlos: true,
                visa: (n) => (
                  <button className="tom liten"
                    onClick={() => gor(() => api.tabort(`/api/moten/${m.id}/narvaro/${n.medlem_id}`))}>
                    Ta bort
                  </button>
                ),
              }] : []),
            ]}
          />
        ) : (
          <Tomt>Ingen kallad ännu. Knappen "Kalla styrelsen" fyller listan.</Tomt>
        )}
      </section>

      {m.far_skriva && m.status !== 'justerat' && (
        <section>
          <h4>Kallelsen</h4>
          {m.kallelse_tid ? (
            <p className="liten svag">Kallelsen gick ut {m.kallelse_tid}. En ny kallelse ersätter den.</p>
          ) : (
            <p className="liten svag">
              Kallelsen går till de kallade ovan och bär dagordningen, underlagen och de beslut som
              inte är avslutade. Fristen är {m.frist} dagar; det är {kvar_frist} dagar kvar.
            </p>
          )}
          <button
            className="primar liten"
            disabled={!m.narvaro.length}
            onClick={async () => {
              const r = await gor(() => api.skapa(`/api/moten/${m.id}/kallelse`));
              if (r) notis(`Kallelsen gick till ${r.skickade} av ${r.antal}.`);
              else if (window.confirm(
                'Kallelsen är sen enligt fristen. Ett möte som kallats för sent kan behöva tas om. Skicka ändå?'
              )) {
                const r2 = await gor(() => api.skapa(`/api/moten/${m.id}/kallelse`, { anda: true }));
                if (r2) notis(`Kallelsen gick till ${r2.skickade} av ${r2.antal}.`);
              }
            }}
          >
            {m.kallelse_tid ? 'Skicka om kallelsen' : 'Skicka kallelsen'}
          </button>
        </section>
      )}

      {m.far_skriva && (
        <section>
          <Falt etikett="Intern anteckning (följer inte med i protokollet)">
            <textarea rows={2} defaultValue={m.anteckning || ''}
              onBlur={(e) => andra({ anteckning: e.target.value })} disabled={!skriv} />
          </Falt>
        </section>
      )}
    </>
  );
}

/**
 * Dagordningen, som också är protokollets brödtext.
 *
 * En rad per punkt med anteckningsfältet direkt under rubriken. Det är
 * medvetet: sekreteraren skriver i dagordningen medan mötet pågår, och ett
 * protokoll som skrivs i ett annat fönster efteråt blir skrivet veckan
 * efter eller inte alls.
 */
function Dagordning({ mote: m, medlemmar, skriv, gor }) {
  const [ny, sattNy] = useState('');
  const [nyttSlag, sattNyttSlag] = useState('punkt');
  const namnlista = medlemmar.map((x) => ({ varde: String(x.id), text: x.namn }));

  const flytta = async (p, steg) => {
    const i = m.punkter.findIndex((q) => q.id === p.id);
    const grannen = m.punkter[i + steg];
    if (!grannen) return;
    await gor(() => api.spara(`/api/moten/punkter/${p.id}`, { ordning: grannen.ordning }));
    await gor(() => api.spara(`/api/moten/punkter/${grannen.id}`, { ordning: p.ordning }));
  };

  return (
    <>
      {m.status === 'genomfort' && skriv && (
        <div className="meddelande info liten">
          Skriv in vad som sades under varje punkt. En beslutspunkt behöver ett beslut innan
          protokollet går att justera – knappen finns under punkten.
        </div>
      )}

      {m.punkter.length ? (
        <ol className="dagordning">
          {m.punkter.map((p, i) => (
            <li key={p.id} className={`dagordningspunkt slag-${p.slag}`}>
              <div className="rad hopp" style={{ alignItems: 'baseline' }}>
                <div style={{ flex: 1 }}>
                  <strong>§ {i + 1} {p.rubrik}</strong>
                  {p.slag !== 'punkt' && (
                    <Bricka farg={p.slag === 'beslut' ? 'varning' : ''}>{PUNKTSLAG[p.slag]}</Bricka>
                  )}
                  {p.foredragande && <span className="liten svag"> · {p.foredragande}</span>}
                  {p.arende && <span className="liten svag"> · ur ärendet “{p.arende}”</span>}
                </div>
                {skriv && (
                  <div className="knapprad">
                    <button className="tom liten" title="Upp" disabled={i === 0}
                      onClick={() => flytta(p, -1)}>↑</button>
                    <button className="tom liten" title="Ner" disabled={i === m.punkter.length - 1}
                      onClick={() => flytta(p, 1)}>↓</button>
                    <button className="tom liten"
                      onClick={() => gor(() => api.tabort(`/api/moten/punkter/${p.id}`))}>Ta bort</button>
                  </div>
                )}
              </div>
              {p.underlag && <p className="liten svag underlag">{p.underlag}</p>}

              {/* Ett öppet fält bara för det man faktiskt skriver i just
                  nu. Med alla fält utfällda blev nio punkter en sida man
                  måste skrolla, och sekreteraren som ska anteckna under
                  punkt sju hittar inte rutan. Före mötet är underlaget
                  arbetsfältet; under mötet är det anteckningen. Resten
                  ligger i en hopfällning. */}
              {skriv ? (
                <>
                  {m.status === 'planerat' ? (
                    <details className="punktmer">
                      <summary className="liten svag">
                        Underlag till kallelsen{p.underlag ? ' · ifyllt' : ''}
                      </summary>
                      <textarea
                        rows={2}
                        defaultValue={p.underlag || ''}
                        placeholder="Följer med i kallelsen, så att alla kan läsa på."
                        onBlur={(e) => gor(() => api.spara(`/api/moten/punkter/${p.id}`,
                          { underlag: e.target.value }))}
                      />
                    </details>
                  ) : (
                    <Falt etikett="Vad som sades">
                      <textarea
                        rows={3}
                        defaultValue={p.anteckning || ''}
                        placeholder="Protokollets text under den här paragrafen."
                        onBlur={(e) => gor(() => api.spara(`/api/moten/punkter/${p.id}`,
                          { anteckning: e.target.value }))}
                      />
                    </Falt>
                  )}
                  <details className="punktmer">
                    <summary className="liten svag">Föredragande och slag</summary>
                    <div className="rad" style={{ alignItems: 'flex-end' }}>
                      <Val etikett="Föredragande" varde={String(p.foredragande_id || '')}
                        satt={(v) => gor(() => api.spara(`/api/moten/punkter/${p.id}`,
                          { foredragande_id: v || null }))} poster={namnlista} />
                      <Val etikett="Slag" varde={p.slag}
                        satt={(v) => gor(() => api.spara(`/api/moten/punkter/${p.id}`, { slag: v }))}
                        tomtext={null}
                        poster={Object.entries(PUNKTSLAG).map(([v, t]) => ({ varde: v, text: t }))} />
                    </div>
                  </details>
                </>
              ) : (
                p.anteckning && <p className="anteckning">{p.anteckning}</p>
              )}

              {/* Besluten står under sin punkt, inte i en egen lista. Ett
                  beslut som läses utan sin punkt saknar halva sitt sammanhang. */}
              {m.beslut.filter((b) => b.punkt_id === p.id).map((b) => (
                <div key={b.id} className="beslutsrad">
                  <Bricka farg={b.utfall === 'bifall' ? 'ok' : 'fara'}>{UTFALL[b.utfall]}</Bricka>
                  <strong>{b.paragraf} {b.rubrik}</strong>
                  {b.text && <div className="liten">{b.text}</div>}
                  <div className="liten svag">
                    {b.rostning && `${b.rostning} · `}
                    {b.ansvarig ? `${b.ansvarig}${b.deadline ? `, klart ${b.deadline}` : ''}` : 'ingen ansvarig'}
                  </div>
                </div>
              ))}

              {skriv && p.slag === 'beslut' && !m.beslut.some((b) => b.punkt_id === p.id) && (
                <NyttBeslut mote={m} punkt={p} medlemmar={medlemmar} gor={gor} />
              )}
            </li>
          ))}
        </ol>
      ) : (
        <Tomt>Dagordningen är tom.</Tomt>
      )}

      {skriv && (
        <section className="rad" style={{ alignItems: 'flex-end' }}>
          <Text etikett="Ny punkt" varde={ny} satt={sattNy} placeholder="Rubrik"
            onKeyDown={async (e) => {
              if (e.key !== 'Enter' || !ny.trim()) return;
              await gor(() => api.skapa(`/api/moten/${m.id}/punkter`, { rubrik: ny, slag: nyttSlag }));
              sattNy('');
            }} />
          <Val etikett="Slag" varde={nyttSlag} satt={sattNyttSlag} tomtext={null}
            poster={Object.entries(PUNKTSLAG).map(([v, t]) => ({ varde: v, text: t }))} />
          <button
            className="liten"
            disabled={!ny.trim()}
            onClick={async () => {
              await gor(() => api.skapa(`/api/moten/${m.id}/punkter`, { rubrik: ny, slag: nyttSlag }));
              sattNy('');
            }}
          >
            Lägg till
          </button>
        </section>
      )}
    </>
  );
}

/** Formuläret för ett beslut, öppnat under sin beslutspunkt. */
function NyttBeslut({ mote, punkt, medlemmar, gor }) {
  const [oppet, sattOppet] = useState(false);
  const [f, sattF] = useState({
    rubrik: punkt?.rubrik || '', text: '', utfall: 'bifall', rostning: 'enhälligt',
    ansvarig_id: '', deadline: '', belopp: '',
  });
  const satt = (n) => (v) => sattF((x) => ({ ...x, [n]: v }));

  if (!oppet)
    return (
      <button className="liten" onClick={() => sattOppet(true)}>Skriv in beslutet</button>
    );

  return (
    <div className="beslutsform">
      <Text etikett="Beslutets rubrik" varde={f.rubrik} satt={satt('rubrik')} krav />
      <Falt etikett="Lydelse">
        <textarea rows={2} value={f.text} onChange={(e) => satt('text')(e.target.value)}
          placeholder="Styrelsen beslutar att …" />
      </Falt>
      <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
        <Val etikett="Utfall" varde={f.utfall} satt={satt('utfall')} tomtext={null}
          poster={Object.entries(UTFALL).map(([v, t]) => ({ varde: v, text: t }))} />
        <Text etikett="Omröstning" varde={f.rostning} satt={satt('rostning')} placeholder="enhälligt" />
      </div>
      <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
        <Val etikett="Ansvarig" varde={f.ansvarig_id} satt={satt('ansvarig_id')}
          poster={medlemmar.map((x) => ({ varde: String(x.id), text: x.namn }))} />
        <Text etikett="Klart senast" typ="date" varde={f.deadline} satt={satt('deadline')} />
        <Text etikett="Belopp (kr)" typ="number" varde={f.belopp} satt={satt('belopp')} />
      </div>
      <div className="knapprad">
        <button className="tom liten" onClick={() => sattOppet(false)}>Avbryt</button>
        <button
          className="primar liten"
          disabled={!f.rubrik.trim()}
          onClick={async () => {
            const r = await gor(() => api.skapa(`/api/moten/${mote.id}/beslut`, {
              punkt_id: punkt?.id ?? null,
              rubrik: f.rubrik,
              text: f.text || null,
              utfall: f.utfall,
              rostning: f.rostning || null,
              ansvarig_id: f.ansvarig_id || null,
              deadline: f.deadline || null,
              belopp_ore: f.belopp === '' ? null : Math.round(Number(f.belopp) * 100),
            }));
            if (r) sattOppet(false);
          }}
        >
          Spara beslutet
        </button>
      </div>
      {/* Det som gör ett beslut till en uppgift och inte en anteckning. */}
      {f.utfall === 'bifall' && !f.ansvarig_id && (
        <div className="meddelande info liten">
          Utan ansvarig hamnar beslutet inte i någons lista. "Styrelsen" är ingen person.
        </div>
      )}
    </div>
  );
}

/** Mötets beslut samlade, med uppföljningen som går att röra även efteråt. */
function Besluten({ mote: m, medlemmar, skriv, las, gor }) {
  return (
    <>
      {las && (
        <div className="meddelande info liten">
          Protokollet är justerat. Lydelsen är låst – uppföljningen är det inte.
        </div>
      )}
      {m.beslut.length ? (
        <div className="kolumn gap-16">
          {m.beslut.map((b) => (
            <div key={b.id} className="kort tat">
              <div className="rad hopp" style={{ alignItems: 'baseline' }}>
                <strong>{b.paragraf} {b.rubrik}</strong>
                <div className="brickrad">
                  <Bricka farg={b.utfall === 'bifall' ? 'ok' : 'fara'}>{UTFALL[b.utfall]}</Bricka>
                  {b.forsenat && <Bricka farg="fara">Försenat</Bricka>}
                </div>
              </div>
              {b.text && <p>{b.text}</p>}
              <div className="liten svag">
                {b.punkt && `Under “${b.punkt}” · `}
                {b.rostning || 'omröstning ej noterad'}
                {b.belopp && ` · ${b.belopp}`}
              </div>
              <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
                <Val etikett="Ansvarig" varde={String(b.ansvarig_id || '')}
                  satt={(v) => gor(() => api.spara(`/api/moten/beslut/${b.id}`, { ansvarig_id: v || null }))}
                  poster={medlemmar.map((x) => ({ varde: String(x.id), text: x.namn }))}
                  disabled={!m.far_skriva} />
                <Text etikett="Klart senast" typ="date" varde={b.deadline || ''}
                  satt={(v) => gor(() => api.spara(`/api/moten/beslut/${b.id}`, { deadline: v || null }))}
                  disabled={!m.far_skriva} />
                <Val etikett="Status" varde={b.status} tomtext={null}
                  satt={(v) => gor(() => api.spara(`/api/moten/beslut/${b.id}`, { status: v }))}
                  poster={Object.entries(BESLUTSSTATUS).map(([v, t]) => ({ varde: v, text: t }))} />
              </div>
              <Falt etikett="Uppföljning">
                <textarea rows={2} defaultValue={b.uppfoljning || ''}
                  placeholder="Vad som faktiskt gjordes."
                  onBlur={(e) => gor(() => api.spara(`/api/moten/beslut/${b.id}`,
                    { uppfoljning: e.target.value }))} />
              </Falt>
              {skriv && (
                <button className="tom liten"
                  onClick={() => gor(() => api.tabort(`/api/moten/beslut/${b.id}`))}>Ta bort beslutet</button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Tomt>Inga beslut ännu. De skrivs in under sin punkt i dagordningen.</Tomt>
      )}
      {skriv && (
        <section>
          <h4>Beslut utan egen punkt</h4>
          <p className="liten svag">För det som kom upp under Övriga frågor.</p>
          <NyttBeslut mote={m} punkt={null} medlemmar={medlemmar} gor={gor} />
        </section>
      )}
    </>
  );
}

/** Protokollet som text: att läsa, skriva ut eller klistra in. */
function Protokollet({ mote: m }) {
  const notis = useNotis();
  const { data, laddar } = useHamta(() => api.hamta(`/api/moten/${m.id}/protokoll.txt`), [m.id, m.uppdaterad]);
  if (laddar && !data) return <Vanta />;
  const text = typeof data === 'string' ? data : (data?.text ?? '');
  return (
    <>
      <div className="knapprad">
        <button
          className="liten"
          onClick={async () => {
            await navigator.clipboard?.writeText(text);
            notis('Protokollet är kopierat.');
          }}
        >
          Kopiera
        </button>
        <a className="knapp liten" href={`/api/moten/${m.id}/protokoll.txt`} target="_blank" rel="noreferrer">
          Öppna i eget fönster
        </a>
      </div>
      <pre className="protokoll">{text}</pre>
    </>
  );
}

/** Nytt möte: datum, slag, och så är dagordningen redan ifylld. */
function NyttMote({ slagnamn, frister, medlemmar, jag, stang, klar }) {
  const notis = useNotis();
  const [f, sattF] = useState({
    slag: 'styrelse', datum: '', start: '18:30', plats: '', titel: '',
    ordforande_id: '', sekreterare_id: String(jag?.id || ''),
  });
  const satt = (n) => (v) => sattF((x) => ({ ...x, [n]: v }));
  const frist = frister[f.slag] ?? 7;
  const kvar = f.datum ? dagarTill(f.datum) : null;

  return (
    <Lada
      titel="Nytt möte"
      stang={stang}
      fot={
        <div className="knapprad">
          <button className="tom" onClick={stang}>Avbryt</button>
          <button
            className="primar"
            disabled={!f.datum}
            onClick={async () => {
              try {
                klar(await api.skapa('/api/moten', {
                  slag: f.slag, datum: f.datum, start: f.start || null, plats: f.plats || null,
                  titel: f.titel || null,
                  ordforande_id: f.ordforande_id || null,
                  sekreterare_id: f.sekreterare_id || null,
                }));
              } catch (e) {
                notis(e.message, 'fel');
              }
            }}
          >
            Lägg upp mötet
          </button>
        </div>
      }
    >
      <div className="kolumn gap-16">
        <Val etikett="Slag" varde={f.slag} satt={satt('slag')} tomtext={null}
          poster={Object.entries(slagnamn).map(([v, t]) => ({ varde: v, text: t }))} />
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Text etikett="Datum" typ="date" varde={f.datum} satt={satt('datum')} krav />
          <Text etikett="Börjar" typ="time" varde={f.start} satt={satt('start')} />
        </div>
        <Text etikett="Plats" varde={f.plats} satt={satt('plats')} placeholder="Klubbstugan" />
        <Text etikett="Egen rubrik" varde={f.titel} satt={satt('titel')}
          placeholder={`${slagnamn[f.slag]} ${f.datum || ''}`.trim()} />
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Val etikett="Mötesordförande" varde={f.ordforande_id} satt={satt('ordforande_id')}
            poster={medlemmar.map((x) => ({ varde: String(x.id), text: x.namn }))} />
          <Val etikett="Sekreterare" varde={f.sekreterare_id} satt={satt('sekreterare_id')}
            poster={medlemmar.map((x) => ({ varde: String(x.id), text: x.namn }))} />
        </div>
        <div className="meddelande info liten">
          Dagordningen fylls i med {f.slag === 'arsmote' || f.slag === 'extra_arsmote'
            ? 'de punkter stadgarna kräver av ett årsmöte'
            : 'de punkter ett styrelsemöte börjar med'}. Du lägger till och tar bort efteråt.
          {kvar !== null && kvar < frist && (
            <> <strong>Kallelsefristen är {frist} dagar och det är {kvar} dagar dit.</strong></>
          )}
        </div>
      </div>
    </Lada>
  );
}
