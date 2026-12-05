// Uppmätt i backen: vad givarna säger, bredvid prognosen och bredvid den
// mätning en människa gjort.
//
// Kortet är AVSIKTLIGT underordnat. Snöläggningssidans »Nuläge« vilar på
// en mätning som någon har gjort och skrivit in; det här kortet vilar på
// automatik. Går de isär sägs det rakt ut i stället för att den ena
// tystnar — två klartecken som ser likvärdiga ut är samma fel som två
// klockor som går olika, och då litar ingen på någon av dem.
//
// Samma princip som genom hela Backis: automatiken får föreslå, men den
// certifierar inte. Den som ska öppna vattnet läser båda och bestämmer.
import { api } from '../api.js';
import { Lank } from '../app.jsx';
import { Bricka, Kort, Nyckeltal, useHamta, Vanta } from './bitar.jsx';
import { KLARTECKEN, sedan, tal } from '../nytta.js';

const farg = (niva) =>
  niva === 'nej' || niva === 'okant' ? 'fara'
    : niva === 'marginellt' ? 'varning'
      : niva === 'ok' || niva === 'bra' ? 'info' : 'ok';

/**
 * Hur mycket två våttemperaturer får skilja sig innan det är värt att
 * säga något. En halv grad är inom vad en handhållen mätare och en fast
 * givare rimligen kan skilja; en hel grad flyttar vattenmängden.
 */
const VARD_ATT_NAMNA = 0.8;

export function Uppmatt({ senasteMatning = null }) {
  const { data, laddar, fel } = useHamta(() => api.hamta('/api/vader/allt'));

  if (laddar && !data) return <Kort titel="Uppmätt i backen"><Vanta /></Kort>;
  if (fel) return null; // prognosen och nuläget står kvar; det här kortet är ett tillägg

  const u = data.uppmatt;
  const lage = u?.lage;
  // Inga givare registrerade alls: då är kortet bara brus. Vägen in står
  // på enhetssidan, och dit pekar vi i stället för att visa tomma rutor.
  if (!u || !lage || lage.antal_givare === 0) {
    return (
      <Kort titel="Uppmätt i backen" undertext="Backens egna givare">
        <div className="meddelande">
          Ingen givare är registrerad i backen. Klartecknet ovan kommer från mätningar som
          skrivits in för hand och från prognosen. <Lank till="/enheter">Enheter och givare</Lank>
        </div>
      </Kort>
    );
  }

  const kt = lage.klartecken;
  const j = data.jamforelse;

  // Avvikelsen mot den senaste inskrivna mätningen. Den jämförelsen är
  // den intressanta: skiljer de sig mycket står antingen givaren fel
  // eller mätaren på ett annat ställe än den tror.
  const mot =
    senasteMatning?.wetbulb != null && lage.wetbulb != null
      ? Math.round((lage.wetbulb - senasteMatning.wetbulb) * 10) / 10
      : null;

  return (
    <Kort
      titel="Uppmätt i backen"
      undertext={lage.text}
      verktyg={<Lank till="/enheter" className="knapp liten">Givare</Lank>}
    >
      <div className="rad gap-16 hopp" style={{ marginBottom: 10 }}>
        <Nyckeltal
          etikett="Våttemperatur"
          varde={lage.wetbulb != null ? tal(lage.wetbulb) : '–'}
          enhet="°C"
          farg={farg(kt.niva)}
        >
          <span className="liten svag">{KLARTECKEN[kt.niva]}</span>
        </Nyckeltal>
        <Nyckeltal etikett="Lufttemperatur" varde={lage.temp != null ? tal(lage.temp) : '–'} enhet="°C">
          {lage.fukt != null && <span className="liten svag">{lage.fukt} % fukt</span>}
        </Nyckeltal>
        <Nyckeltal etikett="Givare som räknas" varde={lage.antal} enhet={`/ ${lage.antal_givare}`} />
        <div className="vaxa" />
        {j && (
          <Nyckeltal etikett="Mot prognosen" varde={j.avvikelse > 0 ? `+${tal(j.avvikelse)}` : tal(j.avvikelse)} enhet="°C">
            <span className="liten svag">prognos {tal(j.prognos)} °C</span>
          </Nyckeltal>
        )}
      </div>

      {/* Står det ingenting bakom siffran ska det sägas, inte döljas. */}
      {lage.antal === 0 && (
        <div className="meddelande varning">
          Ingen givare ger ett mätvärde som får styra just nu. Klartecknet ovan är det som gäller.
        </div>
      )}

      {j && Math.abs(j.avvikelse) >= 0.3 && <div className="meddelande">{j.text}</div>}

      {mot != null && Math.abs(mot) >= VARD_ATT_NAMNA && (
        <div className="meddelande varning">
          Givarna visar {tal(Math.abs(mot))} °C {mot > 0 ? 'varmare' : 'kallare'} än den
          mätning som skrevs in {sedan(senasteMatning.tid)}. Den inskrivna mätningen är den
          som gäller — men skillnaden är värd att titta på: antingen står givaren fel, eller
          mättes det på en annan plats i backen.
        </div>
      )}

      {u.gradient && <div className="meddelande">{u.gradient.text}</div>}
      {u.mark && <div className={`meddelande${u.mark.fruset ? '' : ' varning'}`}>{u.mark.text}</div>}

      {!!lage.punkter.length && (
        <div className="givarrad">
          {lage.punkter.map((p) => (
            <div key={`${p.kalla}:${p.extern_id}`} className="givarbit">
              <span className="namn">{p.namn}</span>
              <span className="num">{tal(p.wetbulb)} °C</span>
              {p.hojd != null && <span className="liten svag">{tal(p.hojd, 0)} m ö.h.</span>}
              <Bricka farg={farg(p.klartecken.niva)}>{KLARTECKEN[p.klartecken.niva]}</Bricka>
            </div>
          ))}
        </div>
      )}

      {!!lage.forkastade.length && (
        <div className="liten svag" style={{ marginTop: 8 }}>
          Räknas inte med:{' '}
          {lage.forkastade.map((f, i) => (
            <span key={i}>{i > 0 && ' · '}<strong>{f.namn}</strong> ({f.skal})</span>
          ))}
        </div>
      )}
    </Kort>
  );
}
