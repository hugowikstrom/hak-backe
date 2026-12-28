// Tvingat lösenordsbyte: ligger över allt annat tills kontot har ett
// lösenord som är medlemmens eget.
//
// VARFÖR DEN FINNS. Ett konto får sitt första lösenord av någon annan –
// klubbens gemensamma, ett som sas högt i en telefon, eller ett som
// backansvarig satte när någon glömt sitt. Så länge det gäller är kontot
// lånat: det står i ett driftdokument och fler än en människa kan det.
// Byter man det inte direkt byter man det aldrig.
//
// Spärren sitter också i servern (se server/index.mjs) – den här sidan
// är hur det ser ut, inte vad som hindrar.
import { useState } from 'react';
import { api } from '../api.js';
import { Logotyp } from '../../delad/marke.jsx';

export function BytLosen({ medlem, forening }) {
  const [gammalt, sattGammalt] = useState('');
  const [nytt, sattNytt] = useState('');
  const [igen, sattIgen] = useState('');
  const [fel, sattFel] = useState(null);
  const [vantar, sattVantar] = useState(false);
  const [klart, sattKlart] = useState(false);

  const kort = nytt.length > 0 && nytt.length < 8;
  const skiljer = igen.length > 0 && nytt !== igen;
  const gar = gammalt && nytt.length >= 8 && nytt === igen && !vantar;

  const skicka = async (e) => {
    e.preventDefault();
    if (!gar) return;
    sattVantar(true);
    sattFel(null);
    try {
      await api.skapa('/api/jag/losenord', { gammalt, nytt });
      // Servern slänger alla sessioner för kontot, också den här. Att
      // logga in igen med det nya lösenordet är sista steget i bytet.
      sattKlart(true);
      setTimeout(() => window.location.reload(), 1400);
    } catch (e2) {
      sattFel(e2.message);
      sattVantar(false);
    }
  };

  return (
    <div className="inlogg">
      <form onSubmit={skicka}>
        <div className="logotyp">
          <Logotyp bredd={230} />
        </div>
        <div className="marke">Välj ditt eget lösenord</div>
        {forening?.namn && <p className="hjalp" style={{ marginTop: -4 }}>{forening.namn}</p>}

        {klart ? (
          <div className="meddelande ok">
            Lösenordet är bytt. Logga in med det nya.
          </div>
        ) : (
          <>
            <div className="valdtyp">
              <span className="rubrik">Inloggad som</span>
              <strong>{medlem?.namn}</strong>
              <span className="under">
                Kontot har ett lösenord du inte satt själv. Välj ett eget innan du går vidare.
              </span>
            </div>

            <label className="falt">
              <span>Nuvarande lösenord</span>
              <input
                type="password"
                value={gammalt}
                onChange={(e) => sattGammalt(e.target.value)}
                autoFocus
                autoComplete="current-password"
              />
            </label>
            <label className="falt">
              <span>Nytt lösenord</span>
              <input
                type="password"
                value={nytt}
                onChange={(e) => sattNytt(e.target.value)}
                autoComplete="new-password"
              />
            </label>
            <label className="falt">
              <span>Upprepa det nya</span>
              <input
                type="password"
                value={igen}
                onChange={(e) => sattIgen(e.target.value)}
                autoComplete="new-password"
              />
            </label>

            {/* Besked medan man skriver, inte först när man tryckt. */}
            {kort && <p className="hjalp">Minst åtta tecken.</p>}
            {skiljer && <p className="hjalp">De två rutorna är inte lika.</p>}
            {fel && <div className="meddelande fel">{fel}</div>}

            <button className="primar" disabled={!gar}>
              {vantar ? 'Byter …' : 'Byt lösenord'}
            </button>
            <p className="hjalp">
              Tills det är gjort kan du läsa i Backis, men inte ändra något.
            </p>
          </>
        )}
      </form>
    </div>
  );
}
