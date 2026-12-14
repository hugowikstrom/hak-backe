// Jourknappen: vem man ringer när något gått sönder.
//
// Knappen ringer inte. Den visar vem som har jour och vad numret är, och
// sedan trycker man själv. Det är skillnaden mellan att väcka rätt person
// och att råka ringa någon klockan tre på natten med fickan.
//
// Därför två spärrar, båda avsiktliga:
//
//   HÅLL KVAR. Ett tryck i förbifarten öppnar ingenting. Ringen fylls
//   medan man håller, så att det syns att knappen gör något och hur
//   långt det är kvar.
//
//   INGET NUMMER RINGS AUTOMATISKT. Arket visar namnet, numret och vad
//   klockan är på jourpasset. Samtalet startar först när man trycker på
//   numret.
//
// Tangentbord kommer förbi hållkravet med Enter: att hålla en knapp är
// inte något man gör med tangentbord, och spärren finns mot fickor.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Ark, Bricka, useNotis, Vanta } from './delar.jsx';

/** Hur länge knappen ska hållas. Lång nog för fickan, kort nog för vanten. */
const HALL_MS = 700;

const klocka = (t) => String(t || '').slice(11, 16);
const dag = (t) => String(t || '').slice(0, 10);

export function Jourknapp({ etikett = 'Ring jour', oppenFran = null, stangd = null }) {
  const notis = useNotis();
  const [andel, sattAndel] = useState(0);
  const [oppen, sattOppen] = useState(false);
  const [lage, sattLage] = useState(null);
  const [hamtar, sattHamtar] = useState(false);
  const timer = useRef(null);
  const start = useRef(0);

  const oppna = useCallback(async () => {
    sattOppen(true);
    sattHamtar(true);
    try {
      sattLage(await api.hamta('/api/jour/nu'));
    } catch (e) {
      notis(`Jourläget kunde inte hämtas: ${e.message}`, 'fel');
      sattLage(null);
    } finally {
      sattHamtar(false);
    }
  }, [notis]);

  // Rösten säger "ring jour" – då öppnas samma ark, utan att hålla.
  useEffect(() => {
    if (oppenFran) oppna();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oppenFran]);

  const slapp = useCallback(() => {
    cancelAnimationFrame(timer.current);
    timer.current = null;
    sattAndel(0);
  }, []);

  const grip = useCallback(
    (e) => {
      // Bara vänster musknapp och enkelt finger. Ett andra finger ska inte
      // starta om räkningen.
      if (e.button != null && e.button !== 0) return;
      if (timer.current) return;
      start.current = Date.now();
      const tick = () => {
        const a = Math.min(1, (Date.now() - start.current) / HALL_MS);
        sattAndel(a);
        if (a >= 1) {
          slapp();
          oppna();
        } else timer.current = requestAnimationFrame(tick);
      };
      timer.current = requestAnimationFrame(tick);
    },
    [oppna, slapp]
  );

  useEffect(() => () => cancelAnimationFrame(timer.current), []);

  const stang = () => {
    sattOppen(false);
    sattLage(null);
    stangd?.();
  };

  return (
    <>
      <button
        type="button"
        className={`jourknapp ${andel > 0 ? 'haller' : ''}`}
        style={{ '--andel': andel }}
        onPointerDown={grip}
        onPointerUp={slapp}
        onPointerLeave={slapp}
        onPointerCancel={slapp}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            oppna();
          }
        }}
        aria-label={`${etikett} – håll knappen intryckt`}
      >
        <span className="ring" aria-hidden="true">
          <span className="fyllning" />
          <span className="lur">☎</span>
        </span>
        <span className="txt">
          <strong>{etikett}</strong>
          <span className="liten">
            {andel > 0 ? 'Håll kvar …' : 'Håll inne – inget ringer av sig självt'}
          </span>
        </span>
      </button>

      {oppen && (
        <Ark titel="Jour" stang={stang}>
          {hamtar ? <Vanta>Hämtar jourläget …</Vanta> : <Jourark lage={lage} />}
        </Ark>
      )}
    </>
  );
}

/** Innehållet i arket: vem, vilket nummer, och hur länge. */
function Jourark({ lage }) {
  if (!lage) return <p>Jourläget kunde inte hämtas. Fråga backansvarig vem som har jour.</p>;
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
