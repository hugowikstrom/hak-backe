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
//   Handen   – alltid. Står koden tryckt på kortet går den att skriva av,
//              och det är den väg som aldrig slutar fungera.
import { useCallback, useEffect, useRef, useState } from 'react';
import { anrop } from '../api.js';
import { Bricka, Tomt, useNotis, Vanta } from '../delar.jsx';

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
  const video = useRef(null);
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
      notis(e.message, 'fel');
    } finally {
      sattLaddar(false);
    }
  }, [notis]);

  useEffect(() => { las(); }, [las]);

  const blippa = useCallback(
    async (rakod, metod) => {
      const k = String(rakod || '').trim();
      if (!k) return;
      // Kameran läser samma kod trettio gånger i sekunden. Utan spärren
      // blir en person trettio blippar, och servern får en storm.
      const nu = Date.now();
      if (sistaKod.current.kod === k && nu - sistaKod.current.tid < 3000) return;
      sistaKod.current = { kod: k, tid: nu };
      try {
        const d = await anrop('POST', '/api/blipp', { kod: k, svep_id: svep?.id ?? null, metod });
        sattDom(d);
        sattKod('');
        // Telefonen i fickan, vanten på handen: en vibration säger utfallet
        // utan att skärmen behöver läsas.
        navigator.vibrate?.(d.ok ? 40 : [80, 60, 80]);
        if (svep) las();
      } catch (e) {
        notis(e.message, 'fel');
      }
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
        {nfc && <Bricka farg="ok">NFC lyssnar</Bricka>}
      </div>

      {skannar && (
        <div className="skannare">
          {/* muted och playsInline krävs för att iOS och Android ska spela
              upp utan att be om helskärm. */}
          <video ref={video} muted playsInline />
        </div>
      )}

      {!KAN_KAMERA && !KAN_NFC && (
        <p className="svag liten">
          Den här telefonen kan varken skanna eller läsa NFC i webbläsaren. Skriv kortnumret för hand –
          det fungerar alltid.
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
