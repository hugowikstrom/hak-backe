// Årshjulet.
//
// Sidan svarar på en fråga som ingen i en liten förening kan svara på i
// dag: vad skulle vi ha gjort nu? Kallelsen tre veckor före årsmötet,
// liftbesiktningen före första driftdagen, LOK-rapporten senast den 25:e.
// Allt står i stadgarna och i huvudet på den som suttit längst.
//
// Tre val styr utseendet:
//
//   "Nu" står överst och resten är historia. Den som öppnar sidan i
//   oktober ska inte behöva skrolla förbi juli för att se besiktningen.
//
//   Varje punkt har en väg vidare. En påminnelse utan knapp är bara en
//   anklagelse – trycker man på "Debitera medlemsavgifterna" ska man
//   hamna på avgiftssidan, inte på en text om att man borde.
//
//   Året visas i verksamhetsår, inte kalenderår. En skidklubbs år går
//   vid juli; delar man det vid nyår hamnar årsmötet i juni i ett annat
//   år än budgeten som beslutades där.
import { useState } from 'react';
import { api } from '../api.js';
import { Lank } from '../app.jsx';
import {
  Bricka, Kort, Lada, Nyckeltal, Text, Tomt, useHamta, useNotis, Vanta,
} from '../delar/bitar.jsx';

const MANAD = [null, 'Januari', 'Februari', 'Mars', 'April', 'Maj', 'Juni',
  'Juli', 'Augusti', 'September', 'Oktober', 'November', 'December'];
// Verksamhetsåret börjar i juli.
const HJULET = [7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6];
const ANSVARSNAMN = {
  ordforande: 'Ordföranden', vice_ordforande: 'Vice ordföranden', kassor: 'Kassören',
  sekreterare: 'Sekreteraren', revisor: 'Revisorn', sektionsansvarig: 'Sektionsansvarig',
  backansvarig: 'Backansvarig', anlaggningsansvarig: 'Anläggningsansvarig',
};

export function Arshjul() {
  const notis = useNotis();
  const [ar, sattAr] = useState(null);
  const { data, laddar, uppdatera } = useHamta(
    () => api.hamta(`/api/arshjul${ar ? `?ar=${ar}` : ''}`), [ar]
  );
  const [vald, sattVald] = useState(null);

  if (laddar && !data) return <Vanta />;
  if (!data) return <Tomt>Kunde inte hämta årshjulet.</Tomt>;

  const { punkter, lage, nu } = data;
  const visatAr = data.ar;

  const kvittera = async (p, status, anteckning) => {
    try {
      await api.spara(`/api/arshjul/${p.id}`, { ar: visatAr, status, anteckning });
      notis(status === 'klar' ? `${p.rubrik}: klar.`
        : status === 'hoppad' ? `${p.rubrik}: överhoppad.`
          : `${p.rubrik}: ${status}.`);
      uppdatera();
      sattVald(null);
    } catch (e) { notis(e.message, 'fel'); }
  };

  return (
    <div className="sida">
      <div className="rad hopp gap-16">
        <div>
          <h2>Årshjulet</h2>
          <p className="liten svag">
            Föreningsåret {lage.beteckning}, juli till juni.
          </p>
        </div>
        <div className="knapprad">
          <button className="liten" onClick={() => sattAr(visatAr - 1)}>← {visatAr - 1}/{String(visatAr).slice(2)}</button>
          {ar !== null && <button className="liten" onClick={() => sattAr(null)}>I dag</button>}
          <button className="liten" onClick={() => sattAr(visatAr + 1)}>{visatAr + 1}/{String(visatAr + 2).slice(2)} →</button>
        </div>
      </div>

      <Kort tat>
        <div className="rad gap-16 bryt">
          <Nyckeltal etikett="Avklarat" varde={`${lage.klara} / ${lage.antal}`}
            farg={lage.klara === lage.antal ? 'ok' : ''} />
          {!!lage.harledda && (
            <Nyckeltal etikett="Läst ur registren" varde={lage.harledda} />
          )}
          <Nyckeltal etikett="Försenat" varde={lage.forsenade}
            farg={lage.forsenade ? 'fara' : 'ok'} />
          <Nyckeltal etikett="Snart" varde={lage.snart} farg={lage.snart ? 'varning' : ''} />
          {!!lage.hoppade && <Nyckeltal etikett="Överhoppat" varde={lage.hoppade} />}
        </div>
      </Kort>

      {/* Det som kräver något i dag, i den ordning det brinner. */}
      <Kort titel="Nu" undertext={nu.length ? null : 'Ingenting är försenat och inget närmar sig.'}>
        {!nu.length
          ? <Tomt>Hjulet är i fas.</Tomt>
          : nu.map((p) => <Punktrad key={p.id} p={p} vidVal={() => sattVald(p)} framhav />)}
      </Kort>

      {HJULET.map((m) => {
        const i = punkter.filter((p) => p.manad === m);
        if (!i.length) return null;
        return (
          <Kort key={m} titel={MANAD[m]} tat>
            {i.map((p) => <Punktrad key={p.id} p={p} vidVal={() => sattVald(p)} />)}
          </Kort>
        );
      })}

      {vald && (
        <Punktlada
          p={vald}
          ar={visatAr}
          stang={() => sattVald(null)}
          kvittera={kvittera}
        />
      )}
    </div>
  );
}

/**
 * En rad i hjulet.
 *
 * Läget står som bricka till vänster och inte som färg på texten: en
 * färgkodning utan ord är oläslig för den som inte lärt sig den, och
 * årshjulet läses av nya styrelseledamöter.
 */
function Punktrad({ p, vidVal, framhav = false }) {
  return (
    <div
      className={`beslutsrad${framhav && p.forsenad ? ' farorad' : ''}`}
      onClick={vidVal}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && vidVal()}
    >
      <div className="rad hopp gap-16">
        <div>
          <Lagesbricka p={p} />
          <strong> {p.rubrik}</strong>
          {!!p.ansvar && (
            <span className="liten svag"> · {ANSVARSNAMN[p.ansvar] || p.ansvar}</span>
          )}
        </div>
        <span className={`liten ${p.forsenad ? 'farotext' : 'svag'}`}>
          {p.forfaller}
          {!p.avslutad && ` · ${dagtext(p.dagar_kvar)}`}
        </span>
      </div>
      {framhav && !!p.beskrivning && <p className="liten svag">{p.beskrivning}</p>}
    </div>
  );
}

const Lagesbricka = ({ p }) => (
  // Härledd klarmarkering får sin egen text. "Klar" när ingen bockat av
  // är ett påstående systemet gjort, och läsaren ska kunna se skillnaden.
  p.status === 'klar' && p.harledd ? <Bricka farg="ok" title={p.bevis}>Gjort</Bricka>
    : p.status === 'klar' ? <Bricka farg="ok">Klar</Bricka>
      : p.status === 'hoppad' ? <Bricka>Överhoppad</Bricka>
        : p.forsenad ? <Bricka farg="fara">Försenad</Bricka>
          : p.snart ? <Bricka farg="varning">Snart</Bricka>
            : p.status === 'pagar' ? <Bricka farg="info">Pågår</Bricka>
              : <Bricka>Väntar</Bricka>
);

/** "om 12 dagar", "i dag", "14 dagar sedan". Dagar läses lättare än datum. */
function dagtext(dagar) {
  if (dagar === 0) return 'i dag';
  if (dagar > 0) return `om ${dagar} ${dagar === 1 ? 'dag' : 'dagar'}`;
  const n = -dagar;
  return `${n} ${n === 1 ? 'dag' : 'dagar'} sedan`;
}

function Punktlada({ p, ar, stang, kvittera }) {
  const [anteckning, sattAnteckning] = useState(p.anteckning || '');
  const [hoppar, sattHoppar] = useState(false);

  return (
    <Lada titel={p.rubrik} stang={stang}>
      <div className="rad gap-16">
        <Nyckeltal etikett="Ska vara klart" varde={p.forfaller} />
        <Nyckeltal etikett="Läge" varde={p.forsenad ? 'Försenad' : null}
          farg={p.forsenad ? 'fara' : ''}>
          {!p.forsenad && <Lagesbricka p={p} />}
        </Nyckeltal>
        {!!p.ansvar && <Nyckeltal etikett="Ansvar" varde={ANSVARSNAMN[p.ansvar] || p.ansvar} />}
      </div>

      {!!p.beskrivning && <p>{p.beskrivning}</p>}

      {!!p.bevis && (
        <div className="meddelande ok liten">
          Systemet läste det ur registren: {p.bevis} Ingen har bockat av punkten – gör det om du
          vill att det ska stå vem som svarade för den.
        </div>
      )}

      {!!p.klar_tid && (
        <p className="liten svag">
          {p.status === 'hoppad' ? 'Överhoppad' : 'Klarmarkerad'} {p.klar_tid.slice(0, 10)}
          {p.klar_av ? ` av ${p.klar_av}` : ''}.
          {!!p.anteckning && ` ${p.anteckning}`}
        </p>
      )}

      {/* Vägen vidare. Utan den är punkten bara en anklagelse. */}
      {!!p.sida && (
        <Lank className={`knapp ${p.avslutad ? '' : 'primar'}`} till={p.sida} onClick={stang}>
          {p.avslutad ? 'Öppna sidan' : 'Gå dit och gör det'}
        </Lank>
      )}

      {!p.far_kvittera ? (
        <p className="liten svag">
          Punkten kvitteras av {ANSVARSNAMN[p.ansvar] || p.ansvar || 'den ansvarige'}.
          Du kan läsa den, men inte bocka av den.
        </p>
      ) : hoppar ? (
        <div className="beslutsform">
          <Text etikett="Varför hoppas den över?" varde={anteckning} satt={sattAnteckning}
            placeholder="t.ex. klubben har inga snökanoner" krav />
          <div className="knapprad">
            <button className="primar" disabled={!anteckning.trim()}
              onClick={() => kvittera(p, 'hoppad', anteckning)}>Hoppa över</button>
            <button className="liten" onClick={() => sattHoppar(false)}>Avbryt</button>
          </div>
          <p className="liten svag">
            Skälet står kvar nästa år, så att det syns att det var ett beslut och inte en glömska.
          </p>
        </div>
      ) : (
        <div className="knapprad">
          {/* En härledd punkt står som klar men bär ingens namn. Den som
              vill att det ska synas vem som svarade för den kvitterar den
              ändå – därför en egen knapp i stället för ingen alls. */}
          {p.harledd && (
            <button className="primar" onClick={() => kvittera(p, 'klar', anteckning)}>
              Kvittera med mitt namn
            </button>
          )}
          {!p.harledd && p.status !== 'klar' && (
            <button className="primar" onClick={() => kvittera(p, 'klar', anteckning)}>
              Klar för {ar}/{String(ar + 1).slice(2)}
            </button>
          )}
          {p.status === 'vantar' && !p.harledd && (
            <button className="liten" onClick={() => kvittera(p, 'pagar', anteckning)}>Påbörjad</button>
          )}
          {p.status !== 'hoppad' && (
            <button className="liten" onClick={() => sattHoppar(true)}>Hoppa över</button>
          )}
          {/* Att säga emot systemet är inte att ångra sig: det är att
              påstå att registren inte berättar hela historien. */}
          {p.harledd ? (
            <button className="liten" onClick={() => kvittera(p, 'pagar', anteckning)}>
              Inte klar ändå
            </button>
          ) : p.avslutad && (
            <button className="liten" onClick={() => kvittera(p, 'vantar', anteckning)}>Ångra</button>
          )}
        </div>
      )}
    </Lada>
  );
}
