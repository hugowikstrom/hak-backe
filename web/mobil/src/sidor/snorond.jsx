// Snöläggningsronden – appen man håller i handen när man går vallen.
//
// Flödet är tre steg: säg ronden, läs igenom, bekräfta. Har ingenting hänt
// räcker två ord, och då står driftvärdena kvar från förra ronden – märkta
// som oförändrade, aldrig som nya mätningar.
//
// Sidan börjar med läget, inte med ett formulär: wetbulb just nu, när det
// slår om och hur de närmaste fyra timmarna ser ut. Det är de siffrorna som
// avgör om man ska dra på vatten eller stänga av, och de ska synas innan
// man hunnit trycka på någonting.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, NatverksFel } from '../api.js';
import { useModul, useRuta } from '../app.jsx';
import { Jourknapp } from '../jour.jsx';
import { Bricka, Omrade, Text, Val, useHamta, useNotis, Vanta } from '../delar.jsx';
import { klockslag, useInspelning } from '../../../delad/inspelning.js';
import { koa, laddaVantande, prenumerera, skicka, tom } from '../snoronder.js';

/** Fälten ronden kan bära, i den ordning man säger dem. */
const FALT = [
  ['lufttemp', 'Lufttemperatur', '°C', 'decimal'],
  ['luftfukt', 'Luftfuktighet', '%', 'decimal'],
  ['vattentryck', 'Vattentryck', 'bar', 'decimal'],
  ['lufttryck', 'Lufttryck', 'bar', 'decimal'],
  ['vattenflode', 'Vattenflöde', 'l/s', 'decimal'],
  ['barometer', 'Barometer', 'hPa', 'decimal'],
  ['vind_styrka', 'Vind', 'm/s', 'decimal'],
];

/** Allvarligheten med ord, som i ärendelistan. */
const ALLVAR = {
  sakerhetsrisk: 'säkerhetsrisk', driftstopp: 'driftstopp',
  begransar: 'begränsar driften', kosmetisk: 'kosmetiskt',
};

const NIVAFARG = {
  utmarkt: 'ok', mycket_bra: 'ok', bra: 'ok', ok: 'info',
  marginellt: 'varning', nej: 'fara', okant: '',
};

const tid = (t) => String(t || '').slice(11, 16);
// Svenska tal: minustecken och decimalkomma, som i resten av appen.
const komma = (v) => (v == null ? '–' : Number(v).toLocaleString('sv-SE', { maximumFractionDigits: 1 }));

/** Position från telefonen. Nekas den är det inget fel – backen gäller då. */
function usePosition() {
  const [pos, sattPos] = useState(null);
  const [fragar, sattFragar] = useState(false);
  const [nekad, sattNekad] = useState(false);

  const fraga = useCallback(() => {
    if (!navigator.geolocation) return sattNekad(true);
    sattFragar(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        sattPos({ lat: p.coords.latitude, lon: p.coords.longitude, hojd: p.coords.altitude ?? null });
        localStorage.setItem('hak-snorond-position', '1');
        sattFragar(false);
      },
      () => {
        sattNekad(true);
        sattFragar(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 120000 }
    );
  }, []);

  // Har man en gång sagt ja frågas det inte igen vid varje besök – telefonen
  // svarar då själv, utan ruta.
  useEffect(() => {
    if (localStorage.getItem('hak-snorond-position') === '1') fraga();
  }, [fraga]);

  return { pos, fragar, nekad, fraga, tillfragad: !!pos || nekad };
}

export function Snorond() {
  const notis = useNotis();
  const mik = useInspelning();
  const { pos, fragar, nekad, fraga, tillfragad } = usePosition();
  const [text, sattText] = useState('');
  const [steg, sattSteg] = useState(null);
  const [rond, sattRond] = useState(null);
  const [klart, sattKlart] = useState(null);
  const [vantande, sattVantande] = useState(laddaVantande);
  // Sades "ring jour" öppnas jourarket i stället för en rond. Räknaren gör
  // att det öppnas igen om man säger det en andra gång.
  const [jourrop, sattJourrop] = useState(0);
  const harJour = useModul('jour');

  const fragestrang = pos ? `?lat=${pos.lat}&lon=${pos.lon}${pos.hojd != null ? `&hojd=${pos.hojd}` : ''}` : '';
  const lage = useHamta(() => api.hamta(`/api/snorond/lage${fragestrang}`), [fragestrang]);

  useEffect(() => prenumerera(sattVantande), []);
  useEffect(() => {
    tom().then(sattVantande).catch(() => {});
  }, []);

  const d = lage.data;

  const beratta = async ({ ljud = null, egen = null }) => {
    const kropp = { ljud, text: egen ?? (text.trim() || null) };
    if (!kropp.ljud && !kropp.text) return notis('Spela in eller skriv något först', 'fel');
    sattSteg(ljud ? 'Skriver av inspelningen …' : 'Tolkar …');
    try {
      const r = await api.skapa('/api/snorond/tal', { ...kropp, kalla: 'mobil' });
      if (r.stt_fel) notis(`Ljudet sparades men kunde inte skrivas av: ${r.stt_fel}`, 'fel');
      // "Ring jour" är inte en rond. Då kommer numret fram i stället.
      if (r.jour) sattJourrop((n) => n + 1);
      if (!r.rond) {
        mik.nollstall();
        sattText('');
        return;
      }
      sattRond(r);
    } catch (e) {
      if (e instanceof NatverksFel) {
        koa(kropp);
        notis('Ingen täckning – ronden ligger i telefonen och skickas sedan', 'info');
        mik.nollstall();
        sattText('');
      } else {
        notis(e.message, 'fel');
      }
    } finally {
      sattSteg(null);
    }
  };

  if (klart) return <Klar {...klart} igen={() => { sattKlart(null); lage.uppdatera(); }} />;

  if (rond)
    return (
      <Granska
        svar={rond}
        lage={d}
        klar={(resultat) => {
          sattRond(null);
          mik.nollstall();
          sattText('');
          sattKlart(resultat);
        }}
        avbryt={() => sattRond(null)}
      />
    );

  return (
    <>
      {/* Det trasiga först, i rött. Den som går vallen ska se vad som redan
          är rapporterat innan hen rapporterar det igen – och ska slippa
          upptäcka en känd säkerhetsrisk med foten. */}
      <Avvikelser poster={d?.avvikelser} />

      <Laget lage={d} laddar={lage.laddar} fel={lage.fel} />

      <Positionsrad
        punkt={d?.punkt}
        nekad={nekad}
        fragar={fragar}
        tillfragad={tillfragad}
        fraga={fraga}
      />

      {!!vantande.length && (
        <section className="kort">
          <div className="kropp">
            <p className="liten" style={{ margin: 0 }}>
              <Bricka farg="varning">{vantande.length} i telefonen</Bricka>{' '}
              Ronder som väntar på täckning. De skickas av sig själva.
            </p>
            {vantande.filter((v) => v.fel).map((v) => (
              <p key={v.lokalId} className="liten varningstext" style={{ margin: '8px 0 0' }}>
                {new Date(v.tid).toLocaleString('sv-SE').slice(0, 16)}: {v.fel}{' '}
                <button className="tom" onClick={() => skicka(v).then(sattRond).catch((e) => notis(e.message, 'fel'))}>
                  Försök igen
                </button>
              </p>
            ))}
          </div>
        </section>
      )}

      {!!d?.forra && <Forra forra={d.forra} />}

      {/* Vad ronden ska innehålla. Står det inte någonstans blir ronden
          det den som går just den natten råkar komma på. */}
      <Rondlistan forra={d?.forra} />

      <section className="kort">
        <header>
          <h2>Säg ronden</h2>
          <p className="liten svag" style={{ margin: '4px 0 12px' }}>
            Temperatur, fukt, tryck och flöde – och vad du ändrat på vilken kanon.
            Du får läsa igenom innan något sparas.
          </p>
        </header>
        <div className="kropp" style={{ paddingTop: 0 }}>
          <div className="mikrofon">
            <button
              className={`stor ${mik.spelar ? 'spelar' : ''}`}
              onClick={mik.spelar ? mik.stoppa : mik.starta}
              disabled={!!steg}
            >
              <span className="fig" aria-hidden="true">{mik.spelar ? '■' : '●'}</span>
              {mik.spelar ? `Spelar in ${klockslag(mik.sekunder)} – tryck för att stoppa` : 'Spela in ronden'}
            </button>
            {mik.ljud && !mik.spelar && (
              <p className="liten">
                <Bricka farg="ok">Inspelning {klockslag(mik.sekunder)}</Bricka>{' '}
                <button className="tom" onClick={mik.nollstall}>Spela in igen</button>
              </p>
            )}
          </div>

          {mik.ljud && !mik.spelar && (
            <button className="knapp stor primar" onClick={() => beratta({ ljud: mik.ljud })} disabled={!!steg}>
              {steg || 'Skicka inspelningen'}
            </button>
          )}

          <button
            className="genvag"
            onClick={() => beratta({ egen: 'Inga avvikelser.' })}
            disabled={!!steg}
          >
            <span className="fig" aria-hidden="true">✓</span>
            <span className="txt">
              <strong>Inga avvikelser</strong>
              <span className="liten svag">
                {d?.forra?.duger_att_kopiera
                  ? `Tryck, läs igenom och bekräfta. Tryck och flöde står kvar från ${tid(d.forra.tid)}.`
                  : 'Tryck, så får du fylla i värdena själv.'}
              </span>
            </span>
          </button>

          <Omrade
            etikett="Eller skriv"
            varde={text}
            satt={sattText}
            rows={3}
            placeholder="Minus sju komma två grader, 85 procent fukt, 36 bar på vattnet och 7 bar luft."
          />
          {harJour && (
            <p className="liten svag" style={{ margin: '-4px 0 10px' }}>
              Säger du ”ring jour” kommer numret fram i stället för en rond.
            </p>
          )}
          {!!text.trim() && (
            <button className="knapp stor primar" onClick={() => beratta({})} disabled={!!steg}>
              {steg || 'Fortsätt'}
            </button>
          )}
          {!!steg && (
            <p className="liten svag mitten" style={{ margin: '8px 0 0' }}>
              Avskriften görs på klubbens egen server och tar en stund – ljudet
              lämnar aldrig huset. Ingen mätning sparas förrän du bekräftat.
            </p>
          )}
        </div>
      </section>

      {harJour && (
        <Jourknapp
          oppenFran={jourrop || null}
          stangd={() => sattJourrop(0)}
        />
      )}
    </>
  );
}

/**
 * Det som är trasigt, överst och i rött.
 *
 * Allvarligast först. Fler än tre och listan blir en vägg man slutar läsa –
 * resten räknas i stället, med en väg till ärendelistan.
 */
function Avvikelser({ poster }) {
  const [alla, sattAlla] = useState(false);
  if (!poster?.length) return null;
  const visade = alla ? poster : poster.slice(0, 3);
  const kvar = poster.length - visade.length;

  return (
    <section className="kort avvikelsekort">
      <header>
        <h2>{poster.length === 1 ? 'En öppen avvikelse' : `${poster.length} öppna avvikelser`}</h2>
      </header>
      <div className="kropp" style={{ paddingTop: 4 }}>
        {visade.map((a) => (
          <p key={a.id} className="avvikelserad">
            <span className={`prick ${a.allvarlighet}`} aria-hidden="true" />
            <span className="vaxa">
              <strong>{a.titel}</strong>
              <span className="liten svag">
                {[ALLVAR[a.allvarlighet] || a.allvarlighet, a.utrustning || a.omrade, String(a.skapad).slice(0, 10)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
          </p>
        ))}
        {kvar > 0 && (
          <button className="tom" onClick={() => sattAlla(true)}>
            Visa {kvar} till
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * Vad ronden ska innehålla.
 *
 * Listan är inte en checklista man bockar av – den är vad man ska prata om,
 * i den ordning det är naturligt att säga det. Värdena från förra ronden
 * står intill, för det är dem man jämför med när man står vid tavlan.
 */
function Rondlistan({ forra }) {
  const [oppen, sattOppen] = useState(true);
  return (
    <section className="kort rondlistan">
      <header>
        <div className="rad-mellan">
          <h2>Det här säger du</h2>
          <button className="tom" onClick={() => sattOppen((v) => !v)}>
            {oppen ? 'Dölj' : 'Visa'}
          </button>
        </div>
      </header>
      {oppen && (
        <div className="kropp" style={{ paddingTop: 4 }}>
          <ol className="rondpunkter">
            {FALT.slice(0, 5).map(([f, etikett, enhet]) => (
              <li key={f}>
                <span className="vaxa">{etikett}</span>
                <span className="liten svag num nobryt">
                  {forra?.[f] != null ? `förra: ${komma(forra[f])} ${enhet}` : enhet}
                </span>
              </li>
            ))}
            <li>
              <span className="vaxa">Vad du ändrat, och på vilken kanon</span>
            </li>
            <li>
              <span className="vaxa">Avvikelser – det som inte är som det ska</span>
            </li>
          </ol>
          <p className="liten svag" style={{ margin: '8px 0 0' }}>
            Har ingenting hänt räcker ”inga avvikelser”. Säg bara det du vet –
            siffror du inte mätt ska inte med.
          </p>
        </div>
      )}
    </section>
  );
}

/** Läget just nu: wetbulb, nästa omslag och fyra timmar framåt. */
function Laget({ lage, laddar, fel }) {
  if (laddar && !lage) return <Vanta>Hämtar läget …</Vanta>;
  if (fel && !lage) return <div className="meddelande fel">Kunde inte hämta läget: {fel}</div>;
  if (!lage) return null;

  const p = lage.prognos;
  const nu = p?.nu;
  const matt = lage.uppmatt;
  const o = lage.omslag;
  // Mätvärdet gäller där lansen står, prognosen gäller en ruta på
  // kilometrar. Går de isär är det mätvärdet som är sant.
  const visat = matt?.wetbulb != null ? matt : null;
  const vk = visat?.wetbulb ?? nu?.wetbulb ?? null;
  const niva = visat?.klartecken?.niva ?? nu?.klartecken?.niva ?? 'okant';

  return (
    <section className="kort">
      <header>
        <div className="rad-mellan">
          <h2>Läget i backen</h2>
          <Bricka farg={NIVAFARG[niva] || ''}>
            {(visat?.klartecken?.text || nu?.klartecken?.text || 'Okänt läge').split('.')[0]}
          </Bricka>
        </div>
      </header>
      <div className="kropp" style={{ paddingTop: 8 }}>
        <div className="rad" style={{ alignItems: 'baseline', gap: 8 }}>
          <strong className="num" style={{ fontSize: 40, letterSpacing: '-0.03em' }}>
            {vk == null ? '–' : komma(vk)}
          </strong>
          <span className="svag">°C wetbulb</span>
          <span className="liten svag vaxa" style={{ textAlign: 'right' }}>
            {visat
              ? `uppmätt i backen, ${visat.antal} ${visat.antal === 1 ? 'givare' : 'givare'}`
              : p ? 'ur prognosen' : 'ingen källa'}
          </span>
        </div>

        {nu && (
          <p className="liten svag" style={{ margin: '2px 0 10px' }}>
            Prognosen nu: {komma(nu.temp)} °C, {nu.fukt} % fukt
            {nu.vind != null ? `, ${komma(nu.vind)} m/s` : ''}
            {' · '}{p.plats?.namn || 'backen'}
          </p>
        )}

        {o && (
          <div className={`meddelande ${o.slag === 'stopp' ? 'varning' : o.slag === 'start' ? 'ok' : 'info'}`}>
            <strong>{o.lage === 'kor' ? 'Produktionsläge nu' : o.lage === 'stillastaende' ? 'För varmt nu' : 'Okänt'}</strong>
            {' – '}{o.text}
          </div>
        )}

        {!!p?.h4?.punkter?.length && <Fyra punkter={p.h4.punkter} />}

        {/* Omslaget säger när det vänder härnäst; fönstren säger vad natten
            räcker till. Den som planerar behöver båda. */}
        <Fonster fonster={lage.fonster} />

        {lage.prognos_fel && (
          <p className="liten varningstext" style={{ margin: '10px 0 0' }}>
            Prognosen kunde inte hämtas: {lage.prognos_fel}
          </p>
        )}
        {!visat && (
          <p className="liten svag" style={{ margin: '10px 0 0' }}>
            {matt?.text || 'Backens egna givare svarar inte'} Siffran ovan kommer ur prognosen.
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * Fyra timmar framåt, timme för timme.
 *
 * Stapeln mäter marginalen ned till stoppgränsen, inte avståndet till noll.
 * En stapel räknad från noll är nästan lika hög varje timme en kall natt och
 * säger då ingenting; marginalen är det som avgör om det är värt att dra på.
 */
const GRANS = -2.5;

function Fyra({ punkter }) {
  const visade = punkter.slice(0, 6);
  const mest = Math.max(1, ...visade.map((p) => (p.wetbulb == null ? 0 : GRANS - p.wetbulb)));
  return (
    <div className="timmar" aria-label="Timme för timme framåt">
      {visade.map((p) => {
        const marginal = p.wetbulb == null ? 0 : GRANS - p.wetbulb;
        return (
          <div key={p.tid} className={`timme ${marginal > 0 ? 'kor' : 'stopp'}`}>
            <span className="mini">{tid(p.tid)}</span>
            <strong className="num">{komma(p.wetbulb)}</strong>
            <span
              className="stapel"
              style={{ height: `${Math.max(3, Math.round(Math.max(0, marginal) / mest * 30))}px` }}
              title={marginal > 0 ? `${komma(marginal)} °C marginal till stoppgränsen` : 'För varmt'}
            />
            <span className="liten svag num">{komma(p.temp)}°</span>
          </div>
        );
      })}
    </div>
  );
}

function Positionsrad({ punkt, nekad, fragar, tillfragad, fraga }) {
  return (
    <section className="kort">
      <div className="kropp rad" style={{ gap: 10 }}>
        <span className="fig" aria-hidden="true" style={{ fontSize: 20 }}>⌖</span>
        <span className="vaxa liten">
          {fragar ? 'Letar position …' : punkt?.text || 'Prognosen gäller backen.'}
          {nekad && (
            <span className="svag"> Telefonen delar ingen position – backens mittpunkt gäller.</span>
          )}
        </span>
        {!tillfragad && !fragar && (
          <button className="tom nobryt" onClick={fraga}>Min position</button>
        )}
      </div>
    </section>
  );
}

/**
 * Snöläggningsfönstren framåt: när det går att producera, och hur länge.
 *
 * Ett fönster på fyrtio minuter är inte värt att dra igång för; ett på sex
 * timmar är natten. Längden är därför lika viktig som starttiden, och den
 * kallaste timmen säger hur mycket snö fönstret faktiskt bär.
 */
function Fonster({ fonster }) {
  if (!fonster?.length)
    return (
      <p className="liten svag" style={{ margin: '10px 0 0' }}>
        Prognosen ger inget snöläggningsfönster framåt.
      </p>
    );
  return (
    <div className="fonster">
      <span className="rubrik liten svag">Snöläggningsfönster</span>
      {fonster.map((f) => (
        <div key={f.fran} className={`fonsterrad ${f.pagar ? 'pagar' : ''}`}>
          <span className="nar num nobryt">
            {tid(f.fran)}–{f.oppet_slut ? '' : tid(f.till)}
          </span>
          <span className="vaxa liten">
            {f.pagar && <Bricka farg="ok">pågår</Bricka>}{' '}
            {f.oppet_slut
              ? 'håller prognosen ut'
              : `${f.timmar} ${f.timmar === 1 ? 'timme' : 'timmar'}`}
            {dagbyte(f) && <span className="svag"> · {dagbyte(f)}</span>}
          </span>
          <span className="liten svag num nobryt">{komma(f.kallast)} °C</span>
        </div>
      ))}
    </div>
  );
}

/** "i natt" eller "i morgon" – bara när fönstret inte ligger i dag. */
function dagbyte(f) {
  const idag = new Date().toISOString().slice(0, 10);
  const d = String(f.fran).slice(0, 10);
  if (d === idag) return null;
  const imorgon = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  return d === imorgon ? 'i morgon' : d;
}

function Forra({ forra }) {
  return (
    <section className="kort">
      <header>
        <h2>Förra ronden</h2>
      </header>
      <div className="kropp" style={{ paddingTop: 6 }}>
        <p className="liten svag" style={{ margin: '0 0 6px' }}>
          {String(forra.tid).slice(0, 16)} · {forra.av || 'okänd'} · för {forra.alder_text} sedan
        </p>
        <p style={{ margin: 0 }}>
          {FALT.filter(([f]) => forra[f] != null)
            .map(([f, etikett, enhet]) => `${etikett} ${komma(forra[f])} ${enhet}`)
            .join(' · ') || 'Inga mätvärden'}
        </p>
        {!!forra.kopierat?.length && (
          <p className="liten svag" style={{ margin: '6px 0 0' }}>
            Av dessa stod {forra.kopierat.length} värden kvar oförändrade från ronden före.
          </p>
        )}
        {forra.for_gammal_text && (
          <p className="liten varningstext" style={{ margin: '6px 0 0' }}>{forra.for_gammal_text}</p>
        )}
      </div>
    </section>
  );
}

/**
 * Steg två: läs igenom och rätta.
 *
 * Varje siffra bär varifrån den kommer – sagd, kopierad, tolkad eller
 * antagen. Den som bekräftar ska kunna se skillnad på vad hen själv sagt och
 * vad appen fyllt i, utan att leta.
 */
function Granska({ svar, lage, klar, avbryt }) {
  const notis = useNotis();
  const rond = svar.rond;
  const f = rond.forslag || {};
  const [varden, sattVarden] = useState(() => ({ ...(f.varden || {}) }));
  const [andrade, sattAndrade] = useState([]);
  const [avvikelser, sattAvvikelser] = useState(() =>
    (f.avvikelser || []).map((a) => ({ ...a, skapa_arende: !a.atgardad }))
  );
  const [plats, sattPlats] = useState('');
  const [anteckning, sattAnteckning] = useState(f.anteckning || '');
  const [franGivare, sattFranGivare] = useState([]);
  const [sparar, sattSparar] = useState(false);
  const givare = lage?.uppmatt?.wetbulb != null ? lage.uppmatt : null;

  const satt = (falt, v) => {
    sattVarden((f0) => ({ ...f0, [falt]: v === '' ? null : Number(v) }));
    sattAndrade((a) => (a.includes(falt) ? a : [...a, falt]));
  };

  // Kopieringen gäller bara fält som fortfarande bär det kopierade värdet.
  // Rättar någon siffran är den inte längre oförändrad.
  const kopierade = useMemo(
    () => (f.kopierade || []).filter((k) => !andrade.includes(k) && varden[k] != null),
    [f.kopierade, andrade, varden]
  );

  const harvarifran = (falt) => {
    if (franGivare.includes(falt) && !andrade.includes(falt))
      return { text: 'från givaren', farg: 'info' };
    if (andrade.includes(falt)) return { text: 'rättat', farg: 'info' };
    if (kopierade.includes(falt)) return { text: 'oförändrat', farg: 'varning' };
    if ((f.antaganden || []).some((a) => a.falt === falt)) return { text: 'antaget', farg: 'varning' };
    if ((f.fran_ai || []).includes(falt)) return { text: 'tolkat', farg: 'info' };
    if ((f.sagda || []).includes(falt)) return { text: 'sagt', farg: 'ok' };
    return null;
  };

  const bekrafta = async () => {
    sattSparar(true);
    try {
      const r = await api.skapa(`/api/snorond/${rond.id}/bekrafta`, {
        varden,
        kopierade,
        fran_matning_id: f.kopierade_fran?.matning_id ?? null,
        snoplats_id: plats ? Number(plats) : null,
        anteckning: anteckning.trim() || null,
        avvikelser: avvikelser.map((a) => ({
          vad: a.vad,
          titel: a.vad,
          allvarlighet: a.allvarlighet,
          utrustning_id: a.utrustning_id,
          snoplats_id: a.snoplats_id,
          skapa_arende: a.skapa_arende,
        })),
      });
      klar(r);
    } catch (e) {
      notis(e.message, 'fel');
      sattSparar(false);
    }
  };

  const saknas = FALT.filter(([x]) => ['lufttemp', 'luftfukt'].includes(x) && varden[x] == null);

  return (
    <section className="kort">
      <header>
        <h2>Stämmer det här?</h2>
        <p className="liten svag" style={{ margin: '4px 0 12px' }}>
          Ingen mätning är sparad än. Rätta det som blivit fel.
        </p>
      </header>
      <div className="kropp" style={{ paddingTop: 0 }}>
        {rond.transkript && (
          <blockquote className="citat">
            <span className="liten svag">Du sa</span>
            {rond.transkript}
          </blockquote>
        )}

        {f.oforandrat && (
          <div className="meddelande info">
            {kopierade.length
              ? `Inga avvikelser – ${kopierade.length} driftvärden står kvar från ronden ${tid(f.kopierade_fran?.tid)}. De sparas som oförändrade, inte som nya mätningar.`
              : 'Inga avvikelser – men inga driftvärden kunde kopieras. Fyll i dem själv.'}
          </div>
        )}

        {!!(f.ohanterat || []).length && (
          <div className="meddelande varning">
            <strong>Det här kunde jag inte placera</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {f.ohanterat.map((o, i) => <li key={i} className="liten">{o.skal}</li>)}
            </ul>
          </div>
        )}

        {!!(f.omrakningar || []).length && (
          <p className="liten svag">
            {f.omrakningar.map((o) => `”${o.text}” räknades om till ${komma(o.till)} l/s`).join('. ')}.
          </p>
        )}

        <div className="matvarden">
          {FALT.map(([falt, etikett, enhet, lage0]) => {
            const v = harvarifran(falt);
            return (
              <div key={falt}>
                <Text
                  etikett={
                    <>
                      {etikett} ({enhet}) {v && <Bricka farg={v.farg}>{v.text}</Bricka>}
                    </>
                  }
                  varde={varden[falt] ?? ''}
                  satt={(x) => satt(falt, x)}
                  type="number"
                  inputMode={lage0}
                  step="0.1"
                />
                {(f.antaganden || []).filter((a) => a.falt === falt).map((a, i) => (
                  <p key={i} className="liten varningstext" style={{ margin: '-6px 0 10px' }}>{a.text}</p>
                ))}
              </div>
            );
          })}
        </div>

        {!!saknas.length && givare?.temp != null && givare?.fukt != null && (
          <button
            className="genvag"
            onClick={() => {
              sattVarden((v) => ({ ...v, lufttemp: givare.temp, luftfukt: givare.fukt }));
              sattFranGivare(['lufttemp', 'luftfukt']);
              sattAndrade((a) => a.filter((x) => !['lufttemp', 'luftfukt'].includes(x)));
            }}
          >
            <span className="fig" aria-hidden="true">⌁</span>
            <span className="txt">
              <strong>Ta temperaturen från givaren</strong>
              <span className="liten svag">
                {komma(givare.temp)} °C och {komma(givare.fukt)} % just nu, {givare.antal === 1 ? 'en givare' : `${givare.antal} givare`} i backen.
              </span>
            </span>
          </button>
        )}

        <div className={`meddelande ${saknas.length ? 'varning' : 'ok'}`}>
          {saknas.length ? (
            <>Utan {saknas.map(([, e]) => e.toLowerCase()).join(' och ')} går ingen wetbulb att räkna – ronden sparas, men den säger inget om snöläggningen.</>
          ) : (
            <>
              Wetbulb <strong className="num">{komma(rakna(varden))}</strong> °C ur dina siffror.
            </>
          )}
        </div>

        {!!(f.andringar || []).length && (
          <>
            <h3 style={{ margin: '14px 0 6px' }}>Det du ändrat</h3>
            {f.andringar.map((a, i) => (
              <p key={i} className="liten" style={{ margin: '0 0 6px' }}>
                {a.utrustning || a.plats ? <Bricka farg="info">{a.utrustning || a.plats}</Bricka> : null} {a.vad}
              </p>
            ))}
          </>
        )}

        {!!avvikelser.length && (
          <>
            <h3 style={{ margin: '14px 0 6px' }}>Avvikelser</h3>
            {avvikelser.map((a, i) => {
              const andra = (x) => sattAvvikelser(avvikelser.map((y, j) => (j === i ? { ...y, ...x } : y)));
              return (
                <div key={i} className="rondavvikelse">
                  <label className="kryss" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={a.skapa_arende}
                      onChange={(e) => andra({ skapa_arende: e.target.checked })}
                    />
                    <span className="kolumn" style={{ gap: 2 }}>
                      <span>{a.vad}</span>
                      <span className="liten svag">
                        {a.skapa_arende ? 'Blir ett ärende' : 'Bara i journalen'}
                        {a.allvarlighet ? ` · ${ALLVAR[a.allvarlighet] || a.allvarlighet}` : ''}
                      </span>
                    </span>
                  </label>
                  {/* Vilken maskin felet sitter på avgör människan. Hörde
                      tolkningen flera, eller ingen alls, är det en fråga. */}
                  <Val
                    etikett={a.valj ? 'Vilken menade du?' : 'Gäller'}
                    varde={a.snoplats_id ? `p${a.snoplats_id}` : a.utrustning_id ? `u${a.utrustning_id}` : ''}
                    satt={(v) =>
                      andra({
                        snoplats_id: v.startsWith('p') ? Number(v.slice(1)) : null,
                        utrustning_id: v.startsWith('u') ? Number(v.slice(1)) : null,
                      })
                    }
                    tomtext="– ingen särskild maskin –"
                    poster={[
                      ...(lage?.platser || []).map((p) => ({
                        varde: `p${p.id}`,
                        text: p.maskin ? `${p.namn} (${p.maskin})` : p.namn,
                      })),
                      ...(lage?.utrustning || []).map((u) => ({ varde: `u${u.id}`, text: u.namn })),
                    ]}
                  />
                  {a.valj && !!a.namnda?.length && (
                    <p className="liten varningstext" style={{ margin: '-6px 0 0' }}>
                      Du nämnde flera: {a.namnda.map((n0) => n0.namn).join(', ')}.
                    </p>
                  )}
                </div>
              );
            })}
          </>
        )}

        <Val
          etikett="Var i backen mätte du?"
          varde={plats}
          satt={sattPlats}
          tomtext="– ingen särskild position –"
          poster={(lage?.platser || []).map((p) => ({
            varde: String(p.id),
            text: p.maskin ? `${p.namn} (${p.maskin})` : p.namn,
          }))}
        />

        <Omrade etikett="Anteckning" varde={anteckning} satt={sattAnteckning} rows={2} />

        <div className="rad">
          <button className="knapp stor primar" onClick={bekrafta} disabled={sparar}>
            {sparar ? 'Sparar …' : 'Bekräfta ronden'}
          </button>
          <button className="tom" onClick={avbryt} disabled={sparar}>Tillbaka</button>
        </div>
      </div>
    </section>
  );
}

/** Wetbulb ur fälten på skärmen. Samma formel som servern, för att siffran
 *  ska röra sig medan man rättar – servern räknar om den vid bekräftelsen. */
function rakna({ lufttemp, luftfukt, barometer }) {
  if (lufttemp == null || luftfukt == null) return null;
  const es = (T) => 6.112 * Math.exp((17.62 * T) / (243.12 + T));
  const T = Number(lufttemp);
  const R = Math.min(100, Math.max(0.5, Number(luftfukt)));
  if (!Number.isFinite(T) || !Number.isFinite(R)) return null;
  const P = Number(barometer) || 1013.25;
  const e = (R / 100) * es(T);
  let lag = T - 40;
  let hog = T;
  for (let i = 0; i < 60; i++) {
    const m = (lag + hog) / 2;
    if (es(m) - 0.000662 * P * (T - m) - e < 0) lag = m;
    else hog = m;
  }
  return Math.round(((lag + hog) / 2) * 10) / 10 || 0;
}

function Klar({ matning, arenden, kopierade, igen }) {
  const { ga } = useRuta();
  return (
    <section className="kort">
      <div className="slutford">
        <div className="bock" aria-hidden="true">✓</div>
        <h2>Ronden är skriven</h2>
        <p className="liten svag" style={{ margin: 0 }}>
          {String(matning.tid).slice(11, 16)} · wetbulb {komma(matning.wetbulb)} °C ·{' '}
          {matning.klartecken?.text}
        </p>
        {!!kopierade?.length && (
          <p className="liten svag" style={{ margin: 0 }}>
            {kopierade.length} värden sparades som oförändrade från förra ronden.
          </p>
        )}
        {!!arenden?.length && (
          <p className="liten" style={{ margin: 0 }}>
            {arenden.length === 1 ? 'Ett ärende' : `${arenden.length} ärenden`} skapades:{' '}
            {arenden.map((a) => a.titel).join(', ')}
          </p>
        )}
        <div className="knapprad" style={{ width: '100%', marginTop: 8 }}>
          <button className="knapp primar" onClick={igen}>Ny rond</button>
          <button className="tom" onClick={() => ga('mitt')}>Klar för nu</button>
        </div>
      </div>
    </section>
  );
}
