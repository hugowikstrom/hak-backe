// Jouren: vem som svarar i telefon, och när.
//
// Schemat läggs i **bemanningen** – jour är en position i rutnätet som alla
// andra, och att lägga jouren är att boka någon på ett jourdygn där. Sidan
// här lägger alltså ingenting. Den svarar på "vem har jour nu" utan att
// någon behöver räkna rader, och den visar **hålen** – tiderna ingen har
// jour – innan natten hittar dem. Ett schema med en lucka ser likadant ut
// som ett utan, ända tills någon trycker på knappen.
//
// Kvar att ändra härifrån är det som är jourens eget och inte
// bemanningens: täckningsregeln och klubbens stående nummer.
import { useState } from 'react';
import { api } from '../api.js';
import { useJag } from '../app.jsx';
import { Bricka, Kort, Lada, Text, Tomt, useHamta, useNotis, Vanta } from '../delar/bitar.jsx';

const VECKODAG = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];
const dag = (v) => String(v || '').slice(0, 10);
const klocka = (v) => String(v || '').slice(11, 16);
const veckodag = (v) => VECKODAG[new Date(`${dag(v)}T12:00:00`).getDay()] || '';
const spann = (p) =>
  dag(p.fran) === dag(p.till)
    ? `${veckodag(p.fran)} ${dag(p.fran)} ${klocka(p.fran)}–${klocka(p.till)}`
    : `${veckodag(p.fran)} ${dag(p.fran)} ${klocka(p.fran)} – ${veckodag(p.till)} ${dag(p.till)} ${klocka(p.till)}`;

export function Jour() {
  const jag = useJag();
  const notis = useNotis();
  // Schemat ägs av anläggningsansvarig, eller den som fått uppdraget
  // `jouransvarig`. Behörigheten kommer färdigräknad från servern – roll,
  // uppdrag, kompetens och grupp är redan hoplagda där.
  const far = jag?.behorigheter?.includes('jour') ?? false;
  const { data, laddar, uppdatera } = useHamta(() => api.hamta('/api/jour'));
  const [reserv, sattReserv] = useState(false);
  const [tackning, sattTackning] = useState(false);

  if (laddar && !data) return <Vanta />;
  if (!data) return <Kort><Tomt>Jourschemat kunde inte hämtas.</Tomt></Kort>;

  const nu = data.nu;

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Jour</h1>
          <div className="undertext">
            Vem man ringer när något går sönder. Knappen i mobilappen visar det
            här schemat – den ringer aldrig själv, den visar numret.
          </div>
        </div>
        <div className="knapprad">
          {far && (
            <>
              <button onClick={() => sattTackning(true)}>Täckning</button>
              <button onClick={() => sattReserv(true)}>Reservnummer</button>
            </>
          )}
          <a className="knapp primar" href="/bemanning">Lägg schemat i bemanningen</a>
        </div>
      </div>

      <Kort titel="Just nu" undertext={nu.text}>
        {nu.ring ? (
          <div className="rad" style={{ gap: 16, alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 22, fontWeight: 700 }}>{nu.ring.namn}</div>
              <a href={`tel:${nu.ring.lank}`} className="num" style={{ fontSize: 18 }}>
                {nu.ring.nummer}
              </a>
            </div>
            <Bricka farg={nu.ring.kalla === 'reservnummer' ? 'varning' : 'ok'}>
              {nu.ring.kalla === 'reservnummer' ? 'reservnummer' : nu.ring.slag}
            </Bricka>
          </div>
        ) : (
          <Tomt>
            Ingen går att ringa just nu. Lägg in ett jourpass, eller ett
            reservnummer som gäller när schemat har en lucka.
          </Tomt>
        )}
        {!!nu.utan_nummer?.length && (
          <p className="varningstext">
            {nu.utan_nummer.map((p) => p.namn).join(', ')} står i schemat utan
            telefonnummer och går inte att ringa.
          </p>
        )}
      </Kort>

      {/* Vad jouren ska täcka, i ord. Utan den meningen går det inte att
          veta om ett tomt dygn i mars är ett fel eller meningen. */}
      <Kort titel="Vad jouren täcker">
        {data.regel ? (
          <p style={{ margin: 0 }}>
            <strong>Dygnet runt {datumord(data.regel.produktion_fran)} – {datumord(data.regel.produktion_till)}</strong>,
            medan snön läggs. Däremellan {data.regel.dagtid.replace('-', '–')}.
            {' '}Natten utanför produktionsperioden räknas inte som ett hål.
          </p>
        ) : (
          <Tomt>
            Ingen täckningsregel är satt. Då räknas all obemannad tid som ett
            hål i schemat – även nätter i mars när backen står stilla.
          </Tomt>
        )}
      </Kort>

      {!!data.luckor.length && (
        <Kort
          titel="Hål i schemat"
          undertext={
            data.regel
              ? 'Tider som skulle haft jour men saknar den. Reserven räknas inte – den backar upp någon som finns.'
              : 'Tider ingen har jour. Reserven räknas inte – den backar upp någon som finns.'
          }
        >
          {/* Hålen mitt i schemat är det man ska rätta. Den sista luckan
              löper till horisonten och betyder bara att inget mer är
              inlagt – den står som en mening, inte som 997 timmar. */}
          {data.luckor.some((l) => !l.slutet) ? (
            <table className="tabell">
              <thead><tr><th>Från</th><th>Till</th><th>Timmar</th></tr></thead>
              <tbody>
                {data.luckor.filter((l) => !l.slutet).map((l, i) => (
                  <tr key={i}>
                    <td>{veckodag(l.fran)} {dag(l.fran)} {klocka(l.fran)}</td>
                    <td>{veckodag(l.till)} {dag(l.till)} {klocka(l.till)}</td>
                    <td className="num">{String(l.timmar).replace('.', ',')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {data.luckor.filter((l) => l.slutet).map((l, i) => (
            <p key={`s${i}`} className="liten svag">
              Efter {veckodag(l.fran)} {dag(l.fran)} {klocka(l.fran)} är inget
              jourpass inlagt.
            </p>
          ))}
          {data.reserv ? (
            <p className="liten svag">
              Under hålen visar knappen reservnumret till {data.reserv.namn} ({data.reserv.telefon}),
              tydligt märkt som en lucka.
            </p>
          ) : (
            <p className="varningstext">
              Inget reservnummer är inlagt. Under hålen har knappen ingenting att visa.
            </p>
          )}
        </Kort>
      )}

      {!!data.krockar.length && (
        <Kort titel="Två jourer samtidigt" undertext="Oklart vem som faktiskt svarar. Rätta tiderna eller gör den ena till reserv.">
          <ul>
            {data.krockar.map((k, i) => (
              <li key={i}>{spann(k)}</li>
            ))}
          </ul>
        </Kort>
      )}

      <Kort
        titel="Schemat"
        undertext={`${dag(data.fran)} och sex veckor framåt. Ändras i bemanningen.`}
      >
        {data.pass.length === 0 ? (
          <Tomt>
            Inga jourdygn är inlagda. De läggs i bemanningen, på raden som
            heter Jour.
          </Tomt>
        ) : (
          <table className="tabell">
            <thead>
              <tr><th>När</th><th>Vem</th><th>Telefon</th></tr>
            </thead>
            <tbody>
              {data.pass.map((p) => {
                const pagar = p.fran <= nu.nu && nu.nu < p.till;
                return (
                  <tr key={p.id} className={pagar ? 'aktuell' : ''}>
                    <td>
                      {spann(p)} {pagar && <Bricka farg="ok">pågår</Bricka>}
                      {p.anteckning && <div className="liten svag">{p.anteckning}</div>}
                    </td>
                    <td>
                      {p.medlem_namn || (
                        /* Ett jourdygn ingen tagit. Rutan finns i rutnätet,
                           men ingen svarar – och då är det ett hål. */
                        <span className="varningstext">ingen bokad</span>
                      )}
                    </td>
                    <td className="num">
                      {p.medlem_telefon || <span className="varningstext">saknas</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Kort>

      {tackning && (
        <Tackningslada
          regel={data.regel}
          stang={() => sattTackning(false)}
          klar={() => { sattTackning(false); uppdatera(); }}
        />
      )}

      {reserv && (
        <Reservlada
          reserv={data.reserv}
          stang={() => sattReserv(false)}
          klar={() => { sattReserv(false); uppdatera(); }}
        />
      )}
    </>
  );
}

function Reservlada({ reserv, stang, klar }) {
  const notis = useNotis();
  const [namn, sattNamn] = useState(reserv?.namn || '');
  const [telefon, sattTelefon] = useState(reserv?.telefon || '');
  const [sparar, sattSparar] = useState(false);

  const spara = async () => {
    sattSparar(true);
    try {
      await api.spara('/api/jour/reserv', { namn: namn.trim() || null, telefon: telefon.trim() || null });
      notis('Reservnumret sparat', 'ok');
      klar();
    } catch (e) {
      notis(e.message, 'fel');
      sattSparar(false);
    }
  };

  return (
    <Lada
      titel="Reservnummer"
      stang={stang}
      fot={
        <>
          <button onClick={stang}>Avbryt</button>
          <button className="primar" onClick={spara} disabled={sparar}>Spara</button>
        </>
      }
    >
      <p className="liten svag">
        Numret knappen visar när schemat har en lucka. Det presenteras aldrig
        som jour – det står att ingen är schemalagd. Lämna fältet tomt för att
        ta bort det.
      </p>
      <Text etikett="Vem numret går till" varde={namn} satt={sattNamn} placeholder="Anläggningsansvarig" />
      <Text etikett="Telefon" varde={telefon} satt={sattTelefon} placeholder="070-123 45 67" />
    </Lada>
  );
}

/** "15 nov" – kort nog att stå mitt i en mening, tydligt nog att läsas. */
const MANAD = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
function datumord(datum) {
  if (!datum) return 'tills vidare';
  const [, m, d] = String(datum).split('-');
  return `${Number(d)} ${MANAD[Number(m) - 1] || ''}`.trim();
}

/**
 * Täckningsregeln.
 *
 * Den säger inte vem som går jouren utan när den ska gå. Skillnaden är vad
 * som gör "hål i schemat" läsbart: utan regeln är varje natt i mars ett hål,
 * och ett schema som alltid larmar är ett schema ingen läser.
 */
function Tackningslada({ regel, stang, klar }) {
  const notis = useNotis();
  const [form, sattForm] = useState({
    produktion_fran: regel?.produktion_fran || '',
    produktion_till: regel?.produktion_till || '',
    dagtid: regel?.dagtid || '08:00-20:00',
  });
  const [sparar, sattSparar] = useState(false);

  const spara = async () => {
    sattSparar(true);
    try {
      await api.spara('/api/jour/tackning', form);
      notis('Täckningen sparad', 'ok');
      klar();
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSparar(false);
    }
  };

  return (
    <Lada
      titel="Vad jouren täcker"
      stang={stang}
      fot={
        <>
          <button onClick={stang}>Avbryt</button>
          <button className="primar" onClick={spara} disabled={sparar}>
            {sparar ? 'Sparar …' : 'Spara'}
          </button>
        </>
      }
    >
      <p className="liten svag">
        Under produktionsperioden går snöläggningen om nätterna, och då måste
        någon gå att nå dygnet runt. Däremellan står backen stilla på natten,
        och jouren är en dagtidsfråga.
      </p>
      <Text
        etikett="Produktionsperioden börjar"
        typ="date"
        varde={form.produktion_fran}
        satt={(v) => sattForm({ ...form, produktion_fran: v })}
      />
      <Text
        etikett="Produktionsperioden slutar"
        typ="date"
        varde={form.produktion_till}
        satt={(v) => sattForm({ ...form, produktion_till: v })}
      />
      <Text
        etikett="Täckning däremellan"
        varde={form.dagtid}
        satt={(v) => sattForm({ ...form, dagtid: v })}
        placeholder="08:00-20:00"
      />
    </Lada>
  );
}
