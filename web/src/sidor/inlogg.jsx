// Inloggningssidan: välj ditt namn, eller skriv användarnamn och lösenord.
//
// VARFÖR TVÅ VÄGAR. Den som ska logga in står ofta i stugan med vantar på
// och en skärm som är kall. Att stava ett användarnamn i den situationen
// är ett hinder som inte fyller någon funktion – man vet vem man är.
// Därför: en lista med klubbens konton, och ett tryck på sitt eget namn.
//
// Men en kontolista är en matrikel. Den visas bara på en *känd* enhet,
// alltså en där någon en gång har skrivit klubbkoden. En främmande
// webbläsare ser ingen lista alls och loggar in med lösenord, som förut.
// Servern gör samma bedömning på båda ställena – se server/enhet.mjs.
import { useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { Logotyp } from '../../delad/marke.jsx';
import { PRODUKT } from '../../delad/produkt.js';

export function Inlogg({ klar, forening, provinlogg, enhet, konton, ga }) {
  const [anvandarnamn, sattAnv] = useState('');
  const [losenord, sattLos] = useState('');
  const [fel, sattFel] = useState(null);
  const [vantar, sattVantar] = useState(false);
  const losenruta = useRef(null);

  // Kontolistan kommer med bootstrapen, men byts ut här när klubbkoden
  // just har skrivits: då har servern svarat med listan och det vore
  // onödigt att hämta hela plattformen igen för att visa den.
  const [kandaKonton, sattKonton] = useState(null);
  const [kod, sattKod] = useState('');
  const [kodOppen, sattKodOppen] = useState(false);
  const [losenOppet, sattLosenOppet] = useState(false);
  const [sok, sattSok] = useState('');

  const lista = kandaKonton ?? (enhet?.kand ? konton || [] : []);
  const kand = lista.length > 0;

  const loggaIn = async (anv, los) => {
    sattVantar(true);
    sattFel(null);
    try {
      const d = await api.skapa('/api/logga-in', { anvandarnamn: anv, losenord: los });
      klar(d.medlem);
    } catch (e) {
      sattFel(e.message);
    } finally {
      sattVantar(false);
    }
  };

  const skicka = (e) => {
    e.preventDefault();
    loggaIn(anvandarnamn, losenord);
  };

  /** Klubbkoden gör enheten känd. Sedan är det listan som gäller. */
  const skrivKod = async (e) => {
    e.preventDefault();
    sattVantar(true);
    sattFel(null);
    try {
      const d = await api.skapa('/api/enhet', { kod });
      sattKonton(d.konton || []);
      sattKod('');
      sattKodOppen(false);
    } catch (e2) {
      sattFel(e2.message);
    } finally {
      sattVantar(false);
    }
  };

  const glom = async () => {
    try {
      await api.tabort('/api/enhet');
    } catch { /* enheten var redan främmande */ }
    sattKonton([]);
    sattSok('');
  };

  /**
   * Provknapparna fyller i fälten i stället för att logga in direkt. Den
   * som provar ska se *vad* hen loggar in med – nästa gång kommer hen från
   * sin egen telefon utan knapparna.
   */
  const valjProv = (konto) => {
    sattAnv(konto.anvandarnamn);
    sattLos(konto.kod);
    sattFel(null);
    sattLosenOppet(true);
    losenruta.current?.focus();
  };

  // Grupperna står i den ordning servern sorterat listan: funktionskonton
  // först, sedan efter rang och namn. Rubriken byts när rollen gör det, så
  // ordningen i listan och rubrikerna kan aldrig säga emot varandra.
  const grupper = useMemo(() => {
    const filtrerad = sok.trim()
      ? lista.filter((k) =>
        `${k.namn} ${k.anvandarnamn} ${k.rollnamn}`.toLowerCase().includes(sok.trim().toLowerCase()))
      : lista;
    const ut = [];
    for (const k of filtrerad) {
      const rubrik = k.funktion ? 'Funktionskonton' : k.rollnamn;
      if (ut.at(-1)?.rubrik !== rubrik) ut.push({ rubrik, konton: [] });
      ut.at(-1).konton.push(k);
    }
    return ut;
  }, [lista, sok]);

  return (
    <div className="inlogg">
      <form onSubmit={kodOppen ? skrivKod : skicka}>
        {/* Här finns plats för hela logotypen, inte bara märket. */}
        <div className="logotyp">
          <Logotyp bredd={230} />
        </div>
        <div className="marke">{PRODUKT}</div>
        {forening?.namn && <p className="hjalp" style={{ marginTop: -4 }}>{forening.namn}</p>}
        <p className="hjalp">Snöläggning, checklistor, ärenden och bemanning.</p>

        {kand && (
          <div className="kontoval">
            <span className="rubrik">Vem är du?</span>
            {lista.length > 12 && (
              <input
                className="sok"
                value={sok}
                onChange={(e) => sattSok(e.target.value)}
                placeholder="Sök namn"
                autoCapitalize="none"
                aria-label="Sök bland kontona"
              />
            )}
            <div className="val">
              {grupper.map((g) => (
                <div key={g.rubrik} className="grupp">
                  <span className="gruppnamn">{g.rubrik}</span>
                  {g.konton.map((k) => (
                    <button
                      key={k.anvandarnamn}
                      type="button"
                      disabled={vantar}
                      onClick={() => loggaIn(k.anvandarnamn, null)}
                    >
                      <strong>{k.namn}</strong>
                      <span>{k.rollnamn} · {k.anvandarnamn}</span>
                    </button>
                  ))}
                </div>
              ))}
              {grupper.length === 0 && <p className="hjalp">Ingen med det namnet.</p>}
            </div>
            <p className="hjalp">
              Den här enheten är känd av klubben. Tryck på ditt namn, så är du inne.
            </p>
          </div>
        )}

        {provinlogg?.konton?.length > 0 && (
          <div className="provinlogg">
            <span className="rubrik">Prova systemet</span>
            <div className="val">
              {provinlogg.konton.map((k) => (
                <button
                  key={k.anvandarnamn}
                  type="button"
                  className={anvandarnamn === k.anvandarnamn ? 'vald' : ''}
                  onClick={() => valjProv(k)}
                >
                  <strong>{k.text}</strong>
                  <span>{k.beskrivning}</span>
                  <span className="kod"><code>{k.anvandarnamn}</code> · <code>{k.kod}</code></span>
                </button>
              ))}
            </div>
            <p className="hjalp">Tryck på en rad och sedan Logga in.</p>
          </div>
        )}

        {(!kand || losenOppet) && (
          <>
            <label className="falt">
              <span>Användarnamn</span>
              <input
                value={anvandarnamn}
                onChange={(e) => sattAnv(e.target.value)}
                autoFocus={!kand}
                autoCapitalize="none"
                autoComplete="username"
              />
            </label>
            <label className="falt">
              <span>Lösenord</span>
              <input
                ref={losenruta}
                type="password"
                value={losenord}
                onChange={(e) => sattLos(e.target.value)}
                autoComplete="current-password"
              />
            </label>
          </>
        )}

        {kodOppen && (
          <label className="falt">
            <span>Klubbkod</span>
            <input
              value={kod}
              onChange={(e) => sattKod(e.target.value)}
              autoFocus
              autoCapitalize="none"
              autoComplete="one-time-code"
            />
          </label>
        )}

        {fel && <div className="meddelande fel">{fel}</div>}

        {kodOppen ? (
          <>
            <button className="primar" disabled={vantar || !kod}>
              {vantar ? 'Kontrollerar …' : 'Gör enheten känd'}
            </button>
            <button type="button" className="tom" onClick={() => { sattKodOppen(false); sattFel(null); }}>
              Avbryt
            </button>
          </>
        ) : (!kand || losenOppet) ? (
          <button className="primar" disabled={vantar || !anvandarnamn}>
            {vantar ? 'Loggar in …' : 'Logga in'}
          </button>
        ) : null}

        <div className="inloggval">
          {!kand && enhet?.mojlig && (
            <button type="button" className="tom liten" onClick={() => { sattKodOppen(true); sattFel(null); }}>
              Visa klubbens konton
            </button>
          )}
          {kand && !losenOppet && (
            <button type="button" className="tom liten" onClick={() => sattLosenOppet(true)}>
              Logga in med lösenord
            </button>
          )}
          {kand && (
            <button type="button" className="tom liten" onClick={glom}>
              Glöm den här enheten
            </button>
          )}
          {/* Filmerna är öppna med flit: den som undrar vad det här är ska
              kunna titta först och logga in sedan. */}
          <button type="button" className="tom liten" onClick={() => (ga ? ga('/filmer') : (window.location.href = '/filmer'))}>
            Se filmerna
          </button>
        </div>

        <p className="hjalp">Glömt lösenord? Hör av dig till backansvarig.</p>
      </form>
    </div>
  );
}
