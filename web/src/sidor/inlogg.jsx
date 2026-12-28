// Inloggningssidan: välj vad du ska göra, eller vem du är.
//
// TRE VÄGAR IN, I TUR OCH ORDNING EFTER HUR OFTA DE ANVÄNDS.
//
// 1. TYPEN. De flesta loggar in *i en roll*, inte som sig själva: den som
//    står i kiosken en lördag loggar in på kiosken, och nästa lördag är
//    det någon annan. För dem är frågan inte "vem är du" utan "vad ska du
//    göra". Rutorna bär inget personnamn och ligger därför öppet – se
//    inloggningstyper() i server/auth.mjs.
//
// 2. NAMNET. På en *känd* enhet – en där någon en gång skrivit klubbkoden
//    – visas också klubbens konton, och ett tryck på sitt eget namn är
//    inloggningen. En kontolista är en matrikel, så en främmande
//    webbläsare ser den aldrig. Servern gör samma bedömning: se
//    server/enhet.mjs.
//
// 3. ANVÄNDARNAMNET. Kvar för den som har ett eget konto och kommer från
//    en dator som klubben inte känner. Ligger hopfällt, för det är den
//    väg som behövs minst ofta och den som är jobbigast med vantar på.
import { useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { Logotyp } from '../../delad/marke.jsx';
import { PRODUKT } from '../../delad/produkt.js';

export function Inlogg({ klar, forening, provinlogg, enhet, konton, typer, ga }) {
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
  const [egetOppet, sattEget] = useState(false);
  const [sok, sattSok] = useState('');
  // Typen man valt och nu ska skriva lösenordet för. Null = inget valt än.
  const [valdTyp, sattTyp] = useState(null);

  const lista = kandaKonton ?? (enhet?.kand ? konton || [] : []);
  const kand = lista.length > 0;
  const typlista = typer || [];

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

  /**
   * Ett tryck på en typ.
   *
   * På en känd enhet är trycket hela inloggningen – enheten är
   * legitimationen, precis som i namnlistan. På en främmande enhet blir
   * det i stället ett ifyllt användarnamn och en lösenordsruta med
   * markören i: ett tryck och ett ord, inget stavande.
   */
  const valjTyp = (t) => {
    sattFel(null);
    if (kand) return loggaIn(t.anvandarnamn, null);
    sattTyp(t);
    sattAnv(t.anvandarnamn);
    sattLos('');
    sattEget(false);
    // Rutan finns först efter omritningen, därav nästa tick.
    setTimeout(() => losenruta.current?.focus(), 0);
    return undefined;
  };

  const angra = () => {
    sattTyp(null);
    sattAnv('');
    sattLos('');
    sattFel(null);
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
      sattTyp(null);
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
    sattTyp(null);
    sattAnv(konto.anvandarnamn);
    sattLos(konto.kod);
    sattFel(null);
    sattEget(true);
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

  // Vad formuläret skickar när man trycker Enter, och vad knappen heter.
  const laget = kodOppen ? 'kod' : valdTyp ? 'typ' : egetOppet || (!kand && typlista.length === 0) ? 'eget' : 'val';

  return (
    <div className="inlogg">
      <form onSubmit={laget === 'kod' ? skrivKod : skicka}>
        {/* Här finns plats för hela logotypen, inte bara märket. */}
        <div className="logotyp">
          <Logotyp bredd={230} />
        </div>
        <div className="marke">{PRODUKT}</div>
        {forening?.namn && <p className="hjalp" style={{ marginTop: -4 }}>{forening.namn}</p>}
        <p className="hjalp">Snöläggning, checklistor, ärenden och bemanning.</p>

        {laget === 'typ' && (
          <div className="valdtyp">
            <span className="rubrik">Loggar in som</span>
            <strong>{valdTyp.namn}</strong>
            {valdTyp.beskrivning && <span className="under">{valdTyp.beskrivning}</span>}
          </div>
        )}

        {laget === 'val' && typlista.length > 0 && (
          <div className="typval">
            <span className="rubrik">Vad ska du göra?</span>
            <div className="rutor">
              {typlista.map((t) => (
                <button
                  key={t.anvandarnamn}
                  type="button"
                  disabled={vantar}
                  onClick={() => valjTyp(t)}
                >
                  <strong>{t.namn}</strong>
                  {t.beskrivning && <span>{t.beskrivning}</span>}
                </button>
              ))}
            </div>
            <p className="hjalp">
              {kand
                ? 'Den här enheten är känd av klubben. Ett tryck, så är du inne.'
                : 'Välj en ruta och skriv lösenordet.'}
            </p>
          </div>
        )}

        {laget === 'val' && kand && (
          <div className="kontoval">
            <span className="rubrik">… eller logga in som dig själv</span>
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
          </div>
        )}

        {/* Provrutan hör till valet, inte till lösenordet: har man redan
            tryckt på en ruta ska nästa sak man ser vara den man skriver i. */}
        {provinlogg?.konton?.length > 0 && (laget === 'val' || laget === 'eget') && (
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

        {laget === 'eget' && (
          <label className="falt">
            <span>Användarnamn</span>
            <input
              value={anvandarnamn}
              onChange={(e) => sattAnv(e.target.value)}
              autoFocus={typlista.length === 0}
              autoCapitalize="none"
              autoComplete="username"
            />
          </label>
        )}

        {(laget === 'eget' || laget === 'typ') && (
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
        )}

        {laget === 'kod' && (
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

        {laget === 'kod' && (
          <>
            <button className="primar" disabled={vantar || !kod}>
              {vantar ? 'Kontrollerar …' : 'Gör enheten känd'}
            </button>
            <button type="button" className="tom" onClick={() => { sattKodOppen(false); sattFel(null); }}>
              Avbryt
            </button>
          </>
        )}

        {(laget === 'eget' || laget === 'typ') && (
          <>
            <button className="primar" disabled={vantar || !anvandarnamn}>
              {vantar ? 'Loggar in …' : 'Logga in'}
            </button>
            {laget === 'typ' && (
              <button type="button" className="tom" onClick={angra}>
                Välj något annat
              </button>
            )}
          </>
        )}

        <div className="inloggval">
          {laget === 'val' && !kand && enhet?.mojlig && (
            <button type="button" className="tom liten" onClick={() => { sattKodOppen(true); sattFel(null); }}>
              Visa klubbens konton
            </button>
          )}
          {laget === 'val' && (
            <button type="button" className="tom liten" onClick={() => { sattEget(true); sattFel(null); }}>
              Eget användarnamn
            </button>
          )}
          {laget === 'eget' && typlista.length > 0 && (
            <button type="button" className="tom liten" onClick={() => { sattEget(false); angra(); }}>
              Tillbaka till rutorna
            </button>
          )}
          {kand && laget === 'val' && (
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
