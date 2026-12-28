import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Marke, useInstallera } from '../delar.jsx';

/**
 * Kan webbläsaren maskera ett vanligt textfält?
 *
 * En pinkod i ett `type=password` väcker Chromes lösenordshanterare:
 * den erbjuder sig att spara koden och varnar sedan för att "1234" finns
 * i en dataläcka. Det är sant men obrukbart — rutan står i vägen varje
 * gång någon loggar in. Ett maskerat textfält ser likadant ut men
 * räknas inte som ett lösenord, och då är hela samtalet borta.
 *
 * Stöds maskeringen inte (Firefox) används `type=password` som förr. Det
 * ger varningen tillbaka, men en synlig pinkod vore sämre.
 */
const kanMaskera = () =>
  typeof CSS !== 'undefined' && CSS.supports?.('-webkit-text-security', 'disc');

/**
 * Inloggningen. I kontrollvyn bär den samma gröna fält som resten av
 * vyn – den som öppnar appen ska känna igen den redan innan hen loggat
 * in, inte först efteråt.
 */
export function Inlogg({ klar, kontrollvy }) {
  const [anvandarnamn, sattAnv] = useState('');
  const [losenord, sattLos] = useState('');
  // Kontrollvyn loggar in med telefonnummer och pinkod. Numret är
  // förifyllt, som i systemet klubben kommer ifrån – pinkoden är det
  // man kan utantill och därför det enda man skriver.
  const [fel, sattFel] = useState(null);
  const [vantar, sattVantar] = useState(false);
  const [prov, sattProv] = useState(null);
  const [maskerad] = useState(kanMaskera);
  const losenruta = useRef(null);
  // Klubbens konton, men bara om den här enheten är känd. Se
  // server/enhet.mjs: en kontolista är en matrikel och visas inte för
  // en främmande webbläsare.
  const [konton, sattKonton] = useState([]);
  const [kod, sattKod] = useState('');
  const [kodOppen, sattKodOppen] = useState(false);
  const [losenOppet, sattLosenOppet] = useState(false);
  const [kodMojlig, sattKodMojlig] = useState(false);
  // Inloggningstyperna: "Kiosken", "Tränaren", "Administratör". De bär
  // inget personnamn och kommer därför till alla, också en främmande
  // telefon. Se inloggningstyper() i server/auth.mjs.
  const [typer, sattTyper] = useState([]);
  const [valdTyp, sattValdTyp] = useState(null);

  // Provinloggningarna kommer ur plattformen. Finns de inte – för att
  // klubben stängt av dem – ritas ingenting extra.
  useEffect(() => {
    api
      .hamta('/api/plattform')
      .then((d) => {
        sattProv(d.provinlogg);
        if (d.enhet?.kand) sattKonton(d.konton || []);
        sattTyper(d.typer || []);
        sattKodMojlig(!!d.enhet?.mojlig);
        if (kontrollvy && d.provinlogg?.kontrollnummer) sattAnv(d.provinlogg.kontrollnummer);
      })
      .catch(() => {});
  }, [kontrollvy]);

  const skicka = async (e) => {
    e.preventDefault();
    sattVantar(true);
    sattFel(null);
    try {
      const d = await api.skapa('/api/logga-in', { anvandarnamn, losenord });
      klar(d.medlem);
    } catch (e) {
      sattFel(e.message);
    } finally {
      sattVantar(false);
    }
  };

  /** Valet i listan *är* inloggningen. Servern kräver en känd enhet. */
  const valjKonto = async (k) => {
    sattVantar(true);
    sattFel(null);
    try {
      const d = await api.skapa('/api/logga-in', { anvandarnamn: k.anvandarnamn, losenord: null });
      klar(d.medlem);
    } catch (e) {
      sattFel(e.message);
    } finally {
      sattVantar(false);
    }
  };

  /** Klubbkoden gör enheten känd, en gång. Sedan räcker namnet. */
  const skrivKod = async () => {
    sattVantar(true);
    sattFel(null);
    try {
      const d = await api.skapa('/api/enhet', { kod });
      sattKonton(d.konton || []);
      sattKod('');
      sattKodOppen(false);
    } catch (e) {
      sattFel(e.message);
    } finally {
      sattVantar(false);
    }
  };

  const kand = !kontrollvy && konton.length > 0;

  /**
   * Ett tryck på en typ. På en känd telefon är trycket hela inloggningen;
   * på en främmande blir det ett ifyllt användarnamn och markören i
   * lösenordsrutan – ett tryck och ett ord, inget stavande med vantar på.
   */
  const valjTyp = (t) => {
    sattFel(null);
    if (kand) return valjKonto(t);
    sattValdTyp(t);
    sattAnv(t.anvandarnamn);
    sattLos('');
    setTimeout(() => losenruta.current?.focus(), 0);
    return undefined;
  };

  // Rutorna står kvar tills något annat är valt. Kontrollvyn har inga –
  // där är numret förifyllt och pinkoden det enda man skriver.
  const visaTyper = !kontrollvy && !kodOppen && !valdTyp && !losenOppet && typer.length > 0;
  // Användarnamn och lösenord göms när det finns en enklare väg in.
  const doljFalt = !kontrollvy && !losenOppet && !valdTyp && (kand || typer.length > 0);

  /** Fyller i fälten i stället för att logga in direkt – du ska se vad du loggar in med. */
  const valjProv = (konto) => {
    sattValdTyp(null);
    sattLosenOppet(true);
    sattAnv(konto.anvandarnamn);
    sattLos(konto.kod);
    sattFel(null);
    losenruta.current?.focus();
  };

  return (
    <div className={`inlogg${kontrollvy ? ' kv-inlogg' : ''}`}>
      <div className="huvud">
        <Marke storlek={84} />
        <h1>{kontrollvy ? 'Härnösands Alpina' : 'Backis Rond'}</h1>
        <p className="liten" style={{ opacity: 0.8 }}>
          {kontrollvy ? 'Kontroller, avvikelser och ronder' : 'Checklistor för Härnösands Alpina'}
        </p>
      </div>
      <form onSubmit={skicka} autoComplete={kontrollvy && maskerad ? 'off' : undefined}>
        {valdTyp && (
          <div className="valdtyp">
            <span className="rubrik">Loggar in som</span>
            <strong>{valdTyp.namn}</strong>
            {valdTyp.beskrivning && <small>{valdTyp.beskrivning}</small>}
          </div>
        )}

        {visaTyper && (
          <div className="typval">
            <span className="rubrik">Vad ska du göra?</span>
            <div className="rutor">
              {typer.map((t) => (
                <button key={t.anvandarnamn} type="button" disabled={vantar} onClick={() => valjTyp(t)}>
                  {t.namn}
                  {t.beskrivning && <small>{t.beskrivning}</small>}
                </button>
              ))}
            </div>
          </div>
        )}

        {kand && !valdTyp && !losenOppet && (
          <div className="kontoval">
            <span className="rubrik">{typer.length > 0 ? '… eller logga in som dig själv' : 'Vem är du?'}</span>
            <div className="val">
              {konton.map((k) => (
                <button
                  key={k.anvandarnamn}
                  type="button"
                  disabled={vantar}
                  onClick={() => valjKonto(k)}
                >
                  {k.namn}
                  <small>{k.rollnamn}</small>
                </button>
              ))}
            </div>
          </div>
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

        {/* Provrutan hör till Backis egen inloggning. Kontrollvyn har
            ingen – där är numret förifyllt och pinkoden fyra siffror. */}
        {!kontrollvy && !valdTyp && prov?.konton?.length > 0 && (
          <div className="provinlogg">
            <span className="rubrik">Prova</span>
            {prov.konton.map((k) => (
              <button
                key={k.anvandarnamn}
                type="button"
                className={anvandarnamn === k.anvandarnamn ? 'vald' : ''}
                onClick={() => valjProv(k)}
              >
                {k.text}
                <small>{k.anvandarnamn} · {k.kod}</small>
              </button>
            ))}
          </div>
        )}
        <div style={doljFalt ? { display: 'none' } : undefined}>
        <label className="falt" style={valdTyp ? { display: 'none' } : undefined}>
          <span>{kontrollvy ? 'Telefonnummer' : 'Användarnamn'}</span>
          <input
            value={anvandarnamn}
            onChange={(e) => sattAnv(e.target.value)}
            autoCapitalize="none"
            autoComplete={kontrollvy ? 'tel' : 'username'}
            {...(kontrollvy ? { type: 'tel', inputMode: 'tel' } : {})}
          />
        </label>
        <label className="falt">
          <span>{kontrollvy ? 'PIN' : 'Lösenord'}</span>
          <input
            ref={losenruta}
            value={losenord}
            onChange={(e) => sattLos(e.target.value)}
            {...(kontrollvy && maskerad
              ? {
                  type: 'text',
                  inputMode: 'numeric',
                  maxLength: 8,
                  className: 'pin maskerad',
                  autoComplete: 'off',
                  name: 'kod',
                }
              : {
                  type: 'password',
                  autoComplete: 'current-password',
                  ...(kontrollvy ? { inputMode: 'numeric', maxLength: 8, className: 'pin' } : {}),
                })}
          />
        </label>
        </div>
        {fel && <div className="meddelande fel">{fel}</div>}
        {kodOppen ? (
          <button type="button" className="primar stor" disabled={vantar || !kod} onClick={skrivKod}>
            {vantar ? 'Kontrollerar …' : 'Gör enheten känd'}
          </button>
        ) : !doljFalt && (
          <button className="primar stor" disabled={vantar || !anvandarnamn || (kontrollvy && !losenord)}>
            {vantar ? 'Loggar in …' : 'Logga in'}
          </button>
        )}
        {!kontrollvy && (
          <div className="inloggval">
            {!kand && !kodOppen && !valdTyp && kodMojlig && (
              <button type="button" className="tom liten" onClick={() => { sattKodOppen(true); sattFel(null); }}>
                Visa klubbens konton
              </button>
            )}
            {kodOppen && (
              <button type="button" className="tom liten" onClick={() => { sattKodOppen(false); sattFel(null); }}>
                Avbryt
              </button>
            )}
            {valdTyp && (
              <button
                type="button"
                className="tom liten"
                onClick={() => { sattValdTyp(null); sattAnv(''); sattLos(''); sattFel(null); }}
              >
                Välj något annat
              </button>
            )}
            {doljFalt && (
              <button type="button" className="tom liten" onClick={() => sattLosenOppet(true)}>
                Eget användarnamn
              </button>
            )}
            {/* Filmerna ligger i webbappen och är öppna – den som undrar
                vad det här är ska kunna titta innan hen loggar in. */}
            <a className="tom liten" href="/filmer">Se filmerna</a>
          </div>
        )}
        <p className="liten svagare mitten" style={{ margin: 0 }}>
          {kontrollvy ? 'Samma konto som i Backis.' : 'Samma inloggning som i backsystemet.'}
        </p>
      </form>
      {!kontrollvy && <Installrad />}
    </div>
  );
}

/**
 * Inbjudan att lägga appen på hemskärmen, på skärmen man faktiskt landar på.
 *
 * Den som öppnar en länk i en chatt hamnar i webbläsarens egen ram, med
 * adressfält och flikar runt omkring. Installerad startar Backis i
 * helskärm, kommer ihåg inloggningen och fungerar utan täckning – men det
 * hjälper inte om erbjudandet bara står inne på kontosidan, dit ingen som
 * är ny går.
 *
 * Raden går att vifta bort, och kommer då inte igen.
 */
function Installrad() {
  const installera = useInstallera();
  const [bortviftad, sattBortviftad] = useState(
    () => localStorage.getItem('hak-ingen-install') === '1'
  );
  if (!installera || bortviftad) return null;

  const vifta = () => {
    localStorage.setItem('hak-ingen-install', '1');
    sattBortviftad(true);
  };

  return (
    <div className="installrad">
      <span className="fig" aria-hidden="true">⬇</span>
      <span className="vaxa">
        <strong>Lägg Backis på hemskärmen</strong>
        <span className="liten svag">
          {installera.slag === 'knapp'
            ? 'Då startar den i helskärm och fungerar utan täckning.'
            : 'Dela-knappen nertill → Lägg till på hemskärmen.'}
        </span>
      </span>
      {installera.slag === 'knapp' && (
        <button type="button" className="primar" onClick={installera.installera}>
          Lägg till
        </button>
      )}
      <button type="button" className="tom kryssa" onClick={vifta} aria-label="Dölj">✕</button>
    </div>
  );
}
