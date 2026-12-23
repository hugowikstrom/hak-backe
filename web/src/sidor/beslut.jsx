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
import { useJag } from '../app.jsx';
import { Bricka, Falt, Kort, Nyckeltal, Text, Tomt, useHamta, useNotis, Val, Vanta } from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { idag } from '../nytta.js';

const STATUS = { oppet: 'Öppet', pagar: 'Pågår', klart: 'Klart', avskrivet: 'Avskrivet' };
const UTFALL = { bifall: 'Bifall', avslag: 'Avslag', bordlagt: 'Bordlagt', aterremiss: 'Återremiss' };

export function Beslut() {
  const jag = useJag();
  const notis = useNotis();
  const [visa, sattVisa] = useState('oppna');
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
    </>
  );
}
