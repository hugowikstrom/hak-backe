// Jourknappen: vem man ringer när något gått sönder.
//
// Knappen bär svaret på sin framsida. Det står Jour, och under det namnet
// och numret på den som har jour just nu. Den som står vid en trasig pump
// klockan två på natten ska se vem hen får väcka utan att trycka först.
//
// Att ringa kräver att man håller inne knappen. Ringen fylls medan man
// håller, och när den är full går samtalet. Det är med flit: ett tryck i
// förbifarten, eller en ficka, ska inte väcka någon klockan tre. Ett kort
// tryck öppnar i stället detaljerna – de andra numren, nästa jourpass och
// vad som står på passet.
//
// Tangentbord ringer med Enter utan att hålla. Att hålla en knapp är inte
// något man gör med tangentbord, och spärren finns mot fickor.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Ark, Bricka, useNotis, Vanta } from './delar.jsx';

/** Hur länge knappen ska hållas. Lång nog för fickan, kort nog för vanten. */
const HALL_MS = 900;

const klocka = (t) => String(t || '').slice(11, 16);
const dag = (t) => String(t || '').slice(0, 10);

export function Jourknapp({ oppenFran = null, stangd = null }) {
  const notis = useNotis();
  const [andel, sattAndel] = useState(0);
  const [lage, sattLage] = useState(null);
  const [fel, sattFel] = useState(null);
  const [oppen, sattOppen] = useState(false);
  const timer = useRef(null);
  const start = useRef(0);
  const ringde = useRef(false);

  const hamta = useCallback(async () => {
    try {
      sattLage(await api.hamta('/api/jour/nu'));
      sattFel(null);
    } catch (e) {
      sattFel(e.message);
    }
  }, []);

  // Läget hämtas direkt, för namnet och numret står på knappen. Hämtas det
  // först när man trycker står knappen tom just när den behövs.
  useEffect(() => { hamta(); }, [hamta]);

  const ring = useCallback(() => {
    const r = lage?.ring;
    if (!r?.lank) {
      notis(lage ? 'Det finns inget journummer att ringa' : 'Jourläget är inte hämtat ännu', 'fel');
      sattOppen(true);
      return;
    }
    ringde.current = true;
    window.location.href = `tel:${r.lank}`;
  }, [lage, notis]);

  // Rösten säger "ring jour" – då öppnas detaljerna, med numret att trycka
  // på. Appen ringer inte åt någon utan att handen bett om det.
  useEffect(() => {
    if (oppenFran) {
      hamta();
      sattOppen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oppenFran]);

  const slapp = useCallback(() => {
    cancelAnimationFrame(timer.current);
    timer.current = null;
    const holl = Date.now() - start.current;
    sattAndel(0);
    // Kort tryck visar detaljerna; långt tryck har redan ringt.
    if (start.current && !ringde.current && holl < HALL_MS) sattOppen(true);
    start.current = 0;
    ringde.current = false;
  }, []);

  const grip = useCallback(
    (e) => {
      if (e.button != null && e.button !== 0) return;
      if (timer.current) return;
      ringde.current = false;
      start.current = Date.now();
      const tick = () => {
        const a = Math.min(1, (Date.now() - start.current) / HALL_MS);
        sattAndel(a);
        if (a >= 1) {
          cancelAnimationFrame(timer.current);
          timer.current = null;
          sattAndel(0);
          ringde.current = true;
          start.current = 0;
          ring();
        } else timer.current = requestAnimationFrame(tick);
      };
      timer.current = requestAnimationFrame(tick);
    },
    [ring]
  );

  useEffect(() => () => cancelAnimationFrame(timer.current), []);

  const stang = () => {
    sattOppen(false);
    stangd?.();
  };

  const r = lage?.ring;
  const rad = r
    ? [r.namn, r.nummer]
    : fel
      ? ['Jourläget kunde inte hämtas', fel]
      : lage
        ? ['Ingen jour är schemalagd', 'Tryck för att se varför']
        : ['Hämtar …', ''];

  return (
    <>
      <button
        type="button"
        className={`jourknapp ${andel > 0 ? 'haller' : ''} ${r ? '' : 'tyst'}`}
        style={{ '--andel': andel }}
        onPointerDown={grip}
        onPointerUp={slapp}
        onPointerLeave={slapp}
        onPointerCancel={slapp}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); ring(); }
          if (e.key === ' ') { e.preventDefault(); sattOppen(true); }
        }}
        aria-label={r ? `Jour: ${r.namn}, ${r.nummer}. Håll inne för att ringa.` : 'Jour'}
      >
        <span className="ring" aria-hidden="true">
          <span className="fyllning" />
          <span className="lur">☎</span>
        </span>
        <span className="txt">
          <span className="etikett">Jour</span>
          <strong className="namn">{rad[0]}</strong>
          <span className="num">{rad[1]}</span>
        </span>
        <span className="hall liten" aria-hidden="true">
          {andel > 0 ? 'Håll kvar …' : r ? 'Håll inne för att ringa' : ''}
        </span>
      </button>

      {oppen && (
        <Ark titel="Jour" stang={stang}>
          {!lage && !fel ? <Vanta>Hämtar jourläget …</Vanta> : <Jourark lage={lage} fel={fel} />}
        </Ark>
      )}
    </>
  );
}

/** Detaljerna: de andra numren, nästa pass och vad som står på passet. */
function Jourark({ lage, fel }) {
  if (!lage)
    return (
      <p className="meddelande fel" style={{ margin: 0 }}>
        Jourläget kunde inte hämtas{fel ? `: ${fel}` : ''}. Fråga backansvarig vem som har jour.
      </p>
    );
  const { ring, jour, reservnummer, nasta, lucka, utan_nummer, text } = lage;

  return (
    <>
      <p className={`meddelande ${ring ? (lucka ? 'varning' : 'ok') : 'fel'}`} style={{ margin: 0 }}>
        {text}
      </p>

      {ring ? (
        <a className="jourring" href={`tel:${ring.lank}`}>
          <span className="fig" aria-hidden="true">☎</span>
          <span className="txt">
            <strong>{ring.namn}</strong>
            <span className="num">{ring.nummer}</span>
            <span className="liten">
              {ring.kalla === 'reservnummer'
                ? 'Klubbens reservnummer – ingen är schemalagd just nu'
                : ring.slag === 'reserv'
                  ? 'Reserv i schemat'
                  : `Jour till ${dag(ring.till) === dag(lage.nu) ? '' : 'i morgon '}${klocka(ring.till)}`}
            </span>
            {ring.anteckning && <span className="liten svag">{ring.anteckning}</span>}
          </span>
        </a>
      ) : (
        <p className="liten varningstext" style={{ margin: 0 }}>
          Det finns inget nummer att ringa. Lägg in ett jourpass eller ett
          reservnummer under Jour i Backis.
        </p>
      )}

      {/* De andra i schemat, när flera står på samtidigt. Jämförs på id och
          inte på objektet: läget kommer som JSON, och då är `ring` en egen
          kopia av samma pass – annars står den man ska ringa två gånger. */}
      {jour.filter((p) => p.id !== ring?.id && p.ringbar).map((p) => (
        <a key={p.id} className="jourrad" href={`tel:${p.lank}`}>
          <span className="vaxa">
            <strong>{p.namn}</strong>{' '}
            {p.slag === 'reserv' && <Bricka>reserv</Bricka>}
            <span className="liten svag"> · {p.nummer}</span>
            {p.anteckning && <span className="liten svag"><br />{p.anteckning}</span>}
          </span>
          <span aria-hidden="true">☎</span>
        </a>
      ))}

      {!!utan_nummer.length && (
        <p className="liten varningstext" style={{ margin: 0 }}>
          {utan_nummer.map((p) => p.namn).join(' och ')} står i schemat utan
          telefonnummer och går inte att ringa härifrån.
        </p>
      )}

      {reservnummer?.ringbar && ring?.kalla !== 'reservnummer' && (
        <a className="jourrad" href={`tel:${reservnummer.lank}`}>
          <span className="vaxa">
            <strong>{reservnummer.namn}</strong>
            <span className="liten svag"> · {reservnummer.nummer} · om ingen annan svarar</span>
          </span>
          <span aria-hidden="true">☎</span>
        </a>
      )}

      {nasta && (
        <p className="liten svag" style={{ margin: 0 }}>
          Nästa jourpass: {nasta.namn || 'okänd'}, {dag(nasta.fran)} {klocka(nasta.fran)}.
        </p>
      )}

      <p className="liten svag" style={{ margin: 0 }}>
        Är det fara för liv eller hälsa: ring 112 först, jouren sedan.
      </p>
    </>
  );
}
