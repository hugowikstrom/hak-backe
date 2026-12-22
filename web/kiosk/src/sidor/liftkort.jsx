// Gästens liftkort: köp i telefonen, och kortet man blippar med.
//
// Poängen är att backen ska gå att köra utan spärrar och utan att någon
// står i en lucka. Gästen köper sitt dagkort där hen står, swishar, och
// har kortet i telefonen när kontrollanten kommer.
//
// Koden ÄR biljetten. Den visas stor och läsbar, för den ska gå att visa
// upp i solljus, läsa upp för någon, eller skriva av om telefonen dör.
import { useEffect, useState } from 'react';
import { api } from '../api.js';

const kronor = (ore) => `${(ore / 100).toLocaleString('sv-SE')} kr`;

export function Liftkort({ ruta, ga }) {
  return ruta.kod ? <Kortet kod={ruta.kod} /> : <Kop ga={ga} />;
}

function Kop({ ga }) {
  const [data, sattData] = useState(null);
  const [fel, sattFel] = useState(null);
  const [kopar, sattKopar] = useState(null);

  useEffect(() => {
    api.hamta('/api/liftkort/publik').then(sattData).catch((e) => sattFel(e.message));
  }, []);

  const kop = async (artikel) => {
    sattKopar(artikel.id);
    try {
      const { kod } = await api.skapa('/api/liftkort/kop', { artikel_id: artikel.id });
      ga(`/fik/liftkort/${kod}`);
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

  return (
    <main className="innehall">
      <p className="liten svag">
        Köp ditt dagkort här. Du får en kod som är ditt liftkort – visa den när kontrollen kommer.
      </p>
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

function Kortet({ kod }) {
  const [kort, sattKort] = useState(null);
  const [qr, sattQr] = useState(null);
  const [fel, sattFel] = useState(null);

  useEffect(() => {
    api.hamta(`/api/liftkort/kort/${kod}`).then(sattKort).catch((e) => sattFel(e.message));
  }, [kod]);

  useEffect(() => {
    if (!kort?.swish || !kort?.order || kort.order.status === 'betald') return;
    fetch(`/api/liftkort/kort/${kod}/qr`)
      .then((r) => (r.ok ? r.text() : null))
      .then(sattQr)
      .catch(() => {});
  }, [kod, kort?.order?.status, kort?.order]);

  if (fel) return <main className="innehall"><div className="meddelande fel">{fel}</div></main>;
  if (!kort) return <main className="innehall"><div className="tomt">Hämtar …</div></main>;

  const aktivt = kort.liftkort[0];
  const obetalt = aktivt?.betalning === 'uppgiven';

  return (
    <main className="innehall">
      {/* Kortet. Koden stor nog att läsas upp eller skrivas av. */}
      <div className="kort mitten">
        <h2>Ditt liftkort</h2>
        <div className="liftkod">{kod}</div>
        {aktivt ? (
          <p>
            <strong>{aktivt.namn}</strong>
            <br />
            Gäller till {aktivt.giltig_till.slice(0, 16)}
          </p>
        ) : (
          <p>Inget giltigt liftkort på koden.</p>
        )}
      </div>

      {obetalt && kort.order && (
        <div className="kort mitten" style={{ marginTop: 14 }}>
          {kort.swish ? (
            <>
              <h2>Betala med Swish</h2>
              <p>
                Swisha <strong>{kronor(kort.order.belopp_ore)}</strong> till{' '}
                <strong>{kort.swish}</strong> med meddelandet <strong>HAK {kort.order.nummer}</strong>.
              </p>
              {qr && <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />}
              {/* Sägs rakt ut. Klubben kan inte se din betalning automatiskt,
                  och kontrollanten kan be om kvittot – då ska du inte bli
                  överraskad av frågan. */}
              <p className="liten svag">
                Spara kvittot i Swish. Betalningen kvitteras för hand, så kontrollen kan be att få se det.
              </p>
            </>
          ) : (
            <>
              <h2>Betala i kassan</h2>
              <p>
                <strong>{kronor(kort.order.belopp_ore)}</strong> – uppge <strong>HAK {kort.order.nummer}</strong>.
              </p>
              <p className="liten svag">
                Klubben tar inte Swish just nu. Kortet gäller, men betala innan kontrollen kommer.
              </p>
            </>
          )}
        </div>
      )}

      <p className="liten svag" style={{ marginTop: 14 }}>
        Spara den här sidan eller skriv av koden. Den är ditt liftkort hela dagen.
      </p>
    </main>
  );
}
