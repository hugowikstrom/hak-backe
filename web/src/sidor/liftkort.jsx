// Liftkort: korten, giltigheterna och kontrollsvepen.
//
// Sidan är administrationen. Själva kontrollen görs i mobilappen, stående
// i liftkön – här registreras kort, säljs liftkort och läses utfallet av
// ett svep i efterhand.
//
// Försäljningen går genom kassans vanliga orderväg. Liftkortet som blir
// kvar här är giltigheten i backen; ordern är affären, och den ligger i
// bokföringen på intäktskonto 3030 utan att något skrivs två gånger.
import { useState } from 'react';
import { api } from '../api.js';
import { useJag } from '../app.jsx';
import { Bricka, Kort, Lada, Nyckeltal, Text, Tomt, Val, useHamta, useNotis, Vanta } from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';

const kronor = (ore) => `${(ore / 100).toLocaleString('sv-SE')} kr`;

// Husets brickfärger heter ok/varning/fara – inte "fel". En bricka med en
// färg som inte finns i stilmallen ritas neutral, och ett spärrat kort såg
// därför likadant ut som ett aktivt.
const STATUSFARG = { aktivt: 'ok', sparrat: 'fara', forlorat: 'fara' };
const STATUSTEXT = { aktivt: 'Aktivt', sparrat: 'Spärrat', forlorat: 'Förlorat' };
// "Okänt" och "spärrat" är rött: gå till kassan respektive hämta någon
// ansvarig. "Utan liftkort" och "utgånget" är gult: köp ett.
const RESULTATFARG = { giltigt: 'ok', utan_liftkort: 'varning', utgangen: 'varning', sparrat: 'fara', okant: 'fara' };
const LIFTSTATUSTEXT = { giltigt: 'Giltigt', sparrat: 'Spärrat', aterkopt: 'Återköpt' };
const RESULTATTEXT = {
  giltigt: 'Giltigt', utan_liftkort: 'Utan liftkort', utgangen: 'Utgånget',
  sparrat: 'Spärrat', okant: 'Okänt kort',
};

export function Liftkort() {
  const jag = useJag();
  const notis = useNotis();
  const [sok, sattSok] = useState('');
  const [valt, sattValt] = useState(null);
  const [saljer, sattSaljer] = useState(false);
  const [nytt, sattNytt] = useState(false);

  const kort = useHamta(() => api.hamta(`/api/skipass?q=${encodeURIComponent(sok)}`), [sok]);
  const svep = useHamta(() => api.hamta('/api/svep'));
  const farSalja = jag?.behorigheter?.includes('kassa');

  const oppna = async (id) => {
    try {
      sattValt(await api.hamta(`/api/skipass/${id}`));
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Liftkort</h1>
          <div className="undertext">
            Korten, giltigheterna och kontrollsvepen. Själva blippandet görs i mobilappen, under Svep.
          </div>
        </div>
        <div className="knapprad">
          <button className="primar" onClick={() => sattNytt(true)}>Nytt kort</button>
        </div>
      </div>

      <Kort titel="Korten" undertext="Sök på kortnummer eller namn">
        <Text etikett="Sök" varde={sok} satt={sattSok} placeholder="Kortnummer eller namn" />
        {kort.laddar ? (
          <Vanta />
        ) : !kort.data?.length ? (
          <Tomt>Inga kort ännu. Registrera det första med Nytt kort.</Tomt>
        ) : (
          <Tabell
            rader={kort.data}
            vidKlick={(r) => oppna(r.id)}
            maxhojd="45vh"
            kolumner={[
              { falt: 'kod', rubrik: 'Kortnummer', visa: (r) => <strong>{r.kod}</strong> },
              { falt: 'namn', rubrik: 'Innehavare', visa: (r) => r.namn || <span className="svag">–</span> },
              {
                falt: 'status', rubrik: 'Status',
                visa: (r) => <Bricka farg={STATUSFARG[r.status]}>{STATUSTEXT[r.status] || r.status}</Bricka>,
              },
              { falt: 'nfc_id', rubrik: 'NFC', visa: (r) => r.nfc_id || <span className="svag">–</span> },
            ]}
          />
        )}
      </Kort>

      <Rapport />

      <Kort titel="Kontrollsvep" undertext="Vad svepen i backen visat">
        {svep.laddar ? (
          <Vanta />
        ) : !svep.data?.length ? (
          <Tomt>Inga svep gjorda. Ett svep startas i mobilappen.</Tomt>
        ) : (
          <Tabell
            rader={svep.data}
            maxhojd="30vh"
            kolumner={[
              { falt: 'datum', rubrik: 'Datum' },
              { falt: 'plats', rubrik: 'Plats', visa: (r) => r.plats || <span className="svag">–</span> },
              { falt: 'av_namn', rubrik: 'Av' },
              { falt: 'kontrollerade', rubrik: 'Kontrollerade', sifra: true },
              {
                falt: 'utan', rubrik: 'Utan giltigt', sifra: true,
                visa: (r) => (r.utan ? <Bricka farg="fara">{r.utan}</Bricka> : <Bricka farg="ok">0</Bricka>),
              },
              {
                falt: 'avslutat', rubrik: 'Läge',
                visa: (r) => (r.avslutat ? 'avslutat' : <Bricka farg="ok">pågår</Bricka>),
              },
            ]}
          />
        )}
      </Kort>

      {nytt && (
        <NyttKort
          stang={() => sattNytt(false)}
          klar={(p) => {
            sattNytt(false);
            kort.uppdatera();
            sattValt(p);
          }}
        />
      )}

      {valt && (
        <Kortlada
          pass={valt}
          farSalja={farSalja}
          stang={() => sattValt(null)}
          uppdatera={async () => {
            await oppna(valt.id);
            kort.uppdatera();
          }}
          salj={() => sattSaljer(true)}
        />
      )}

      {saljer && valt && (
        <Salj
          pass={valt}
          stang={() => sattSaljer(false)}
          klar={async () => {
            sattSaljer(false);
            await oppna(valt.id);
            notis('Liftkortet är sålt och ligger på kortet', 'ok');
          }}
        />
      )}
    </>
  );
}

/**
 * Bär gateless?
 *
 * Det är den enda frågan rapporten finns för: vad som sålts, och hur mycket
 * kontrollerna visar att det läcker. Andelen räknas på de personer som
 * faktiskt kontrollerats – spätt över hela säsongen hade den sett lugn ut
 * för att ingen svepte.
 */
function Rapport() {
  const [dagar, sattDagar] = useState(30);
  const { data, laddar } = useHamta(
    () => api.hamta(`/api/liftkort/rapport?fran=${franDagar(dagar)}`),
    [dagar]
  );

  if (laddar && !data) return null;
  if (!data) return null;
  const k = data.kontroll;

  return (
    <Kort
      titel="Bär gateless?"
      undertext={`${data.fran} – ${data.till}`}
      verktyg={
        <>
          {[7, 30, 90].map((d) => (
            <button key={d} className={d === dagar ? 'primar' : ''} onClick={() => sattDagar(d)}>
              {d} d
            </button>
          ))}
        </>
      }
    >
      <div className="rad gap-16 hopp">
        <Nyckeltal etikett="Sålda liftkort" varde={data.sammanlagt.antal} />
        <Nyckeltal etikett="Intäkt" varde={kronor(data.sammanlagt.belopp_ore)} />
        <Nyckeltal etikett="Svep" varde={k.svep} />
        <Nyckeltal etikett="Kontrollerade" varde={k.kontrollerade} />
        {/* Ingen kontroll är inte samma sak som ingen smitning. Därför ett
            streck och inte en nolla när inget svepts. */}
        <Nyckeltal
          etikett="Utan giltigt"
          varde={k.andel_utan == null ? '–' : `${k.andel_utan} %`}
          farg={k.andel_utan == null ? undefined : k.andel_utan > 10 ? 'fara' : 'ok'}
        />
      </div>

      {k.andel_utan == null && (
        <p className="svag liten">Inga svep i perioden. Utan kontroll går läckaget inte att veta.</p>
      )}
      {data.sammanlagt.okvitterade > 0 && (
        <p className="svag liten">
          {data.sammanlagt.okvitterade} gästköpta liftkort har en betalning som ingen kvitterat.
        </p>
      )}

      {!!data.avvikande.length && (
        <>
          <h4>Där telefonen och servern sa olika</h4>
          <p className="svag liten">
            Blippar som gjordes utan täckning och som servern dömt om efteråt. Kontrollanten agerade på
            det vänstra beskedet.
          </p>
          <Tabell
            rader={data.avvikande}
            nyckel={(r) => `${r.tid}${r.kod}`}
            maxhojd="24vh"
            kolumner={[
              { falt: 'tid', rubrik: 'Tid', visa: (r) => r.tid.slice(0, 16) },
              { falt: 'kod', rubrik: 'Kort' },
              {
                falt: 'lokalt_resultat', rubrik: 'I kön',
                visa: (r) => <Bricka farg={RESULTATFARG[r.lokalt_resultat]}>{RESULTATTEXT[r.lokalt_resultat]}</Bricka>,
              },
              {
                falt: 'resultat', rubrik: 'Enligt servern',
                visa: (r) => <Bricka farg={RESULTATFARG[r.resultat]}>{RESULTATTEXT[r.resultat]}</Bricka>,
              },
            ]}
          />
        </>
      )}
    </Kort>
  );
}

/** Datumet n dagar tillbaka, i lokal tid. */
function franDagar(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString('sv-SE');
}

function NyttKort({ stang, klar }) {
  const notis = useNotis();
  const [kod, sattKod] = useState('');
  const [innehavare, sattInnehavare] = useState('');
  const [sparar, sattSparar] = useState(false);

  const spara = async () => {
    sattSparar(true);
    try {
      klar(await api.skapa('/api/skipass', { kod, innehavare }));
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSparar(false);
    }
  };

  return (
    <Lada
      titel="Nytt skipass"
      stang={stang}
      fot={
        <button className="primar" onClick={spara} disabled={!kod.trim() || sparar}>
          Registrera
        </button>
      }
    >
      <Text etikett="Kortnummer" varde={kod} satt={sattKod} krav autoFocus
        placeholder="Står tryckt på kortet" />
      <Text etikett="Innehavare" varde={innehavare} satt={sattInnehavare}
        placeholder="Namn, om kortet hör till någon bestämd" />
      <p className="svag liten">
        Kortnumret normaliseras till versaler utan skiljetecken, så att kameran, NFC-läsaren och
        handen hamnar på samma kort. Ett kort som redan finns skrivs inte över.
      </p>
    </Lada>
  );
}

function Kortlada({ pass, farSalja, stang, uppdatera, salj }) {
  const notis = useNotis();
  const [flyttar, sattFlyttar] = useState(false);
  const [tillKod, sattTillKod] = useState('');
  const giltiga = (pass.liftkort || []).filter((k) => k.status === 'giltigt');

  const flytta = async () => {
    try {
      const r = await api.skapa(`/api/skipass/${pass.id}/flytta`, { till_kod: tillKod });
      sattFlyttar(false);
      sattTillKod('');
      await uppdatera();
      notis(`${r.flyttade} liftkort flyttade till ${r.till.kod}`, 'ok');
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  const satt = async (data) => {
    try {
      await api.andra(`/api/skipass/${pass.id}`, data);
      await uppdatera();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  const kvittera = async (k) => {
    try {
      await api.andra(`/api/liftkort/${k.id}`, { betalning: 'bekraftad' });
      await uppdatera();
      notis(`${k.namn} är kvitterad som betald`, 'ok');
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  const spar = async (k) => {
    try {
      // Ett sålt liftkort tas inte bort, det spärras: raden är underlag
      // till en order i bokföringen.
      await api.andra(`/api/liftkort/${k.id}`, { status: 'sparrat' });
      await uppdatera();
      notis(`${k.namn} är spärrat`, 'ok');
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  return (
    <Lada titel={`Skipass ${pass.kod}`} stang={stang} bred>
      <div className="rad" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div>
          <h3 style={{ margin: 0 }}>{pass.namn || 'Ingen innehavare'}</h3>
          <p className="svag liten">
            {pass.nfc_id ? `NFC ${pass.nfc_id} · ` : ''}
            {giltiga.length ? `${giltiga.length} giltigt liftkort` : 'Inget giltigt liftkort'}
          </p>
        </div>
        <Bricka farg={STATUSFARG[pass.status]}>{STATUSTEXT[pass.status] || pass.status}</Bricka>
      </div>

      <div className="knapprad">
        {farSalja && pass.status === 'aktivt' && (
          <button className="primar" onClick={salj}>Sälj liftkort</button>
        )}
        {pass.status === 'aktivt' ? (
          <>
            {/* Flytten finns för att ett tappat säsongskort är flera tusen
                kronor. Utan en väg i systemet blir alternativet att någon
                ändrar i databasen för hand. */}
            {farSalja && giltiga.length > 0 && (
              <button onClick={() => sattFlyttar((v) => !v)}>Flytta till nytt kort</button>
            )}
            <button onClick={() => satt({ status: 'sparrat' })}>Spärra kortet</button>
            <button onClick={() => satt({ status: 'forlorat' })}>Anmäl förlorat</button>
          </>
        ) : (
          <button onClick={() => satt({ status: 'aktivt' })}>Häv spärren</button>
        )}
      </div>

      {flyttar && (
        <div className="kort" style={{ marginTop: 10 }}>
          <Text etikett="Nytt kortnummer" varde={tillKod} satt={sattTillKod} autoFocus
            placeholder="Koden på det nya kortet" />
          <p className="svag liten">
            {giltiga.length} giltiga liftkort flyttas hit, och {pass.kod} anmäls förlorat i samma steg –
            annars går det att åka på båda.
          </p>
          <button className="primar" onClick={flytta} disabled={!tillKod.trim()}>Flytta</button>
        </div>
      )}

      <h4>Liftkort på kortet</h4>
      {!pass.liftkort?.length ? (
        <Tomt>Inga liftkort sålda på det här kortet.</Tomt>
      ) : (
        <Tabell
          rader={pass.liftkort}
          kolumner={[
            { falt: 'namn', rubrik: 'Liftkort' },
            { falt: 'slag', rubrik: 'Slag' },
            { falt: 'giltig_till', rubrik: 'Gäller till', visa: (k) => k.giltig_till.slice(0, 16) },
            {
              falt: 'klipp_kvar', rubrik: 'Klipp',
              visa: (k) => (k.klipp_kvar == null ? <span className="svag">–</span> : k.klipp_kvar),
            },
            { falt: 'pris_ore', rubrik: 'Pris', sifra: true, visa: (k) => kronor(k.pris_ore) },
            {
              falt: 'betalning', rubrik: 'Betalning',
              visa: (k) =>
                k.betalning === 'uppgiven' ? (
                  <button className="tom" onClick={() => kvittera(k)} title="Kvittera att pengarna kommit">
                    <Bricka farg="varning">uppgiven</Bricka>
                  </button>
                ) : (
                  <Bricka farg="ok">kvitterad</Bricka>
                ),
            },
            {
              falt: 'status', rubrik: '',
              sortlos: true,
              visa: (k) =>
                k.status === 'giltigt' ? (
                  <button className="tom" onClick={() => spar(k)}>Spärra</button>
                ) : (
                  <Bricka farg="fara">{LIFTSTATUSTEXT[k.status] || k.status}</Bricka>
                ),
            },
          ]}
        />
      )}

      <h4>Senaste blippen</h4>
      {!pass.blippar?.length ? (
        <Tomt>Kortet har aldrig blippats.</Tomt>
      ) : (
        <Tabell
          rader={pass.blippar}
          maxhojd="24vh"
          kolumner={[
            { falt: 'tid', rubrik: 'Tid', visa: (b) => b.tid.slice(0, 16) },
            {
              falt: 'resultat', rubrik: 'Utfall',
              visa: (b) => <Bricka farg={RESULTATFARG[b.resultat]}>{RESULTATTEXT[b.resultat]}</Bricka>,
            },
            { falt: 'metod', rubrik: 'Metod' },
          ]}
        />
      )}
    </Lada>
  );
}

function Salj({ pass, stang, klar }) {
  const notis = useNotis();
  const artiklar = useHamta(() => api.hamta('/api/liftkort/artiklar'));
  const [artikel_id, sattArtikel] = useState('');
  const [betalsatt, sattBetalsatt] = useState('swish');
  const [sparar, sattSparar] = useState(false);
  const vald = (artiklar.data || []).find((a) => String(a.id) === String(artikel_id));

  const salj = async () => {
    sattSparar(true);
    try {
      await api.skapa(`/api/skipass/${pass.id}/liftkort`, { artikel_id, betalsatt });
      klar();
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSparar(false);
    }
  };

  return (
    <Lada
      titel={`Sälj liftkort på ${pass.kod}`}
      stang={stang}
      fot={
        <button className="primar" onClick={salj} disabled={!artikel_id || sparar}>
          {vald ? `Sälj för ${kronor(vald.pris_ore)}` : 'Sälj'}
        </button>
      }
    >
      {artiklar.laddar ? (
        <Vanta />
      ) : !artiklar.data?.length ? (
        <Tomt>Inga liftkortsartiklar i sortimentet. Lägg upp dem under Kassa.</Tomt>
      ) : (
        <>
          <Val
            etikett="Liftkort"
            varde={artikel_id}
            satt={sattArtikel}
            krav
            poster={artiklar.data.map((a) => ({ id: a.id, text: `${a.namn} – ${kronor(a.pris_ore)}` }))}
          />
          <Val
            etikett="Betalsätt"
            varde={betalsatt}
            satt={sattBetalsatt}
            tomtext={null}
            poster={[
              { varde: 'swish', text: 'Swish' },
              { varde: 'kort', text: 'Kort' },
              { varde: 'kontant', text: 'Kontant' },
              { varde: 'ej_betald', text: 'Betalas senare' },
            ]}
          />
          <p className="svag liten">
            Försäljningen blir en vanlig kassaorder och hamnar i bokföringen på liftkortskontot.
            Giltigheten läggs på kortet direkt och börjar gälla i dag.
          </p>
        </>
      )}
    </Lada>
  );
}
