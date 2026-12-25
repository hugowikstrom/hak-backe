// Besluten: vad föreningen har beslutat som inte är gjort.
//
// Det här är frågan ett protokoll i en fil inte kan svara på, och den enda
// fråga som avgör om styrelsearbetet fungerar. En klubb beslutar i oktober
// att byta lås i garaget, och i mars står det olåst för att ingen hade
// listan.
//
// Vyn är sorterad efter tid och inte efter möte. Ordföranden vill se "vad
// är försenat" före "vad beslutade vi i november".
import { useState } from 'react';
import { api } from '../api.js';
import { Bricka, Falt, Kort, Lada, Nyckeltal, Text, Tomt, useHamta, useNotis, Val, Vanta } from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';

const STATUS = { oppet: 'Öppet', pagar: 'Pågår', klart: 'Klart', avskrivet: 'Avskrivet' };
const STATUSFARG = { oppet: 'varning', pagar: 'info', klart: 'ok', avskrivet: '' };
const UTFALL = { bifall: 'Bifall', avslag: 'Avslag', bordlagt: 'Bordlagt', aterremiss: 'Återremiss' };

export function Beslut() {
  const notis = useNotis();
  const [visa, sattVisa] = useState('oppna');
  const [oppet, sattOppet] = useState(null);
  const { data, laddar, uppdatera } = useHamta(
    () => api.hamta(`/api/moten/beslut${visa === 'oppna' ? '' : `?status=${visa}`}`),
    [visa]
  );
  const medlemmar = useHamta(() => api.hamta('/api/medlemmar'));

  if (laddar && !data) return <Vanta />;
  if (!data) return <Tomt>Besluten gick inte att hämta.</Tomt>;

  const { beslut, far_skriva, bara_egna } = data;
  const forsenade = beslut.filter((b) => b.forsenat);
  const utanAnsvarig = beslut.filter((b) => !b.ansvarig_id);
  const utanDatum = beslut.filter((b) => b.ansvarig_id && !b.deadline);

  const spara = async (b, falt) => {
    try {
      await api.spara(`/api/moten/beslut/${b.id}`, falt);
      uppdatera();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Beslut</h1>
          <div className="undertext">
            {bara_egna ? 'Det du har fått ansvar för' : 'Vad som är beslutat och vad som är gjort'}
          </div>
        </div>
        <Val etikett="" varde={visa} satt={sattVisa} tomtext={null}
          poster={[
            { varde: 'oppna', text: 'Inte avslutade' },
            { varde: 'oppet', text: 'Öppna' },
            { varde: 'pagar', text: 'Pågår' },
            { varde: 'klart', text: 'Klara' },
            { varde: 'avskrivet', text: 'Avskrivna' },
          ]} />
      </div>

      {visa === 'oppna' && (
        <Kort tat>
          <div className="rad hopp gap-16">
            <Nyckeltal etikett="Inte avslutade" varde={beslut.length} />
            <Nyckeltal etikett="Försenade" varde={forsenade.length}
              farg={forsenade.length ? 'fara' : undefined} />
            {!bara_egna && (
              <>
                <Nyckeltal etikett="Utan ansvarig" varde={utanAnsvarig.length}
                  farg={utanAnsvarig.length ? 'varning' : undefined} />
                <Nyckeltal etikett="Utan slutdatum" varde={utanDatum.length} />
              </>
            )}
          </div>
          {/* Ett beslut utan ansvarig är inte en uppgift, det är en
              anteckning. Det är den vanligaste orsaken till att ingenting
              händer, och den syns inte förrän någon räknar. */}
          {!bara_egna && !!utanAnsvarig.length && (
            <div className="meddelande varning liten">
              {utanAnsvarig.length} beslut saknar ansvarig. Ingen av dem står i någons lista.
            </div>
          )}
        </Kort>
      )}

      <Kort tat>
        {beslut.length ? (
          <Tabell
            rader={beslut}
            kolumner={[
              {
                falt: 'deadline',
                rubrik: 'Klart senast',
                visa: (b) => (b.deadline
                  ? <span className={b.forsenat ? 'farotext' : undefined}>
                      {b.deadline}{b.forsenat && ' ⚠'}
                    </span>
                  : <span className="svagare">–</span>),
              },
              {
                falt: 'rubrik',
                rubrik: 'Beslut',
                visa: (b) => (
                  <>
                    <strong>{b.rubrik}</strong>
                    <div className="liten svag">
                      {b.paragraf} · {b.motestitel}
                      {b.utfall !== 'bifall' && ` · ${UTFALL[b.utfall]}`}
                    </div>
                    {b.uppfoljning && <div className="liten">{b.uppfoljning}</div>}
                  </>
                ),
              },
              {
                falt: 'ansvarig',
                rubrik: 'Ansvarig',
                visa: (b) => (far_skriva ? (
                  <select value={String(b.ansvarig_id || '')}
                    onChange={(e) => spara(b, { ansvarig_id: e.target.value || null })}>
                    <option value="">– ingen –</option>
                    {(medlemmar.data || []).map((m) => (
                      <option key={m.id} value={m.id}>{m.namn}</option>
                    ))}
                  </select>
                ) : (b.ansvarig || <span className="svagare">ingen</span>)),
              },
              {
                falt: 'status',
                rubrik: 'Läge',
                visa: (b) => (
                  <select value={b.status} onChange={(e) => spara(b, { status: e.target.value })}>
                    {Object.entries(STATUS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                  </select>
                ),
              },
              {
                falt: 'belopp',
                rubrik: 'Belopp',
                sifra: true,
                visa: (b) => b.belopp || <span className="svagare">–</span>,
              },
            ]}
            vidKlick={(b) => sattOppet(b)}
            standardsort={{ falt: 'deadline', riktning: 1 }}
          />
        ) : (
          <Tomt>
            {visa === 'oppna'
              ? (bara_egna ? 'Du har inga beslut att följa upp.' : 'Allt beslutat är avslutat.')
              : 'Inget att visa.'}
          </Tomt>
        )}
      </Kort>

      {oppet && (
        <Uppfoljning
          beslut={oppet}
          farSkriva={far_skriva}
          stang={() => sattOppet(null)}
          klar={() => { sattOppet(null); uppdatera(); }}
        />
      )}
    </>
  );
}

/**
 * Att följa upp ett beslut.
 *
 * Tabellen visar rubriken; beslutet är texten. Den som ska bocka av
 * "Inköp av pistmaskinsdäck" behöver se att det stod fyra däck och 42 000
 * kronor, annars bockas fel sak av. Och framför allt: *vad som gjordes*
 * går att skriva här. Rutten har tagit emot `uppfoljning` hela tiden, men
 * ingen ruta frågade efter det, och ett beslut som bara är "Klart" utan
 * ett ord om hur svarar inte på frågan nästa styrelse ställer.
 *
 * Slutdatumet och ansvaret sitter här av samma skäl: sidan räknar upp hur
 * många beslut som saknar dem, och en siffra man inte kan göra något åt
 * är en förebråelse och inte ett verktyg.
 */
function Uppfoljning({ beslut, farSkriva, stang, klar }) {
  const notis = useNotis();
  const medlemmar = useHamta(() => (farSkriva ? api.hamta('/api/medlemmar') : Promise.resolve([])));
  const [f, sattF] = useState({
    status: beslut.status,
    uppfoljning: beslut.uppfoljning || '',
    deadline: beslut.deadline || '',
    ansvarig_id: String(beslut.ansvarig_id || ''),
  });
  const [sparar, sattSparar] = useState(false);
  const satt = (k) => (v) => sattF((g) => ({ ...g, [k]: v }));

  const skicka = async () => {
    sattSparar(true);
    try {
      const kropp = { status: f.status, uppfoljning: f.uppfoljning || null };
      // Lydelsen rör vi aldrig här. Ansvar och slutdatum hör till den som
      // för protokollet, och servern säger ifrån – men vi ska inte ens
      // fråga om det vi vet att vi inte får.
      if (farSkriva) {
        kropp.deadline = f.deadline || null;
        kropp.ansvarig_id = f.ansvarig_id ? Number(f.ansvarig_id) : null;
      }
      const r = await api.spara(`/api/moten/beslut/${beslut.id}`, kropp);
      notis(r.varning || 'Uppföljningen är sparad', r.varning ? 'varning' : undefined);
      klar();
    } catch (e) {
      notis(e.message, 'fel');
    } finally {
      sattSparar(false);
    }
  };

  return (
    <Lada
      bred
      titel={`${beslut.paragraf || 'Beslut'} · ${beslut.rubrik}`}
      stang={stang}
      fot={
        <>
          <button className="tom" onClick={stang}>Avbryt</button>
          <span className="vaxa" />
          <button className="primar" disabled={sparar} onClick={skicka}>
            {sparar ? 'Sparar …' : 'Spara uppföljning'}
          </button>
        </>
      }
    >
      <div className="rad gap-8 hopp">
        <Bricka farg={STATUSFARG[beslut.status]}>{STATUS[beslut.status]}</Bricka>
        {beslut.utfall !== 'bifall' && <Bricka farg="varning">{UTFALL[beslut.utfall]}</Bricka>}
        {beslut.forsenat && <Bricka farg="fara">Försenat</Bricka>}
        <span className="liten svag">{beslut.motestitel}</span>
        {beslut.belopp && <Bricka>{beslut.belopp}</Bricka>}
      </div>

      {/* Beslutets lydelse, ordagrant. Läses, ändras inte. */}
      {beslut.text && (
        <blockquote className="beslutstext">{beslut.text}</blockquote>
      )}
      {beslut.rostning && <p className="liten svag">Röstning: {beslut.rostning}</p>}

      <Val
        etikett="Läge"
        varde={f.status}
        satt={satt('status')}
        tomtext={null}
        poster={Object.entries(STATUS).map(([varde, text]) => ({ varde, text }))}
      />
      <Falt etikett="Vad som gjordes">
        <textarea
          rows={3}
          value={f.uppfoljning}
          onChange={(e) => satt('uppfoljning')(e.target.value)}
          placeholder="Däcken är monterade och fakturan bokförd."
        />
      </Falt>
      {farSkriva && (
        <div className="faltrad">
          <Val
            etikett="Ansvarig"
            varde={f.ansvarig_id}
            satt={satt('ansvarig_id')}
            tomtext="– ingen –"
            poster={(medlemmar.data || []).map((m) => ({ varde: String(m.id), text: m.namn }))}
          />
          <Text etikett="Klart senast" typ="date" varde={f.deadline} satt={satt('deadline')} />
        </div>
      )}
      {!farSkriva && (
        <p className="liten svag">
          Ansvar och slutdatum sätts av sekreteraren eller ordföranden. Behöver datumet
          flyttas – säg till, så ändras det i protokollet.
        </p>
      )}
    </Lada>
  );
}
