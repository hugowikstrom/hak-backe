// Tyck till. Mikrofonen för idéer, var man än står i appen.
//
// VARFÖR I SKALET OCH INTE BARA I IDÉLÅDAN. En idé kommer när man håller
// på med något: man står i bemanningsrutnätet och tänker "det här borde
// gå att göra med två klick". Kräver man att personen först hittar
// idélådan, byter sida och börjar om, så har tanken hunnit bli borta —
// och det som faktiskt går förlorat är den sortens idé som bara den som
// använder systemet kan komma på.
//
// VARFÖR SIDAN FÖLJER MED. "Det funkar inte" är obrukbart. "Det funkar
// inte på Bemanning" går att göra något åt. Sidan skickas med, så att
// den som ska bygga slipper gissa.
//
// VARFÖR AVSKRIFTEN VISAS INNAN DEN SKICKAS. Tal-till-text hör fel
// ibland, och idélådan behåller transkriptet som inlämnarens ordagranna
// ord. Hörde den fel stod felet kvar som något man själv sagt. Nu läser
// man texten först, rättar i sin egen, och skickar sedan — ljudet följer
// med ändå, för det är det som gäller om avskriften blev dålig.
import { useEffect, useState } from 'react';
import { useInspelning } from '../../delad/inspelning.js';
import { api } from '../api.js';
import { Lada, useNotis } from './bitar.jsx';

/** Ctrl+komma öppnar rutan. Inte när markören står i ett skrivfält. */
export function useTyckgenvag(oppna) {
  useEffect(() => {
    const vid = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key !== ',') return;
      const i = document.activeElement;
      const skriver = i && (i.tagName === 'INPUT' || i.tagName === 'TEXTAREA' || i.isContentEditable);
      if (skriver) return;
      e.preventDefault();
      oppna();
    };
    window.addEventListener('keydown', vid);
    return () => window.removeEventListener('keydown', vid);
  }, [oppna]);
}

export function Tyckruta({ sida, stang }) {
  const notis = useNotis();
  const { spelar, ljud, sekunder, fel: mikrofel, starta, stoppa, nollstall, finns } = useInspelning();
  const [text, sattText] = useState('');
  const [avskrift, sattAvskrift] = useState(null);
  const [skriver, sattSkriver] = useState(false);
  const [skickar, sattSkickar] = useState(false);

  useEffect(() => {
    if (mikrofel) notis(mikrofel, 'fel');
  }, [mikrofel, notis]);

  // Mikrofonen startar av sig själv: ett tryck ska räcka för att börja prata.
  useEffect(() => {
    if (finns) starta();
    // Startas en gång, när rutan öppnas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Stoppar och skriver av på en gång.
   *
   * Två steg för användaren hade varit ett steg för mycket: den som
   * slutat prata vill se texten, inte trycka på "skriv av".
   */
  const stoppaOchSkriva = async () => {
    const inspelat = await stoppa();
    if (!inspelat) return;
    sattSkriver(true);
    try {
      const r = await api.skapa('/api/ideer/avskrift', { ljud: inspelat, sekunder });
      sattAvskrift(r);
      // Texten fyller skrivfältet, för den ska gå att rätta. Transkriptet
      // ligger kvar orört på servern — se minnsAvskrift() i server/tal.mjs.
      if (r.text) sattText((t) => (t ? `${t}\n${r.text}` : r.text));
      else notis(r.fel ? `Kunde inte skriva av: ${r.fel}` : 'Inget hördes.', 'varning');
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSkriver(false);
    }
  };

  const skicka = async () => {
    sattSkickar(true);
    try {
      const i = await api.skapa('/api/ideer', {
        text: text || null,
        sida,
        ljudfil: avskrift?.ljudfil || null,
        sekunder: avskrift ? sekunder : null,
      });
      nollstall();
      notis(`Tack. Idén ligger i lådan som #${i.id}.`);
      stang();
    } catch (e) {
      notis(e.message, 'fel');
      sattSkickar(false);
    }
  };

  return (
    <Lada
      titel="Tyck till"
      stang={stang}
      fot={
        <>
          <span className="vaxa" />
          <button onClick={stang}>Avbryt</button>
          <button
            className="primar"
            disabled={skickar || skriver || spelar || !text.trim()}
            onClick={skicka}
          >
            {skickar ? 'Skickar …' : 'Skicka till idélådan'}
          </button>
        </>
      }
    >
      <p className="liten svag" style={{ margin: 0 }}>
        {sida ? <>Gäller <strong>{sida}</strong>. Det följer med, så slipper den som bygger gissa.</> : 'Säg vad du tycker.'}
      </p>

      <div className="rad">
        {spelar ? (
          <button className="fara" onClick={stoppaOchSkriva}>⏹ Stoppa ({sekunder} s)</button>
        ) : (
          <button onClick={starta} disabled={skriver}>
            {avskrift ? '🎤 Spela in mer' : '🎤 Spela in'}
          </button>
        )}
        {skriver && <span className="liten svag">Skriver av …</span>}
        {!finns && <span className="liten svag">Mikrofonen går inte att nå här – skriv i stället.</span>}
      </div>

      <label className="falt">
        <span>Det du vill säga</span>
        <textarea
          rows={5}
          value={text}
          onChange={(e) => sattText(e.target.value)}
          placeholder="Skriv här, eller spela in och se vad som hördes."
        />
      </label>
      {avskrift?.text && (
        <p className="liten svagare" style={{ marginTop: -4 }}>
          Avskriften står ovan och går att rätta. Inspelningen följer med ändå.
        </p>
      )}
    </Lada>
  );
}
