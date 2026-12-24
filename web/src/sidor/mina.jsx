// Mina sidor: kvotläge, mina pass, mina insatser och otillgänglighet.
import { useState } from 'react';
import { api } from '../api.js';
import { Lank, useJag } from '../app.jsx';
import { Bricka, Kort, Matare, Nyckeltal, Text, Tomt, useHamta, useNotis, Vanta } from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { BOKNINGSSTATUS, fargen, idag, INSATSSLAG, KORTSTATUS, kortDatum, langDatum, namnet, PASSLAG, procent, ROLLNAMN, tal, UPPDRAGSNAMN } from '../nytta.js';

/**
 * Varför jag ser det jag ser.
 *
 * Finns för att svaret annars är omöjligt att få: en medlem som undrar
 * varför kassan dykt upp i menyn ska kunna läsa att hon lagts in i
 * Kioskvärdarna, inte behöva fråga någon.
 */
function Mittilltrade({ jag }) {
  const grupper = jag.grupper || [];
  const uppdrag = jag.uppdrag || [];
  if (!grupper.length && !uppdrag.length) return null;
  return (
    <Kort titel="Mitt tillträde" undertext="Vad som öppnar systemets delar för dig">
      <dl className="uppgifter" style={{ margin: 0 }}>
        <dt>Roll</dt>
        <dd>{ROLLNAMN[jag.roll] || jag.roll}</dd>
        {!!grupper.length && (
          <>
            <dt>Grupper</dt>
            <dd>
              <div className="brickrad">
                {grupper.map((g) => (
                  <Bricka key={g.nyckel} farg="info" title={g.roll_golv ? `Ger nivån ${ROLLNAMN[g.roll_golv]}` : undefined}>
                    {g.namn}
                  </Bricka>
                ))}
              </div>
            </dd>
          </>
        )}
        {!!uppdrag.length && (
          <>
            <dt>Uppdrag</dt>
            <dd>
              <div className="brickrad">
                {uppdrag.map((u) => (
                  <Bricka key={u.id} farg="lila">{UPPDRAGSNAMN[u.slag] || u.slag}</Bricka>
                ))}
              </div>
            </dd>
          </>
        )}
      </dl>
    </Kort>
  );
}

/**
 * Mina liftkort.
 *
 * Svarar på en enda fråga: gäller mitt kort, och till när? Ingen historik
 * över var jag blippat – en medlemssida ska inte vara ett rörelseregister
 * över den som läser den.
 */
function MittLiftkort() {
  const { data, laddar } = useHamta(() => api.hamta('/api/mitt/liftkort'));
  if (laddar || !data?.length) return null;
  const idag = new Date().toLocaleDateString('sv-SE');
  return (
    <Kort titel="Mina liftkort" undertext="Korten du har och vad som gäller på dem">
      {data.map((p) => {
        const giltiga = p.liftkort.filter((k) => k.status === 'giltigt' && k.giltig_till.slice(0, 10) >= idag);
        return (
          <div key={p.id} className="rad" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
            <div>
              <strong style={{ fontFamily: 'var(--mono)' }}>{p.kod}</strong>
              <div className="liten svag">
                {giltiga.length
                  ? giltiga
                      .map((k) =>
                        `${k.namn} till ${k.giltig_till.slice(0, 10)}` +
                        (k.klipp_kvar != null ? ` · ${k.klipp_kvar} klipp kvar` : '') +
                        (k.betalning === 'uppgiven' ? ' · betalningen är inte kvitterad' : '')
                      )
                      .join(' · ')
                  : 'Inget giltigt liftkort'}
              </div>
            </div>
            <Bricka farg={p.status === 'aktivt' ? (giltiga.length ? 'ok' : 'varning') : fargen(KORTSTATUS, p.status)}>
              {p.status === 'aktivt' ? (giltiga.length ? 'gäller' : 'tomt') : namnet(KORTSTATUS, p.status)}
            </Bricka>
          </div>
        );
      })}
    </Kort>
  );
}

export function Mina() {
  const jag = useJag();
  const notis = useNotis();
  const mina = useHamta(() => api.hamta('/api/bemanning/mina'));
  const [nyFran, sattNyFran] = useState(idag());
  const [nyTill, sattNyTill] = useState(idag());
  const [orsak, sattOrsak] = useState('');
  const [losen, sattLosen] = useState({ gammalt: '', nytt: '' });

  if (mina.laddar && !mina.data) return <Vanta />;
  const { lage, pass, insatser, otillganglighet, lediga } = mina.data;

  const gor = async (fn, meddelande) => {
    try {
      const r = await fn();
      mina.uppdatera();
      // Servern svarar ibland med en varning som är viktigare än kvittot:
      // att en otillgänglighet avbokade pass man redan stod på, till
      // exempel. Den ska inte tystas av ett "Sparat.".
      if (r?.varning) notis(r.varning, 'varning');
      else if (meddelande) notis(meddelande);
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  const kommande = pass.filter((p) => p.datum >= idag());
  const gangna = pass.filter((p) => p.datum < idag());

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Mina sidor</h1>
          <div className="undertext">{jag.namn} · {jag.anvandarnamn}</div>
        </div>
        <Lank till="/bemanning" className="knapp">Till schemat</Lank>
      </div>

      <div className="rutor bred">
        <MittLiftkort />
        <Mittilltrade jag={jag} />
        <Kort titel="Säsongens kvot">
          {lage.undantagen ? (
            <p className="svag">Du är undantagen från bemanningskvoten.</p>
          ) : (
            <>
              <div className="rad gap-16 hopp">
                <Nyckeltal etikett="Timmar totalt" varde={tal(lage.timmar)} enhet={`/ ${tal(lage.kvot)}`} />
                <Nyckeltal etikett="Utfört" varde={tal(lage.utfort)} enhet="h" />
                <Nyckeltal etikett="Planerat" varde={tal(lage.planerat)} enhet="h" />
                <Nyckeltal etikett="Kvar" varde={tal(lage.kvar)} enhet="h" farg={lage.kvar > 0 ? 'varning' : 'ok'} />
              </div>
              <div style={{ marginTop: 10 }}>
                <Matare andel={lage.andel} />
                <div className="rad-mellan liten svag" style={{ marginTop: 4 }}>
                  <span>{procent(lage.andel)} av kvoten uppfyllt</span>
                  <span>{lage.antal_pass} pass · {lage.natt} nattpass · {lage.helg} helgpass</span>
                </div>
              </div>
              {lage.kvar > 0 && (
                <div className="meddelande varning" style={{ marginTop: 10 }}>
                  Du har {tal(lage.kvar)} timmar kvar att boka. Nedan finns de pass du kan ta.
                </div>
              )}
            </>
          )}
        </Kort>

        <Kort titel="Pass du kan ta" undertext="Ett klick bokar dig" tat>
          <Tabell
            rader={lediga.slice(0, 40)}
            tomtext="Inga pass som du kan ta just nu."
            kolumner={[
              { falt: 'datum', rubrik: 'Datum', visa: (p) => <span className="num">{langDatum(p.datum)}</span> },
              { falt: 'start', rubrik: 'Tid', visa: (p) => <span className="num">{p.start}–{p.slut}</span> },
              { falt: 'position', rubrik: 'Position' },
              { falt: 'saknas', rubrik: 'Saknas', sifra: true, visa: (p) => <Bricka farg="fara">{p.saknas}</Bricka> },
              {
                falt: 'boka', rubrik: '', sortlos: true,
                visa: (p) => (
                  <button
                    className="liten primar"
                    onClick={() => gor(() => api.skapa(`/api/bemanning/pass/${p.id}/boka`, {}), 'Bokad.')}
                  >
                    Boka
                  </button>
                ),
              },
            ]}
          />
        </Kort>
      </div>

      <Kort titel="Mina kommande pass" tat>
        <Tabell
          rader={kommande}
          nyckel={(p) => `${p.datum}-${p.start}-${p.position}`}
          tomtext="Du har inga kommande pass bokade."
          kolumner={[
            { falt: 'datum', rubrik: 'Datum', visa: (p) => <span className="num">{langDatum(p.datum)}</span> },
            { falt: 'start', rubrik: 'Tid', visa: (p) => <span className="num">{p.start}–{p.slut}</span> },
            { falt: 'position', rubrik: 'Position', visa: (p) => <strong>{p.position}</strong> },
            { falt: 'status', rubrik: 'Status', visa: (p) => <Bricka farg={fargen(BOKNINGSSTATUS, p.status)}>{namnet(BOKNINGSSTATUS, p.status)}</Bricka> },
          ]}
        />
      </Kort>

      <div className="tva">
        <Kort titel="Mina insatser" undertext="Genomfört under säsongen" tat>
          <Tabell
            rader={insatser}
            tomtext="Inga registrerade insatser."
            maxhojd="40vh"
            kolumner={[
              { falt: 'datum', rubrik: 'Datum', visa: (i) => <span className="num">{kortDatum(i.datum)}</span> },
              { falt: 'timmar', rubrik: 'Timmar', sifra: true, visa: (i) => tal(i.timmar) },
              { falt: 'slag', rubrik: 'Slag', visa: (i) => INSATSSLAG[i.slag] || i.slag },
              { falt: 'beskrivning', rubrik: 'Beskrivning' },
            ]}
            fot={
              <>
                <td>Summa</td>
                <td className="sifra">{tal(insatser.reduce((a, b) => a + b.timmar, 0))}</td>
                <td colSpan={2} />
              </>
            }
          />
        </Kort>

        <div className="kolumn">
          <Kort titel="När jag inte kan" undertext="Automatplaneringen hoppar över dessa dagar">
            <div className="faltrad">
              <Text etikett="Från" typ="date" varde={nyFran} satt={sattNyFran} />
              <Text etikett="Till" typ="date" varde={nyTill} satt={sattNyTill} />
              <Text etikett="Orsak" varde={orsak} satt={sattOrsak} placeholder="t.ex. bortrest" />
              <button
                className="primar"
                onClick={() =>
                  gor(
                    () => api.skapa('/api/bemanning/otillganglighet', { fran: nyFran, till: nyTill, orsak }),
                    'Sparat. Du är markerad otillgänglig de dagarna.'
                  ).then(() => sattOrsak(''))
                }
              >
                Lägg till
              </button>
            </div>
            <div className="skiljare" />
            {otillganglighet.length ? (
              <ul className="lista">
                {otillganglighet.map((o) => (
                  <li key={o.id}>
                    <span className="vaxa num">
                      {o.fran} – {o.till} <span className="svag">{o.orsak || ''}</span>
                    </span>
                    <button className="liten fara" onClick={() => gor(() => api.tabort(`/api/bemanning/otillganglighet/${o.id}`), 'Borttaget.')}>
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <Tomt>Inga perioder registrerade.</Tomt>
            )}
          </Kort>

          <Kort titel="Byt lösenord">
            <div className="faltrad">
              <Text etikett="Nuvarande" typ="password" varde={losen.gammalt} satt={(v) => sattLosen((l) => ({ ...l, gammalt: v }))} />
              <Text etikett="Nytt" typ="password" varde={losen.nytt} satt={(v) => sattLosen((l) => ({ ...l, nytt: v }))} />
              <button
                disabled={!losen.gammalt || !losen.nytt}
                onClick={async () => {
                  try {
                    await api.skapa('/api/jag/losenord', losen);
                    notis('Lösenordet är bytt. Logga in igen.');
                    setTimeout(() => window.location.reload(), 900);
                  } catch (e) {
                    notis(e.message, 'fel');
                  }
                }}
              >
                Byt
              </button>
            </div>
          </Kort>
        </div>
      </div>

      {!!gangna.length && (
        <Kort titel="Tidigare pass" tat>
          <Tabell
            rader={gangna}
            nyckel={(p) => `${p.datum}-${p.start}-${p.position}`}
            maxhojd="30vh"
            kolumner={[
              { falt: 'datum', rubrik: 'Datum', visa: (p) => <span className="num">{langDatum(p.datum)}</span> },
              { falt: 'start', rubrik: 'Tid', visa: (p) => <span className="num">{p.start}–{p.slut}</span> },
              { falt: 'position', rubrik: 'Position' },
              { falt: 'status', rubrik: 'Status', visa: (p) => <Bricka farg={fargen(BOKNINGSSTATUS, p.status)}>{namnet(BOKNINGSSTATUS, p.status)}</Bricka> },
            ]}
          />
        </Kort>
      )}
    </>
  );
}
