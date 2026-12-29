// Gästens liftkort: ladda kortet du redan har, eller få ett nytt.
//
// Poängen är att backen ska gå att köra utan spärrar och utan att någon
// står i en lucka. Gästen laddar sitt dagkort där hen står, swishar, och
// kortet i fickan gäller när kontrollanten kommer.
//
// Ordningen är kortet först och varan sedan, inte tvärtom. Den som redan
// har ett Skidata-kort ska slippa få ännu en plastbit, och den frågan
// måste ställas innan pengarna byter ägare.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { lasKortfoto } from '../../../delad/kortfoto.js';
import { narNara } from '../../../delad/tid.js';

const kronor = (ore) => `${(ore / 100).toLocaleString('sv-SE')} kr`;

export function Liftkort({ ruta, ga }) {
  return ruta.nummer ? <Kvittot nummer={ruta.nummer} orderkod={ruta.kod} /> : <Kop ga={ga} />;
}

/**
 * Steg ett: vilket kort ska laddas?
 *
 * Numret går att skriva av, skanna eller fota. Ingen av vägarna är ett
 * krav – ett Skidata-kort har inte alltid en streckkod, och kameran vägrar
 * i halvdager med vantar på.
 *
 * Fotot fyller BARA i fältet. Det köper ingenting och går inte vidare av
 * sig själv: nästa steg tar betalt, och en avläsning som missade en siffra
 * laddar då någon annans kort med gästens pengar.
 */
function Kortsteg({ kod, sattKod, lage, provar, prova, utanKort }) {
  const [skannar, sattSkannar] = useState(false);
  const [foto, sattFoto] = useState(null);     // { laser } | { kandidater, rader }
  const video = useRef(null);
  const filvaljare = useRef(null);

  const fotat = async (e) => {
    const fil = e.target.files?.[0];
    e.target.value = '';
    if (!fil) return;
    sattFoto({ laser: true });
    try {
      sattFoto(await lasKortfoto(fil, (stig, kropp) => api.skapa(stig, kropp)));
    } catch (err) {
      sattFoto({ fel: err.message });
    }
  };

  useEffect(() => {
    if (!skannar || !('BarcodeDetector' in window)) return;
    let stoppad = false;
    let strom;
    (async () => {
      try {
        strom = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stoppad) return strom.getTracks().forEach((t) => t.stop());
        video.current.srcObject = strom;
        await video.current.play();
        const las = new window.BarcodeDetector();
        const tick = async () => {
          if (stoppad) return;
          try {
            const [träff] = await las.detect(video.current);
            if (träff?.rawValue) {
              sattKod(träff.rawValue);
              sattSkannar(false);
              return;
            }
          } catch { /* en bildruta som inte gick att läsa är ingen händelse */ }
          requestAnimationFrame(tick);
        };
        tick();
      } catch {
        sattSkannar(false);
      }
    })();
    return () => {
      stoppad = true;
      strom?.getTracks().forEach((t) => t.stop());
    };
  }, [skannar, sattKod]);

  return (
    <>
      <h2>Vilket kort ska laddas?</h2>
      <p className="liten svag">
        Har du ett Skidata-kort sedan tidigare, skriv numret som står på det. Då hamnar dagkortet
        där i stället för på en ny plastbit.
      </p>
      <input
        className="kodfalt"
        value={kod}
        onChange={(e) => sattKod(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && prova()}
        placeholder="Numret på kortet"
        inputMode="text"
        autoComplete="off"
        autoCapitalize="characters"
        aria-label="Kortnummer"
      />
      <div className="knappar">
        <button className="stor" disabled={!kod.trim() || provar} onClick={prova}>
          {provar ? 'Kollar …' : 'Fortsätt'}
        </button>
        {'BarcodeDetector' in window && (
          <button className="stor andra" onClick={() => sattSkannar((v) => !v)}>
            {skannar ? 'Stäng kameran' : 'Skanna'}
          </button>
        )}
        <button className="stor andra" disabled={foto?.laser} onClick={() => filvaljare.current?.click()}>
          {foto?.laser ? 'Läser …' : 'Fota numret'}
        </button>
      </div>
      {skannar && <video ref={video} className="skannare" muted playsInline />}

      <input
        ref={filvaljare}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={fotat}
        style={{ display: 'none' }}
      />

      {foto?.fel && <div className="meddelande fel">Bilden gick inte att läsa: {foto.fel}</div>}
      {foto && !foto.laser && !foto.fel && (
        <div className="meddelande">
          {foto.kandidater.length ? (
            <>
              <p className="liten">Tryck på numret som står på ditt kort:</p>
              <div className="knappar">
                {foto.kandidater.map((k) => (
                  <button
                    key={k.kod}
                    className="tom"
                    onClick={() => { sattKod(k.kod); sattFoto(null); }}
                  >
                    {k.kod}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="liten">
              Inget nummer gick att läsa ur bilden. Prova igen närmare, eller skriv numret.
              {foto.rader?.length ? ` Bilden sa: ${foto.rader.join(' · ')}` : ''}
            </p>
          )}
        </div>
      )}

      {lage?.fel && <div className="meddelande fel">{lage.fel}</div>}
      {lage?.kant === false && (
        <div className="meddelande">
          Kortet är nytt för oss. Kolla att numret stämmer – laddar du fel nummer är det någon
          annans kort som får liftkortet.
        </div>
      )}
      {lage?.har_giltigt && (
        <div className="meddelande">Kortet har redan ett giltigt liftkort i dag.</div>
      )}

      <p className="liten svag" style={{ marginTop: 18 }}>
        <button className="lank" onClick={utanKort}>Jag har inget kort</button>
        {' – '}då får du en kod som är ditt liftkort.
      </p>
    </>
  );
}

function Kop({ ga }) {
  const [data, sattData] = useState(null);
  const [fel, sattFel] = useState(null);
  const [kopar, sattKopar] = useState(null);
  const [kod, sattKod] = useState('');
  const [lage, sattLage] = useState(null);
  const [provar, sattProvar] = useState(false);
  const [steg, sattSteg] = useState('kort');

  useEffect(() => {
    api.hamta('/api/liftkort/publik').then(sattData).catch((e) => sattFel(e.message));
  }, []);

  const prova = async () => {
    sattProvar(true);
    try {
      const l = await api.hamta(`/api/liftkort/prova/${encodeURIComponent(kod.trim())}`);
      sattLage(l);
      if (!l.gar_att_ladda) {
        sattLage({ ...l, fel: 'Kortet är spärrat. Gå till kassan med det.' });
      } else {
        sattSteg('vara');
      }
    } catch (e) {
      sattLage({ fel: e.message });
    }
    sattProvar(false);
  };

  const utanKort = () => {
    sattKod('');
    sattLage(null);
    sattSteg('vara');
  };

  const kop = async (artikel) => {
    sattKopar(artikel.id);
    try {
      const r = await api.skapa('/api/liftkort/kop', {
        artikel_id: artikel.id,
        kod: lage?.kod || undefined,
      });
      ga(`/fik/liftkort/${r.order.nummer}?kod=${encodeURIComponent(r.order.kod)}`);
    } catch (e) {
      sattFel(e.message);
      sattKopar(null);
    }
  };

  if (fel) return <main className="innehall"><div className="meddelande fel">{fel}</div></main>;
  if (!data) return <main className="innehall"><div className="tomt">Hämtar …</div></main>;
  if (!data.artiklar.length)
    return (
      <main className="innehall">
        <div className="tomt">Inga liftkort till salu just nu. Fråga i kassan.</div>
      </main>
    );

  if (steg === 'kort')
    return (
      <main className="innehall">
        <Kortsteg {...{ kod, sattKod, lage, provar, prova, utanKort }} />
      </main>
    );

  return (
    <main className="innehall">
      <p className="liten svag">
        {lage?.kod ? (
          <>Laddas på kort <strong className="liftkod liten">{lage.kod}</strong>. </>
        ) : (
          <>Du får en kod som är ditt liftkort. </>
        )}
        <button className="lank" onClick={() => { sattSteg('kort'); sattLage(null); }}>Byt kort</button>
      </p>
      {/* Varningarna hör hemma HÄR och inte i kortsteget: där försvinner de
          i samma klick som för vidare. Det här är sista rutan före
          pengarna, och en felskriven siffra betyder att någon annans kort
          får liftkortet. */}
      {lage?.kant === false && (
        <div className="meddelande">
          Kortet är nytt för oss. Kolla numret en gång till – laddar du fel nummer är det någon
          annans kort som får liftkortet.
        </div>
      )}
      {lage?.har_giltigt && (
        <div className="meddelande">Kortet har redan ett giltigt liftkort i dag.</div>
      )}
      <div className="varor">
        {data.artiklar.map((a) => (
          <div key={a.id} className="vara">
            <div className="ikon" aria-hidden="true">🎟️</div>
            <div className="namn">{a.namn}</div>
            {a.beskrivning && <div className="liten svag">{a.beskrivning}</div>}
            <div className="pris">{kronor(a.pris_ore)}</div>
            <div className="knappar">
              <button className="lagg" disabled={!!kopar} onClick={() => kop(a)}>
                {kopar === a.id ? 'Köper …' : 'Köp'}
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="liten svag" style={{ marginTop: 14 }}>
        Gäller i dag. Säsongs- och klippkort köper du i kassan, där du också kan fråga om priser.
      </p>
    </main>
  );
}

/**
 * Kvittot, nycklat på ordern.
 *
 * Länken är det som ger tillgång, inte kortnumret. Spara den – den visar
 * vad som laddats och hur mycket som ska betalas.
 */
function Kvittot({ nummer, orderkod }) {
  const [kort, sattKort] = useState(null);
  const [qr, sattQr] = useState(null);
  const [fel, sattFel] = useState(null);
  const url = `/api/liftkort/kvitto/${encodeURIComponent(nummer)}?kod=${encodeURIComponent(orderkod || '')}`;

  useEffect(() => {
    api.hamta(url).then(sattKort).catch((e) => sattFel(e.message));
  }, [url]);

  useEffect(() => {
    if (!kort?.swish || !kort?.order || kort.order.status === 'betald') return;
    fetch(`${url.replace('?', '/qr?')}`)
      .then((r) => (r.ok ? r.text() : null))
      .then(sattQr)
      .catch(() => {});
  }, [url, kort?.order?.status, kort?.order, kort?.swish]);

  if (fel) return <main className="innehall"><div className="meddelande fel">{fel}</div></main>;
  if (!kort) return <main className="innehall"><div className="tomt">Hämtar …</div></main>;

  const aktivt = kort.liftkort[0];
  const obetalt = aktivt?.betalning === 'uppgiven';

  return (
    <main className="innehall">
      <div className="kort mitten">
        <h2>Ditt liftkort</h2>
        <div className="liftkod">{kort.kod}</div>
        {aktivt ? (
          <p>
            <strong>{aktivt.namn}</strong>
            <br />
            Gäller till {narNara(aktivt.giltig_till)}
          </p>
        ) : (
          <p>Inget giltigt liftkort på kortet.</p>
        )}
      </div>

      {obetalt && kort.order && (
        <div className="kort mitten" style={{ marginTop: 14 }}>
          {kort.swish ? (
            <>
              <h2>Betala med Swish</h2>
              <p>
                Swisha <strong>{kronor(kort.order.belopp_ore)}</strong> till{' '}
                <strong>{kort.swish}</strong> och uppge <strong>HAK {kort.order.nummer}</strong>.
              </p>
              {qr && <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />}
            </>
          ) : (
            <>
              <h2>Betala i kassan</h2>
              <p>
                <strong>{kronor(kort.order.belopp_ore)}</strong> – uppge{' '}
                <strong>HAK {kort.order.nummer}</strong>.
              </p>
            </>
          )}
          <p className="liten svag">
            Liftkortet gäller redan, men betalningen är inte kvitterad. Spara kvittot –
            kontrollanten kan fråga efter det.
          </p>
        </div>
      )}

      <p className="liten svag" style={{ marginTop: 14 }}>
        Spara den här sidan. Länken är ditt kvitto.
      </p>
    </main>
  );
}
