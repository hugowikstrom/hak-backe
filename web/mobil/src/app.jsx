// Backis Rond – mobilappen. Skal, inloggning och vyval.
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { laddaRonder, prenumerera, startaSynk } from './ko.js';
import { startaKo } from './snoronder.js';
import { Marke, Notiser, useNat, Vanta } from './delar.jsx';
import { Inlogg } from './sidor/inlogg.jsx';
import { Hem } from './sidor/hem.jsx';
import { Rond } from './sidor/rond.jsx';
import { Historik } from './sidor/historik.jsx';
import { Mallar } from './sidor/mallar.jsx';
import { Konto } from './sidor/konto.jsx';
import { Handelse } from './sidor/handelse.jsx';
import { Passet } from './sidor/passet.jsx';
import { Snorond } from './sidor/snorond.jsx';
import { Mitt } from './sidor/mitt.jsx';
import { Utlagg } from './sidor/utlagg.jsx';
import { Svep } from './sidor/svep.jsx';
import { Kontrollvy } from './kontroll/index.jsx';

// Mobilen bar förut en egen rangtabell: utan `volontar` och `tranare`, och
// med backansvarig på 2 där servern har 3. En tränare blev därför noll och
// fick mindre än en vanlig medlem, och en grupps rollgolv syntes inte alls.
export { minstRoll } from '../../delad/roller.js';
import { minstRoll } from '../../delad/roller.js';

const JagKontext = createContext(null);
export const useJag = () => useContext(JagKontext);

// Vilka moduler föreningen har på. En knapp till en avstängd modul är
// värre än ingen knapp: den lovar något som svarar 404.
const ModulKontext = createContext([]);
export const useModul = (nyckel) => useContext(ModulKontext).includes(nyckel);
const RutaKontext = createContext({ ga: () => {} });
export const useRuta = () => useContext(RutaKontext);

export function App() {
  const [medlem, sattMedlem] = useState(undefined);
  const [forening, sattForening] = useState(null);
  const [moduler, sattModuler] = useState([]);
  // Vilken vy appen visar är ett **klubbval**, inte ett telefonval. Det
  // låg förut bara i `localStorage`: två personer i samma klubb kunde ha
  // olika ord för samma post ("avvikelse D000123" mot "ärende 123") utan
  // att någon av dem visste om det, och valet gick att slå om av misstag
  // under Konto. Nu bär föreningen det (`forening.kontrollvy`), och det
  // sparade värdet är bara en cache så att första målningen blir rätt
  // innan /api/plattform hunnit svara.
  //
  // `?kontroll=1` i adressen vinner fortfarande över allt och sparas – det
  // är så vyn demonstreras och filmas utan att byta värdnamn.
  const [kontrollvy, sattKontrollvy] = useState(() => {
    const fran = new URLSearchParams(window.location.search).get('kontroll');
    if (fran !== null) {
      localStorage.setItem('hak-kontrollvy', fran === '1' ? '1' : '0');
      localStorage.setItem('hak-kontrollvy-tvingad', '1');
      return fran === '1';
    }
    const sparat = localStorage.getItem('hak-kontrollvy');
    if (sparat !== null) return sparat === '1';
    return /^(checkproof|kontroll)\./i.test(window.location.hostname);
  });
  // Märker dokumentet, så att stilmallen kan måla hela sidan – inklusive
  // det som syns bakom telefonens navigeringsfält i appläge.
  //
  // `data-tema` sätts också: kontrollvyn är ljus med flit, och ronden
  // ritas av appens egen stilmall. Utan det blir ronden mörk på en
  // telefon i mörkt läge medan allt runt den är ljust. Attributet är
  // appens eget temaval – att använda det är bättre än att skriva över
  // variablerna utifrån och tävla om specificiteten.
  useEffect(() => {
    document.documentElement.classList.toggle('kontrollvy', kontrollvy);
    if (kontrollvy) document.documentElement.dataset.tema = 'ljust';
    else delete document.documentElement.dataset.tema;
  }, [kontrollvy]);

  const [vy, sattVy] = useState({ namn: 'mitt' });
  const [landat, sattLandat] = useState(false);
  const [ronder, sattRonder] = useState(laddaRonder);
  const online = useNat();

  useEffect(() => {
    api.hamta('/api/jag').then((d) => sattMedlem(d.medlem)).catch(() => sattMedlem(null));
    api
      .hamta('/api/plattform')
      .then((d) => {
        sattForening(d.forening);
        sattModuler((d.moduler || []).map((m) => m.nyckel ?? m));
        // Klubbens val vinner över det sparade, utom när adressen tvingat
        // fram en vy för en demonstration.
        if (d.forening?.kontrollvy !== undefined && localStorage.getItem('hak-kontrollvy-tvingad') !== '1') {
          localStorage.setItem('hak-kontrollvy', d.forening.kontrollvy ? '1' : '0');
          sattKontrollvy(!!d.forening.kontrollvy);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => prenumerera(sattRonder), []);
  useEffect(() => (medlem ? startaSynk() : undefined), [medlem]);
  // Snöläggningsronder som sagts utan täckning skickas när den kommer igen.
  useEffect(() => (medlem ? startaKo() : undefined), [medlem]);

  // Telefonens bakåtknapp ska stänga vyn, inte appen.
  useEffect(() => {
    const vid = (e) => sattVy(e.state?.vy || { namn: 'mitt' });
    window.addEventListener('popstate', vid);
    return () => window.removeEventListener('popstate', vid);
  }, []);

  /**
   * Var en inloggning landar i appen.
   *
   * Webben har sidor med adresser; appen har vyer. `medlem.startsida` är en
   * adress, och den här tabellen är översättningen. Står adressen inte här
   * landar man på Mitt, som förut – en okänd startsida får aldrig ge en tom
   * skärm.
   */
  const STARTVY = { '/snolaggning': 'snorond', '/jour': 'mitt' };

  const ga = useCallback((namn, data = {}) => {
    const ny = { namn, ...data };
    window.history.pushState({ vy: ny }, '');
    sattVy(ny);
  }, []);
  const tillbaka = useCallback(() => window.history.back(), []);

  // Landningen sker en gång, när medlemmen är känd. Byter man vy sedan ska
  // appen inte dra tillbaka en dit hen kom ifrån.
  useEffect(() => {
    if (landat || !medlem) return;
    sattLandat(true);
    const vald = STARTVY[medlem.startsida];
    if (vald && vald !== 'mitt') ga(vald);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medlem, landat]);

  if (medlem === undefined) return <Vanta>Startar …</Vanta>;
  if (!medlem) return <Inlogg klar={sattMedlem} kontrollvy={kontrollvy} />;
  /**
   * Kontot har ett lösenord någon annan satt.
   *
   * Bytet görs i webbappen, där rutan finns – appen i backen ska inte
   * vara stället man väljer lösenord med vantar på. Servern vägrar ändå
   * varje skrivning tills det är gjort, så en rond här hade inte gått
   * att kvittera: bättre att säga det rakt ut än att låta den falla.
   */
  if (medlem.byt_losen)
    return (
      <Vanta>
        <strong>Byt lösenord först</strong>
        <p className="liten">
          Kontot har ett lösenord du inte satt själv. Öppna Backis i
          webbläsaren och välj ett eget, så fungerar appen igen.
        </p>
        <a className="primar stor" href="/">Öppna Backis</a>
      </Vanta>
    );

  // Kontrollvyn: en egen navigation över samma data, för klubbar som är
  // vana vid att allt hänger på ett arbetsställe. Värdnamnet väljer den,
  // och valet går att ändra under Konto.
  //
  // Själva ronden är densamma i båda vyerna. Den ligger kvar på den
  // yttre routern, så att telefonens bakåtknapp fungerar mitt i en rond
  // och så att den halvfärdiga ronden överlever ett vyväxlande.
  if (kontrollvy) {
    const Egen = { rond: Rond, konto: Konto, handelse: Handelse, utlagg: Utlagg }[vy.namn];
    return (
      <JagKontext.Provider value={medlem}>
        <ModulKontext.Provider value={moduler}>
        <RutaKontext.Provider value={{ vy, ga, tillbaka }}>
          <Notiser>
            {/* Kontrollvyn monteras alltid: lämnar man ronden ska man
                komma tillbaka dit man startade den, inte till startsidan.
                Därför göms den i stället för att plockas ned. */}
            <div hidden={Boolean(Egen)}>
              <Kontrollvy medlem={medlem} forening={forening} meny={() => ga('konto')} />
            </div>
            {Egen ? (
              <div className="skal kontrollskal">
                <header className="topp">
                  <button className="tillbaka" onClick={tillbaka} aria-label="Tillbaka">‹</button>
                  {/* Rubriken är checklistans namn när en rond körs –
                      det är den man är inne i, inte föreningen. */}
                  <div className="marke">
                    {vy.namn === 'rond' ? (
                      <span>{ronder.find((r) => r.lokalId === vy.lokalId)?.mallnamn || 'Kontroll'}</span>
                    ) : (
                      <>
                        <Marke storlek={30} />
                        <span>{forening?.namn || 'Backis'}</span>
                      </>
                    )}
                  </div>
                  <div className="slut" />
                </header>
                {!online && (
                  <div className="offlinerad">Offline – {vy.namn === 'svep' ? 'blipparna köas i telefonen och skickas sedan' : 'ronden sparas i telefonen och skickas sedan'}</div>
                )}
                <main className="innehall">
                  <div className="sida">
                    <Egen vy={vy} ronder={ronder} />
                  </div>
                </main>
              </div>
            ) : null}
          </Notiser>
        </RutaKontext.Provider>
        </ModulKontext.Provider>
      </JagKontext.Provider>
    );
  }

  const far = minstRoll(medlem, 'backansvarig');
  const osynkade = ronder.filter((r) => !r.avslutad && r.klar).length;
  const pagaende = ronder.filter((r) => !r.klar).length;

  const Sida = {
    mitt: Mitt, hem: Hem, rond: Rond, historik: Historik, mallar: Mallar, konto: Konto,
    handelse: Handelse, passet: Passet, utlagg: Utlagg, snorond: Snorond, svep: Svep,
  }[vy.namn] || (medlem.fokus === 'snolaggning' ? Snorond : Mitt);

  // Ett konto med fokus gör en sak och inget annat: ingen flikrad, inga
  // utlägg, ingen rapportvy att gå vilse i. Autorond är ett sådant – den
  // som loggar in där ska hålla på med snöläggning, inte lämna kvitton.
  const fokus = medlem.fokus === 'snolaggning';

  // Fyra flikar för en medlem. Den som har ansvar för backen får de två
  // till som hör till det – men bara den.
  // Korta ord med flit. Sju flikar på en telefonbredd rymmer inte
  // "Checklistor" – och en flik vars text kapas mitt i är sämre än en
  // flik som heter något kortare.
  const flikar = fokus ? [] : [
    { namn: 'mitt', text: 'Mitt', fig: '●' },
    { namn: 'handelse', text: 'Rapport', fig: '◉' },
    ...(far
      ? [
          { namn: 'hem', text: 'Ronder', fig: '✓' },
          { namn: 'passet', text: 'Pass', fig: '☷' },
          { namn: 'mallar', text: 'Mallar', fig: '✎' },
        ]
      : []),
    // Svepet är sin egen flik och inte gömt under Pass. Kontrollen görs
    // stående i kön med en vante på handen – då ska den vara ett tryck bort,
    // inte tre. Kretsen är behörigheten och inte rollen: en liftvärd med
    // kompetens på stora backen ska ha knappen utan att vara backansvarig.
    ...(medlem.behorigheter?.includes('liftkort') && moduler.includes('liftkort')
      ? [{ namn: 'svep', text: 'Svep', fig: '◎' }]
      : []),
    { namn: 'historik', text: 'Historik', fig: '≡' },
    { namn: 'konto', text: 'Konto', fig: '☻' },
  ];

  return (
    <JagKontext.Provider value={medlem}>
      <ModulKontext.Provider value={moduler}>
      <RutaKontext.Provider value={{ vy, ga, tillbaka }}>
        <Notiser>
          <div className="skal">
            <header className="topp">
              {/* I fokusläge finns ingenting att gå tillbaka till: ronden
                  ÄR appen. En pil som leder till en tom startsida är en
                  pil man trycker på en gång och aldrig mer. */}
              {!fokus && ['rond', 'mall', 'handelse', 'utlagg', 'snorond'].includes(vy.namn) ? (
                <button className="tillbaka" onClick={tillbaka} aria-label="Tillbaka">‹</button>
              ) : null}
              {/* Under en rond är det checklistan man är inne i, inte
                  produkten. Rubriken säger var man är. */}
              <div className="marke">
                {vy.namn === 'rond' ? (
                  <span>{ronder.find((r) => r.lokalId === vy.lokalId)?.mallnamn || 'Kontroll'}</span>
                ) : vy.namn === 'snorond' ? (
                  <span>Snöläggningsronden</span>
                ) : vy.namn === 'svep' ? (
                  <span>Liftkontroll</span>
                ) : (
                  <>
                    <Marke storlek={34} />
                    <span>
                      Backis Rond
                      <small>Härnösands Alpina</small>
                    </span>
                  </>
                )}
              </div>
              <div className="slut">
                {osynkade > 0 && <span className="bricka varning">{osynkade} att skicka</span>}
                {/* Utan flikrad måste vägen till kontot stå någonstans.
                    Den enda andra vyn ett fokuskonto har. */}
                {fokus && (
                  <button
                    onClick={() => ga(vy.namn === 'konto' ? 'snorond' : 'konto')}
                    aria-label={vy.namn === 'konto' ? 'Till ronden' : 'Konto'}
                  >
                    {vy.namn === 'konto' ? 'Ronden' : '☻'}
                  </button>
                )}
              </div>
            </header>
            {!online && <div className="offlinerad">Offline – {vy.namn === 'svep' ? 'blipparna köas i telefonen och skickas sedan' : 'ronden sparas i telefonen och skickas sedan'}</div>}
            <main className="innehall">
              <div className="sida">
                <Sida vy={vy} ronder={ronder} />
              </div>
            </main>
            {!fokus && <nav className="botten">
              {flikar.map((f) => (
                <a
                  key={f.namn}
                  href="#"
                  aria-current={vy.namn === f.namn ? 'page' : undefined}
                  aria-label={f.namn === 'hem' && pagaende > 0 ? `${f.text}, ${pagaende} pågående` : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    ga(f.namn);
                  }}
                >
                  <span className="fig" aria-hidden="true">
                    {f.fig}
                    {f.namn === 'hem' && pagaende > 0 ? <i className="raknare">{pagaende}</i> : null}
                  </span>
                  {f.text}
                </a>
              ))}
            </nav>}
          </div>
        </Notiser>
      </RutaKontext.Provider>
      </ModulKontext.Provider>
    </JagKontext.Provider>
  );
}
