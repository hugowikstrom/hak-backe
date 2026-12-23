// Svepet: kontrollrundan när backen körs utan spärrar.
//
// Den här vyn hålls i en vante, i solljus, med en kö bakom sig. Därför:
// ett besked i taget, stort, och färgen säger utfallet innan texten
// hunnit läsas. Allt annat får plats längre ner.
//
// Tre vägar in för samma kod, för ingen av dem fungerar överallt:
//
//   Kameran  – BarcodeDetector. Finns i Chrome på Android, inte i iOS
//              Safari. Läser streckkoden eller QR:en som är tryckt på
//              kortet.
//   NFC      – NDEFReader. Chrome på Android, kräver HTTPS. Läser bara
//              NFC Forum-taggar: ett vanligt Skidata- eller Axess-kort är
//              MIFARE Classic eller UHF och syns inte alls. Därför är NFC
//              en bonus och aldrig den enda vägen.
//   Fotot    – ett kort utan streckkod har ändå numret tryckt. Bilden
//              skickas till servern, som läser den och lämnar FÖRSLAG.
//              Förslaget blippar aldrig av sig själv: en avläsning som
//              gissar fel och släpper förbi är värre än ett textfält.
//              Kräver täckning, till skillnad från de andra.
//   Handen   – alltid. Står koden tryckt på kortet går den att skriva av,
//              och det är den väg som aldrig slutar fungera.
import { useCallback, useEffect, useRef, useState } from 'react';
import { anrop } from '../api.js';
import { Bricka, Tomt, useNat, useNotis, Vanta } from '../delar.jsx';
import {
  hamtaKortlage, koaBlipp, kortlage, kvarIKon, prenumerera, startaLiftsynk, synka,
} from '../liftko.js';
import { RESULTATNAMN as RUBRIK } from '../../../delad/liftregler.js';
import { lasKortfoto, SAKERHET } from '../../../delad/kortfoto.js';

const KAN_KAMERA = typeof window !== 'undefined' && 'BarcodeDetector' in window;
const KAN_NFC = typeof window !== 'undefined' && 'NDEFReader' in window;

const FARG = {
  giltigt: 'ok',
  utan_liftkort: 'nej',
  utgangen: 'nej',
  sparrat: 'nej',
  okant: 'varning',
};

// I loggen skiljs ett spärrat kort från ett okänt. "Okänt" betyder gå till
// kassan; "spärrat" betyder hämta någon ansvarig. Samma gula bricka på båda
// gör listan till en lista över saker som "inte gick bra".
const LISTFARG = {
  giltigt: 'ok',
  utan_liftkort: 'varning',
  utgangen: 'varning',
  sparrat: 'fara',
  okant: 'fara',
};

const RESULTATTEXT = {
  giltigt: 'giltigt',
  utan_liftkort: 'utan liftkort',
  utgangen: 'utgånget',
  sparrat: 'spärrat',
  okant: 'okänt kort',
};

export function Svep() {
  const notis = useNotis();
  const [svep, sattSvep] = useState(null);
  const [laddar, sattLaddar] = useState(true);
  const [dom, sattDom] = useState(null);
  const [kod, sattKod] = useState('');
  const [skannar, sattSkannar] = useState(false);
  const [nfc, sattNfc] = useState(false);
  const [okoppladNfc, sattOkoppladNfc] = useState(null);
  const [kopplaTill, sattKopplaTill] = useState('');
  const [foto, sattFoto] = useState(null);      // { laser } | { kandidater, rader }
  const [lage, sattLage] = useState(kortlage);
  const [kvar, sattKvar] = useState(kvarIKon);
  const online = useNat();
  const video = useRef(null);
  const filvaljare = useRef(null);
  const strom = useRef(null);
  const sistaKod = useRef({ kod: '', tid: 0 });

  const las = useCallback(async () => {
    try {
      const s = await anrop('GET', '/api/svep');
      const oppet = (s || []).find((x) => !x.avslutat);
      // Listrutten bär bara summorna. Blipparna och andelen hämtas på
      // svepets egen stig – utan det står "undefined %" i kön, och raden
      // som ska visa vilka som nyss blippats är tom.
      sattSvep(oppet ? await anrop('GET', `/api/svep/${oppet.id}`) : null);
    } catch (e) {
      // Utan täckning går svepets läge inte att hämta, och det är inget
      // fel att klaga på: appen ska fortsätta kunna blippa ändå.
      if (navigator.onLine) notis(e.message, 'fel');
    } finally {
      sattLaddar(false);
    }
  }, [notis]);

  useEffect(() => { las(); }, [las]);

  // Kortläget hämtas när appen har täckning, inte när det behövs: när det
  // behövs står man i liftkön utan nät.
  useEffect(() => {
    if (!navigator.onLine) return;
    hamtaKortlage().then(sattLage).catch(() => {});
  }, []);

  useEffect(() => {
    const av = prenumerera(() => {
      const nu = kvarIKon();
      sattKvar((forr) => {
        // Töms kön i bakgrunden ska svepets siffror ritas om. Annars står
        // kontrollanten och läser gamla tal medan blipparna redan gått fram.
        if (forr > 0 && nu === 0) las();
        return nu;
      });
    });
    const stoppa = startaLiftsynk();
    return () => { av(); stoppa(); };
  }, [las]);

  const blippa = useCallback(
    async (rakod, metod) => {
      const k = String(rakod || '').trim();
      if (!k) return;
      // Kameran läser samma kod trettio gånger i sekunden. Utan spärren
      // blir en person trettio blippar, och servern får en storm.
      const nu = Date.now();
      if (sistaKod.current.kod === k && nu - sistaKod.current.tid < 3000) return;
      sistaKod.current = { kod: k, tid: nu };
      // Domen fälls i telefonen och blippen läggs i kön. Beskedet får
      // aldrig vänta på nätet: kontrollanten står med kortet i handen och
      // en kö bakom sig, och ett svar som kommer när täckningen kommer
      // tillbaka är inget svar.
      const d = koaBlipp({ kod: k, svep_id: svep?.id ?? null, metod });
      // Ett okänt NFC-chip är sällan en smitare – det är oftast ett kort
      // vars chip ingen kopplat än. Chippets UID står inte på kortet, så
      // kopplingen måste göras här, med kortet i handen.
      sattOkoppladNfc(metod === 'nfc' && d.resultat === 'okant' ? k : null);
      sattDom({
        ...d,
        rubrik: RUBRIK[d.resultat],
        text: d.okand_anledning === 'inget_kortlage'
          ? 'Kortläget är inte hämtat. Hämta det med täckning innan svepet.'
          : d.text,
        skipass: d.skipass ? { kod: d.skipass.kod, namn: d.skipass.namn } : null,
      });
      sattKod('');
      // Telefonen i fickan, vanten på handen: en vibration säger utfallet
      // utan att skärmen behöver läsas.
      navigator.vibrate?.(d.ok ? 40 : [80, 60, 80]);
      if (svep) las().catch(() => {});
    },
    [svep, las, notis]
  );

  // --- Kameran -------------------------------------------------------------
  useEffect(() => {
    if (!skannar) return undefined;
    let levande = true;
    let detektor;
    (async () => {
      try {
        detektor = new window.BarcodeDetector({
          formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'itf', 'pdf417', 'data_matrix'],
        });
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        strom.current = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play();
        }
        const snurra = async () => {
          if (!levande || !video.current) return;
          try {
            const traffar = await detektor.detect(video.current);
            if (traffar[0]?.rawValue) await blippa(traffar[0].rawValue, 'kamera');
          } catch {
            // En bildruta som inte gick att läsa är inget fel att visa.
          }
          if (levande) setTimeout(snurra, 250);
        };
        snurra();
      } catch (e) {
        notis(`Kameran gick inte att starta: ${e.message}`, 'fel');
        sattSkannar(false);
      }
    })();
    return () => {
      levande = false;
      strom.current?.getTracks().forEach((t) => t.stop());
      strom.current = null;
    };
  }, [skannar, blippa, notis]);

  // --- NFC -----------------------------------------------------------------
  const startaNfc = async () => {
    try {
      const l = new window.NDEFReader();
      await l.scan();
      sattNfc(true);
      l.addEventListener('reading', ({ serialNumber, message }) => {
        // Serienumret först: det är kortets identitet. Står det en text på
        // taggen duger den också, för egna kort kan vara skrivna så.
        const text = message?.records?.find((r) => r.recordType === 'text');
        const avkodad = text ? new TextDecoder().decode(text.data) : null;
        blippa(serialNumber || avkodad, 'nfc');
      });
    } catch (e) {
      notis(`NFC gick inte att starta: ${e.message}`, 'fel');
    }
  };

  const koppla = async () => {
    try {
      const p = await anrop('POST', '/api/skipass/nfc', { kod: kopplaTill, nfc_id: okoppladNfc });
      notis(`Chippet sitter nu på kort ${p.kod}`, 'ok');
      sattOkoppladNfc(null);
      sattKopplaTill('');
      // Kortläget måste hämtas om, annars dömer telefonen chippet som
      // okänt igen nästa gång det blippas.
      await hamtaKortlage().catch(() => {});
      await blippa(p.kod, 'kod');
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  // --- Fotot ---------------------------------------------------------------
  // Servern läser bilden och svarar med förslag. Inget blippas automatiskt,
  // inte ens när bara ett förslag kommer tillbaka: den som håller kortet
  // ska se numret innan det går i loggen.
  const fotat = async (e) => {
    const fil = e.target.files?.[0];
    e.target.value = '';
    if (!fil) return;
    sattFoto({ laser: true });
    try {
      const svar = await lasKortfoto(fil, (stig, kropp) => anrop('POST', stig, kropp));
      sattFoto(svar);
      if (!svar.kandidater.length) notis('Inget kortnummer gick att läsa ur bilden', 'varning');
    } catch (err) {
      sattFoto(null);
      notis(`Bilden gick inte att läsa: ${err.message}`, 'fel');
    }
  };

  const startaSvep = async () => {
    try {
      await anrop('POST', '/api/svep', { plats: 'Liftkön' });
      await las();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  const avsluta = async () => {
    try {
      await anrop('PATCH', `/api/svep/${svep.id}`, { avsluta: true });
      sattSvep(null);
      sattSkannar(false);
      sattDom(null);
      notis('Svepet avslutat', 'ok');
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  if (laddar) return <Vanta />;

  return (
    <>
      {/* Beskedet står högst upp och är det enda som behöver läsas. */}
      {dom ? (
        <div className={`blippsvar ${FARG[dom.resultat] || 'varning'}`}>
          <strong>{dom.rubrik}</strong>
          <span>{dom.text}</span>
          <small>
            {dom.skipass?.namn ? `${dom.skipass.namn} · ` : ''}
            {dom.kod}
            {dom.liftkort?.slag === 'klipp' && dom.liftkort.klipp_kvar != null
              ? ` · ${dom.liftkort.klipp_kvar} klipp kvar`
              : ''}
          </small>
        </div>
      ) : (
        <div className="blippsvar vilande">
          <strong>Redo</strong>
          <span>Blippa, skanna eller skriv kortnumret.</span>
        </div>
      )}

      {/* Ett okänt chip är sällan en smitare. Chippets UID står inte
          tryckt någonstans, så kopplingen måste göras här, med kortet i
          handen – det är den enda plats där båda numren finns samtidigt. */}
      {okoppladNfc && (
        <div className="kort">
          <h2>Koppla chippet till ett kort</h2>
          <p className="liten svag">
            Chippet <span className="liftkod liten">{okoppladNfc}</span> är inte kopplat till något
            kort. Skriv numret som står tryckt på kortet, så gäller NFC nästa gång.
          </p>
          <div className="kodrad">
            <input
              value={kopplaTill}
              onChange={(e) => sattKopplaTill(e.target.value)}
              placeholder="Numret på kortet"
              autoCapitalize="characters"
              autoComplete="off"
              aria-label="Kortnummer"
            />
            <button disabled={!kopplaTill.trim() || !online} onClick={koppla}>Koppla</button>
          </div>
          {!online && (
            <p className="liten svag">
              Kopplingen kräver täckning. Skriv kortnumret för hand så länge.
            </p>
          )}
        </div>
      )}

      {/* Kontrollanten måste veta om hen står utan underlag. Ett svep mot
          ett ohämtat kortläge dömer alla till "okänt kort", och det är
          värre än att inte svepa alls. */}
      {!lage ? (
        <div className="varningstext">
          Kortläget är inte hämtat. Blipparna köas men kan inte dömas här nere –
          hämta det medan du har täckning.
          {online && (
            <button onClick={() => hamtaKortlage().then(sattLage).catch((e) => notis(e.message, 'fel'))}>
              Hämta nu
            </button>
          )}
        </div>
      ) : (
        <p className="svag liten">
          {lage.kort.length + (lage.kanda?.length || 0)} kort i telefonen
          {lage.kort.length ? ` (${lage.kort.length} med liftkort)` : ''} · hämtat {lage.hamtad.slice(5, 16)}
          {online && (
            <button className="tom" onClick={() => hamtaKortlage().then(sattLage).catch(() => {})}>
              uppdatera
            </button>
          )}
        </p>
      )}

      {kvar > 0 && (
        <div className="varningstext">
          {kvar} {kvar === 1 ? 'blipp' : 'blippar'} väntar på att skickas.
          {online && <button onClick={() => synka().then(() => las()).catch(() => {})}>Skicka nu</button>}
        </div>
      )}

      {/* Koden för hand står före kameran med flit: det är den väg som
          fungerar på varje telefon, och den som aldrig slutar fungera. */}
      <form
        className="kodrad"
        onSubmit={(e) => {
          e.preventDefault();
          blippa(kod, 'kod');
        }}
      >
        <input
          value={kod}
          onChange={(e) => sattKod(e.target.value)}
          placeholder="Kortnummer"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          aria-label="Kortnummer"
        />
        <button type="submit" disabled={!kod.trim()}>Blippa</button>
      </form>

      <div className="knapprad">
        {KAN_KAMERA && (
          <button onClick={() => sattSkannar((v) => !v)}>
            {skannar ? 'Stäng kameran' : 'Skanna med kameran'}
          </button>
        )}
        {KAN_NFC && !nfc && <button onClick={startaNfc}>Läs med NFC</button>}
        {/* Fotot kräver servern. Utan täckning är knappen ett löfte som
            inte hålls, och den som står i kön har inte tid att få veta
            det efter att ha riktat kameran. */}
        {online && (
          <button onClick={() => filvaljare.current?.click()} disabled={foto?.laser}>
            {foto?.laser ? 'Läser bilden …' : 'Fota numret'}
          </button>
        )}
        {nfc && <Bricka farg="ok">NFC lyssnar</Bricka>}
      </div>

      {skannar && (
        <div className="skannare">
          {/* muted och playsInline krävs för att iOS och Android ska spela
              upp utan att be om helskärm. */}
          <video ref={video} muted playsInline />
        </div>
      )}

      <input
        ref={filvaljare}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={fotat}
        style={{ display: 'none' }}
      />

      {foto && !foto.laser && (
        <div className="kort">
          <div className="rad">
            <strong>Vad bilden sa</strong>
            <button className="tom" onClick={() => sattFoto(null)}>Stäng</button>
          </div>
          {foto.kandidater.length ? (
            <>
              <p className="liten svag">
                Tryck på rätt nummer. Blippet sker först då – en avläsning får inte
                släppa någon förbi på egen hand.
              </p>
              {foto.kandidater.map((k) => (
                <button
                  key={k.kod}
                  className="passrad fotoforslag"
                  onClick={() => { sattFoto(null); blippa(k.kod, 'kamera'); }}
                >
                  <span className="liftkod liten">{k.kod}</span>
                  <Bricka farg={k.sakerhet === 'gissad' ? 'varning' : 'ok'}>
                    {k.kant ? 'känt kort' : SAKERHET[k.sakerhet]}
                  </Bricka>
                </button>
              ))}
            </>
          ) : (
            <Tomt>
              Inget som ser ut som ett kortnummer. Läs av kortet själv och skriv numret –
              det går alltid.
            </Tomt>
          )}
          {/* Gick avläsningen fel är raderna ändå det telefonen såg. Att visa
              dem är billigare än att be någon fota en gång till. */}
          {!!foto.rader?.length && (
            <p className="liten svag">Texten i bilden: {foto.rader.join(' · ')}</p>
          )}
        </div>
      )}

      {!KAN_KAMERA && !KAN_NFC && (
        <p className="svag liten">
          Den här telefonen kan varken skanna eller läsa NFC i webbläsaren. Fota numret, eller skriv
          det för hand – det fungerar alltid.
        </p>
      )}

      {/* Svepet, och vad kontrollen hittills visat. */}
      {svep ? (
        <div className="kort">
          <div className="rad">
            <strong>Svepet pågår</strong>
            <button onClick={avsluta}>Avsluta</button>
          </div>
          <p className="svag liten">
            {svep.kontrollerade ?? 0} kontrollerade · {svep.utan ?? 0} utan giltigt liftkort
            {svep.kontrollerade && svep.andel_utan != null ? ` · ${svep.andel_utan} %` : ''}
          </p>
          {(svep.blippar || []).slice(0, 12).map((b) => (
            <div key={b.id} className="passrad">
              <span>{b.medlemsnamn || b.innehavare || b.passkod || b.kod}</span>
              <Bricka farg={LISTFARG[b.resultat] || 'varning'}>{RESULTATTEXT[b.resultat] || b.resultat}</Bricka>
            </div>
          ))}
        </div>
      ) : (
        <div className="kort">
          <Tomt>Inget svep pågår. Blippar räknas ändå, men hamnar inte i någon kontroll.</Tomt>
          <button className="primar" onClick={startaSvep}>Starta ett svep</button>
        </div>
      )}
    </>
  );
}
