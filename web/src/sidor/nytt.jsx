// Nytt i Backis: vad som byggts, dag för dag.
//
// Loggen genereras ur git-historiken av scripts/nytt.mjs. Commit-
// meddelandena i det här repot är redan skrivna som berättelser – vad som
// var fel, varför det spelade roll, och vad som gjordes. Det var en
// ändringslogg som bara aldrig visats för någon som inte läser git.
//
// Genererad och inte handskriven, för en lista vid sidan av historiken
// slutar stämma första veckan någon har bråttom.
import { useMemo, useState } from 'react';
import poster from '../../delad/nytt.json';
import { Bricka, Kort, Tomt } from '../delar/bitar.jsx';

const SLAG = {
  nyhet: { namn: 'Nytt', farg: 'klubb' },
  rattning: { namn: 'Rättat', farg: 'info' },
  sakerhet: { namn: 'Säkerhet', farg: 'fara' },
};

const MANADER = ['januari', 'februari', 'mars', 'april', 'maj', 'juni',
  'juli', 'augusti', 'september', 'oktober', 'november', 'december'];

/** "23 december 2026" – ett datum man läser, inte avkodar. */
function langtDatum(iso) {
  const [ar, m, d] = iso.split('-');
  return `${Number(d)} ${MANADER[Number(m) - 1]} ${ar}`;
}

/**
 * Är stycket en mellanrubrik?
 *
 * Commit-kroppar använder versala rader som avsnittsrubriker
 * ("VERIFIERAT", "NFC"). De ska se ut som rubriker och inte som en
 * mening någon skrikit.
 */
const arRubrik = (s) => s.length < 60 && s === s.toUpperCase() && /[A-ZÅÄÖ]/.test(s);

export function Nytt() {
  const [sok, sattSok] = useState('');
  const [slag, sattSlag] = useState('alla');
  const [omrade, sattOmrade] = useState('alla');
  const [oppna, sattOppna] = useState(() => new Set());

  const omraden = useMemo(
    () => [...new Set(poster.map((p) => p.omrade))].sort((a, b) => a.localeCompare(b, 'sv')),
    []
  );

  const traffar = useMemo(() => {
    const ord = sok.trim().toLowerCase();
    return poster.filter((p) => {
      if (slag !== 'alla' && p.typ !== slag) return false;
      if (omrade !== 'alla' && p.omrade !== omrade) return false;
      if (!ord) return true;
      // Söker i hela texten, inte bara rubriken: det man minns av en
      // ändring är sällan dess rubrik.
      return `${p.rubrik} ${p.omrade} ${p.stycken.join(' ')}`.toLowerCase().includes(ord);
    });
  }, [sok, slag, omrade]);

  // Dagar, inte poster: flera ändringar samma dag hör ihop i läsningen.
  const dagar = useMemo(() => {
    const karta = new Map();
    for (const p of traffar) {
      if (!karta.has(p.datum)) karta.set(p.datum, []);
      karta.get(p.datum).push(p);
    }
    return [...karta];
  }, [traffar]);

  const vaxla = (id) =>
    sattOppna((f) => {
      const n = new Set(f);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });

  const rakna = (t) => poster.filter((p) => p.typ === t).length;

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Nytt i Backis</h1>
          <div className="undertext">
            Dag för dag: vad som byggts, vad som rättats och varför.
            {' '}{poster.length} ändringar sedan {langtDatum(poster.at(-1).datum)}.
          </div>
        </div>
      </div>

      <Kort>
        <div className="rad gap-16 hopp" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            className="sokfalt"
            type="search"
            value={sok}
            onChange={(e) => sattSok(e.target.value)}
            placeholder="Sök i loggen"
            aria-label="Sök i loggen"
            style={{ flex: '1 1 16rem' }}
          />
          <div className="brickrad">
            {[['alla', `Alla ${poster.length}`], ['nyhet', `Nytt ${rakna('nyhet')}`],
              ['rattning', `Rättat ${rakna('rattning')}`], ['sakerhet', `Säkerhet ${rakna('sakerhet')}`]]
              .map(([v, text]) => (
                <button key={v} className={v === slag ? 'primar' : ''} onClick={() => sattSlag(v)}>
                  {text}
                </button>
              ))}
          </div>
          <select value={omrade} onChange={(e) => sattOmrade(e.target.value)} aria-label="Område">
            <option value="alla">Hela systemet</option>
            {omraden.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
      </Kort>

      {!dagar.length && <Tomt>Inget i loggen matchar det du sökte.</Tomt>}

      {dagar.map(([datum, dagensPoster]) => (
        <section key={datum} className="nyttdag">
          <h2>{langtDatum(datum)}</h2>
          {dagensPoster.map((p) => {
            const utfalld = oppna.has(p.id);
            return (
              <article key={p.id} className={`nyttpost${utfalld ? ' oppen' : ''}`}>
                <button className="nytttopp" onClick={() => vaxla(p.id)} aria-expanded={utfalld}>
                  <Bricka farg={SLAG[p.typ].farg}>{SLAG[p.typ].namn}</Bricka>
                  <span className="nyttrubrik">{p.rubrik}</span>
                  <span className="liten svag">{p.omrade}</span>
                  <span className="nyttpil" aria-hidden="true">{utfalld ? '▾' : '▸'}</span>
                </button>
                {utfalld && (
                  <div className="nyttkropp">
                    {p.stycken.length
                      ? p.stycken.map((s, i) =>
                          arRubrik(s)
                            ? <h4 key={i}>{s}</h4>
                            : <p key={i}>{s}</p>)
                      : <p className="svag">Ingen beskrivning skrevs till den här ändringen.</p>}
                    <p className="liten svag">
                      {p.id} · {p.filer} {p.filer === 1 ? 'fil' : 'filer'} ändrade
                    </p>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      ))}
    </>
  );
}
