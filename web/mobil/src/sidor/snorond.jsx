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
import { Ark, Bricka, Omrade, Text, Val, useHamta, useNotis, Vanta } from '../delar.jsx';
import { klockslag, useInspelning } from '../../../delad/inspelning.js';
import { koa, laddaVantande, prenumerera, skicka, tom } from '../snoronder.js';

/** Fälten ronden kan bära, i den ordning man säger dem. */
const FALT = [
  ['lufttemp', 'Lufttemperatur', '°C', 'decimal'],
  ['luftfukt', 'Luftfuktighet', '%', 'decimal'],
  ['vattentryck', 'Vattentryck', 'bar', 'decimal'],
  ['lufttryck', 'Lufttryck', 'bar', 'decimal'],
  ['vattenflode', 'Vattenflöde', 'l/s', 'decimal'],
  // Snödjupet står efter driftvärdena och före vädret: det är det man går
  // ut och mäter, inte något maskinen visar.
  ['snodjup', 'Snödjup', 'cm', 'decimal'],
  ['barometer', 'Barometer', 'hPa', 'decimal'],
  ['vind_styrka', 'Vind', 'm/s', 'decimal'],
];

/**
 * Det som står på lappen "det här säger du".
 *
 * Barometern och vinden hämtas ur prognosen och är inget man går ut och
 * läser av, så de står inte där. Snödjupet gör man – och sägs det inte
 * finns det ingen annanstans att hämta det ifrån.
 */
const ATTSAGA = FALT.filter(([f]) => !['barometer', 'vind_styrka'].includes(f));

/** Allvarligheten med ord, som i ärendelistan. */
const ALLVAR = {
  sakerhetsrisk: 'säkerhetsrisk', driftstopp: 'driftstopp',
  begransar: 'begränsar driften', kosmetisk: 'kosmetiskt',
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

  const beratta = async ({ blob = null, egen = null }) => {
    const kropp = { text: egen ?? (text.trim() || null) };
    if (!blob && !kropp.text) return notis('Spela in eller skriv något först', 'fel');
    sattSteg(blob ? 'Skriver av inspelningen …' : 'Tolkar …');
    try {
      // Ljudet går som ljud, rakt in och vidare till Whisper. Texten går
      // som JSON – den har inget att vinna på en egen väg.
      const r = blob
        ? await api.ljud('/api/snorond/ljud?kalla=mobil', blob)
        : await api.skapa('/api/snorond/tal', { ...kropp, kalla: 'mobil' });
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
        // Kön går den äldre vägen: en data-URL är text och överlever i
        // localStorage, vilket en Blob inte gör. Kostnaden tas bara när
        // täckningen redan svikit.
        koa({ ...kropp, ljud: blob ? await tillDataUrl(blob) : null });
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

  // Stoppad inspelning skickas av sig själv. Att trycka en gång till för
  // att "skicka" är ett steg som bara kan glömmas bort – man har redan
  // sagt det man ville säga.
  useEffect(() => {
    if (mik.blob && !mik.spelar && !steg && !rond && !klart) beratta({ blob: mik.blob });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mik.blob]);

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
      {/* Tre saker, i den ordningen: vad som är trasigt, hur kallt det är
          och hur länge, och vad du ska göra. Allt annat ligger under
          vikningen eller bakom ett tryck. En rond går man med vantar på,
          i mörker, varannan timme – skärmen ska kunna läsas på två
          sekunder. */}
      <Avvikelser poster={d?.avvikelser} />

      <Laget lage={d} laddar={lage.laddar} fel={lage.fel} />

      {/* Två val. Spela in när något hänt, och två ord när inget hänt. */}
      <div className="tvaval">
        <button
          className={`valknapp spela ${mik.spelar ? 'spelar' : ''}`}
          onClick={mik.spelar ? mik.stoppa : mik.starta}
          disabled={!!steg}
        >
          <span className="fig" aria-hidden="true">{mik.spelar ? '■' : '●'}</span>
          <strong>{mik.spelar ? klockslag(mik.sekunder) : 'Spela in ronden'}</strong>
          <span className="liten">
            {mik.spelar ? 'Tryck för att stoppa' : 'Temperatur, tryck, flöde, ändringar'}
          </span>
        </button>

        <button
          className="valknapp inga"
          onClick={() => beratta({ egen: 'Inga avvikelser.' })}
          disabled={!!steg || mik.spelar}
        >
          <span className="fig" aria-hidden="true">✓</span>
          <strong>Inga avvikelser</strong>
          <span className="liten">
            {d?.forra?.duger_att_kopiera
              ? `Värdena står kvar från ${tid(d.forra.tid)}`
              : 'Du får fylla i värdena själv'}
          </span>
        </button>
      </div>

      {!!steg && (
        <p className="liten svag mitten" style={{ margin: 0 }}>
          {steg} Avskriften görs på klubbens egen server – ljudet lämnar
          aldrig huset. Ingen mätning sparas förrän du bekräftat.
        </p>
      )}

      {mik.fel && <p className="meddelande fel" style={{ margin: 0 }}>{mik.fel}</p>}

      {/* Allt nedanför är tyst: det ska finnas, men inte stå i vägen. */}
      <Mera
        lage={d}
        text={text}
        sattText={sattText}
        beratta={beratta}
        steg={steg}
        harJour={harJour}
        position={{ punkt: d?.punkt, nekad, fragar, tillfragad, fraga }}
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

      {harJour && (
        <Jourknapp
          oppenFran={jourrop || null}
          stangd={() => sattJourrop(0)}
        />
      )}
    </>
  );
}

/** Blob till data-URL. Bara för kön: localStorage rymmer text, inte Blob. */
const tillDataUrl = (blob) =>
  new Promise((klar, fel) => {
    const lasare = new FileReader();
    lasare.onerror = () => fel(new Error('Kunde inte läsa inspelningen'));
    lasare.onload = () => klar(lasare.result);
    lasare.readAsDataURL(blob);
  });

/**
 * Det som inte ryms i två val, bakom ett tryck.
 *
 * Att skriva i stället för att tala, vad ronden ska innehålla, förra
 * rondens siffror och var prognosen gäller. Allt behövs ibland; inget
 * behövs varje gång, och varannan timme hela natten är "ibland" sällan.
 */
function Mera({ lage, text, sattText, beratta, steg, harJour, position }) {
  const [oppen, sattOppen] = useState(false);
  const forra = lage?.forra;

  if (!oppen)
    return (
      <button className="mera" onClick={() => sattOppen(true)}>
        Skriv i stället, eller se förra ronden
        {forra ? ` · ${tid(forra.tid)}` : ''}
      </button>
    );

  return (
    <>
      <section className="kort">
        <header>
          <div className="rad-mellan">
            <h2>Skriv ronden</h2>
            <button className="tom" onClick={() => sattOppen(false)}>Dölj</button>
          </div>
        </header>
        <div className="kropp" style={{ paddingTop: 4 }}>
          <Omrade
            etikett=""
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
        </div>
      </section>

      <Rondlistan forra={forra} />
      {!!forra && <Forra forra={forra} />}
      <Positionsrad {...position} />
    </>
  );
}

/**
 * Det som är trasigt, överst och i rött.
 *
 * Allvarligast först, och bara två. Rondskärmen ska gå att läsa på två
 * sekunder – en vägg av fjorton rader slutar man läsa, och då hjälper
 * ingen av dem. Resten räknas i rubriken och fälls ut på ett tryck.
 */
function Avvikelser({ poster }) {
  const [alla, sattAlla] = useState(false);
  if (!poster?.length) return null;
  const visade = alla ? poster : poster.slice(0, 2);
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
              {/* Datumet är borta med flit: poängen är att det är trasigt
                  nu, inte när någon skrev ner det. Det står i ärendet. */}
              <span className="liten svag">
                {[ALLVAR[a.allvarlighet] || a.allvarlighet, a.utrustning || a.omrade]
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
            {ATTSAGA.map(([f, etikett, enhet]) => (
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
 * Temperaturen, och hur länge den håller.
 *
 * Det är de två sakerna ronden avgörs på: är det kallt nog just nu, och
 * hur länge till. Allt annat – fukt, barometer, vind, var prognosen gäller
 * – står i granskningen eller under Mera. Ett kort man ska kunna läsa med
 * vantar på, i mörker, utan att stanna.
 */
function Laget({ lage, laddar, fel }) {
  const [grafer, sattGrafer] = useState(false);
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
  const kor = o?.lage === 'kor';

  return (
    <section className={`kort laget ${kor ? 'kor' : o?.lage === 'stillastaende' ? 'varmt' : ''}`}>
      <div className="kropp">
        <div className="grad">
          <strong className="num">{vk == null ? '–' : komma(vk)}</strong>
          <span className="enhet">°C<br /><span className="liten svag">wetbulb</span></span>
          <span className="kalla liten svag">
            {visat ? `${visat.antal} givare i backen` : p ? 'ur prognosen' : 'ingen källa'}
          </span>
        </div>

        <p className="haller">{hallertext(o)}</p>

        {/* Prognosen i ord: håller det, åt vilket håll går det, och är
            något på väg som gör att man ska passa upp. Den som går ronden
            har inte tid att läsa en tabell. */}
        {!!lage.ord?.length && (
          <ul className="prognosord">
            {lage.ord.slice(0, 4).map((rad) => <li key={rad}>{rad}</li>)}
          </ul>
        )}

        {!!p?.h4?.punkter?.length && <Fyra punkter={p.h4.punkter} />}

        {!!p?.h12?.punkter?.length && (
          <button className="mera" onClick={() => sattGrafer(true)}>
            YR och SMHI, timme för timme
          </button>
        )}

        {lage.prognos_fel && (
          <p className="liten varningstext" style={{ margin: '10px 0 0' }}>
            Prognosen kunde inte hämtas: {lage.prognos_fel}
          </p>
        )}
      </div>

      {grafer && <Grafark prognos={p} stang={() => sattGrafer(false)} />}
    </section>
  );
}

/**
 * En graf per källa, inte en för medelvärdet.
 *
 * Medelvärdet döljer det enda som är värt att veta när källorna är oense:
 * att de är oense. Ligger YR en grad under SMHI är natten osäker, och det
 * ska synas som två kurvor som går isär – inte som ett lugnt streck.
 */
function Grafark({ prognos, stang }) {
  const punkter = prognos.h12.punkter;
  const nycklar = [...new Set(punkter.flatMap((p) => Object.keys(p.kallor || {})))];
  const namn = Object.fromEntries((prognos.kallor || []).map((k) => [k.nyckel, k.namn || k.nyckel]));

  // Samma skala i båda graferna. Med var sin skala ser två kurvor likadana
  // ut hur långt isär de än ligger, och då hade texten under dem – "går
  // kurvorna isär är natten osäker" – varit en lögn.
  const alla = punkter.flatMap((p) => nycklar.map((n) => p.kallor?.[n]?.wetbulb)).filter((v) => v != null);
  const skala = alla.length
    ? { lag: Math.min(...alla, GRANS) - 0.5, hog: Math.max(...alla, GRANS) + 0.5 }
    : null;

  return (
    <Ark titel="Prognosen timme för timme" stang={stang}>
      {nycklar.map((nyckel) => {
        const serie = punkter.map((p) => ({ tid: p.tid, wetbulb: p.kallor?.[nyckel]?.wetbulb ?? null }));
        const med = serie.filter((p) => p.wetbulb != null);
        return (
          <div key={nyckel} className="kallgraf">
            <div className="rad-mellan">
              <strong>{namn[nyckel] || nyckel}</strong>
              <span className="liten svag num">
                {med.length
                  ? `${komma(Math.min(...med.map((p) => p.wetbulb)))} – ${komma(Math.max(...med.map((p) => p.wetbulb)))} °C`
                  : 'ingen serie'}
              </span>
            </div>
            <Kurva punkter={serie} skala={skala} />
          </div>
        );
      })}

      {/* Källorna var för sig säger ingenting om varandra. Den här raden
          gör det. */}
      <p className="liten svag" style={{ margin: 0 }}>
        Linjen är wetbulb, våttemperaturen, inte lufttemperaturen – det är den snön läggs
        efter. Strecket ligger på {komma(GRANS)} °C, där produktionen slutar
        vara möjlig. Går kurvorna isär är natten osäker.
      </p>
    </Ark>
  );
}

/** Wetbulb över tolv timmar, med produktionsgränsen som streck. */
function Kurva({ punkter, skala = null, hojd = 92 }) {
  const med = punkter.filter((p) => p.wetbulb != null);
  if (med.length < 2) return <p className="liten svag">För få timmar att rita.</p>;
  const b = 320;
  const varden = med.map((p) => p.wetbulb);
  const lag = skala?.lag ?? Math.min(...varden, GRANS) - 0.5;
  const hog = skala?.hog ?? Math.max(...varden, GRANS) + 0.5;
  const x = (i) => (i / (punkter.length - 1)) * b;
  const y = (v) => hojd - ((v - lag) / (hog - lag)) * hojd;
  // En lucka i serien bryter linjen i stället för att dras rakt igenom –
  // och `M` måste följa på luckan, annars börjar banan med ett `L` och
  // webbläsaren vägrar rita någonting alls.
  let borjat = false;
  const bana = punkter
    .map((p, i) => {
      if (p.wetbulb == null) { borjat = false; return null; }
      const kommando = borjat ? 'L' : 'M';
      borjat = true;
      return `${kommando}${x(i).toFixed(1)} ${y(p.wetbulb).toFixed(1)}`;
    })
    .filter(Boolean)
    .join(' ');

  return (
    <svg className="kurva" viewBox={`0 0 ${b} ${hojd + 16}`} role="img" aria-label="Wetbulb timme för timme">
      <line x1="0" x2={b} y1={y(GRANS)} y2={y(GRANS)} className="gransen" />
      <path d={bana} className="linjen" />
      {punkter.map((p, i) =>
        i % 3 === 0 ? (
          <text key={p.tid} x={x(i)} y={hojd + 13} className="klockan" textAnchor={i === 0 ? 'start' : 'middle'}>
            {tid(p.tid)}
          </text>
        ) : null
      )}
    </svg>
  );
}

const GRANS = -2.5;

/**
 * Timme för timme, platt.
 *
 * Förut stod här tre tal och en stapel per timme. Trenden syns lika bra i
 * ett tal, prognosen står i ord ovanför och kurvorna ligger ett tryck bort
 * – resten var utfyllnad på en skärm som ska läsas på två sekunder.
 */
function Fyra({ punkter }) {
  return (
    <div className="timmar" aria-label="Timme för timme framåt">
      {punkter.slice(0, 6).map((p) => (
        <div key={p.tid} className={`timme ${p.wetbulb != null && p.wetbulb < GRANS ? 'kor' : 'stopp'}`}>
          <span className="mini">{tid(p.tid)}</span>
          <strong className="num">{komma(p.wetbulb)}</strong>
        </div>
      ))}
    </div>
  );
}

/**
 * Hur länge det håller, i en mening.
 *
 * Omslaget vet både vilket läge vi står i och när det vänder. Står det
 * inget omslag inom prognosen sägs det – att utelämna raden hade sett ut
 * som att den som läser missat något.
 */
function hallertext(o) {
  if (!o || o.lage === 'okant') return 'Prognosen räcker inte till för att säga hur länge det håller.';
  if (o.lage === 'kor')
    return o.slag === 'stopp'
      ? `Håller till ${tid(o.tid)} – ${komma(o.om_timmar)} timmar kvar.`
      : `Håller hela prognosen ut, till ${tid(o.horisont_till)}.`;
  return o.slag === 'start'
    ? `För varmt. Går att köra ${tid(o.tid)}, om ${komma(o.om_timmar)} timmar` +
      (o.varar_timmar ? ` – och håller då ${o.varar_timmar} timmar.` : '.')
    : `För varmt hela prognosen ut, till ${tid(o.horisont_till)}.`;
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
        <p className="liten svag" style={{ margin: '3px 0 10px' }}>
          Inget är sparat än.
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
