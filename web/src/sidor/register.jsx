// Register: medlemmar, utrustning, områden, positioner och säsonger.
import { useState } from 'react';
import { api } from '../api.js';
import { useJag } from '../app.jsx';
import { Bricka, Flikar, Kort, Lada, Ruta, Text, Tomt, useHamta, useNotis, Val, Vanta } from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { ARENDESTATUS, minstRoll, namnet, ROLLNAMN, tal, UTRUSTNINGSTYP } from '../nytta.js';

export function Register() {
  const [flik, sattFlik] = useState('medlemmar');
  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Register</h1>
          <div className="undertext">Grunddata för hela anläggningen</div>
        </div>
      </div>
      <Flikar
        flikar={[
          { nyckel: 'medlemmar', text: 'Medlemmar' },
          { nyckel: 'utrustning', text: 'Utrustning' },
          { nyckel: 'omraden', text: 'Områden' },
          { nyckel: 'backen', text: 'Positioner i backen' },
          { nyckel: 'positioner', text: 'Funktioner' },
          { nyckel: 'sasonger', text: 'Säsonger' },
        ]}
        aktiv={flik}
        satt={sattFlik}
      />
      {flik === 'medlemmar' && <Medlemmar />}
      {flik === 'backen' && <Backpositioner />}
      {flik === 'utrustning' && <Utrustning />}
      {flik === 'omraden' && <Omraden />}
      {flik === 'positioner' && <Positioner />}
      {flik === 'sasonger' && <Sasonger />}
    </>
  );
}

const fel = (notis) => (e) => notis(e.message, 'fel');

function Medlemmar() {
  const jag = useJag();
  const notis = useNotis();
  const medlemmar = useHamta(() => api.hamta('/api/medlemmar'));
  const positioner = useHamta(() => api.hamta('/api/positioner'));
  const [vald, sattVald] = useState(null);

  if (medlemmar.laddar && !medlemmar.data) return <Vanta />;

  const spara = (m, data) =>
    api.spara(`/api/medlemmar/${m.id}`, data).then(medlemmar.uppdatera).catch(fel(notis));

  return (
    <>
      <Kort
        titel={`Medlemmar (${(medlemmar.data || []).filter((m) => m.aktiv).length} aktiva)`}
        undertext="Ändra direkt i tabellen. Kvot 0 betyder undantagen från bemanningsplikt."
        verktyg={<button className="primar liten" onClick={() => sattVald({ ny: true })}>Ny medlem</button>}
        tat
      >
        <Tabell
          rader={medlemmar.data || []}
          maxhojd="62vh"
          vidKlick={(m) => sattVald(m)}
          kolumner={[
            { falt: 'namn', rubrik: 'Namn', redigera: { spara: (m, v) => spara(m, { namn: v }) } },
            { falt: 'anvandarnamn', rubrik: 'Inloggning' },
            { falt: 'epost', rubrik: 'E-post', redigera: { spara: (m, v) => spara(m, { epost: v }) } },
            { falt: 'telefon', rubrik: 'Telefon', redigera: { spara: (m, v) => spara(m, { telefon: v }) } },
            {
              falt: 'roll', rubrik: 'Roll',
              // Alla roller står i listan, så att raden visar vad medlemmen
              // faktiskt är. Förut saknades rollerna över ens egen, och en
              // administratör stod då som "Medlem" för en backansvarig.
              // Servern nekar det man inte får sätta.
              redigera: {
                typ: 'val',
                poster: Object.entries(ROLLNAMN).map(([v, t]) => ({ varde: v, text: t })),
                spara: (m, v) => spara(m, { roll: v }),
              },
            },
            {
              falt: 'kvot_timmar', rubrik: 'Kvot h', sifra: true,
              redigera: { typ: 'number', steg: '1', spara: (m, v) => spara(m, { kvot_timmar: v === '' ? null : v }) },
            },
            {
              falt: 'kompetens', rubrik: 'Kompetens',
              visa: (m) =>
                m.kompetens.length ? (
                  <span className="rad" style={{ gap: 3, flexWrap: 'wrap' }}>
                    {m.kompetens.map((k) => (
                      <span className="chip" key={k}>
                        {(positioner.data || []).find((p) => p.nyckel === k)?.kortnamn || k}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="svagare">alla</span>
                ),
            },
            {
              falt: 'aktiv', rubrik: 'Aktiv',
              visa: (m) => (
                <input
                  type="checkbox"
                  checked={m.aktiv}
                  onChange={(e) => spara(m, { aktiv: e.target.checked })}
                />
              ),
            },
          ]}
        />
      </Kort>

      {vald && (
        <MedlemLada
          medlem={vald}
          positioner={positioner.data || []}
          jag={jag}
          stang={() => sattVald(null)}
          klar={() => { sattVald(null); medlemmar.uppdatera(); notis('Sparat.'); }}
        />
      )}
    </>
  );
}

function MedlemLada({ medlem, positioner, jag, stang, klar }) {
  const notis = useNotis();
  const [f, sattF] = useState({
    anvandarnamn: medlem.anvandarnamn || '',
    namn: medlem.namn || '',
    epost: medlem.epost || '',
    telefon: medlem.telefon || '',
    roll: medlem.roll || 'medlem',
    kvot_timmar: medlem.kvot_timmar ?? '',
    aktiv: medlem.aktiv === undefined ? true : medlem.aktiv,
    losenord: '',
    anteckning: medlem.anteckning || '',
  });
  const [kompetens, sattKompetens] = useState(medlem.kompetens || []);
  const satt = (k) => (v) => sattF((g) => ({ ...g, [k]: v }));

  const skicka = async () => {
    const kropp = {
      ...f,
      kvot_timmar: f.kvot_timmar === '' ? null : Number(f.kvot_timmar),
      kompetens,
      losenord: f.losenord || undefined,
    };
    try {
      if (medlem.ny) await api.skapa('/api/medlemmar', { ...kropp, losenord: f.losenord || 'hak' });
      else await api.spara(`/api/medlemmar/${medlem.id}`, kropp);
      klar();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  return (
    <Lada
      titel={medlem.ny ? 'Ny medlem' : medlem.namn}
      stang={stang}
      fot={
        <>
          <button onClick={stang}>Avbryt</button>
          <button className="primar" disabled={!f.namn.trim() || !f.anvandarnamn.trim()} onClick={skicka}>Spara</button>
        </>
      }
    >
      <div className="faltrad">
        <Text etikett="Namn" krav varde={f.namn} satt={satt('namn')} />
        <Text etikett="Inloggning" krav varde={f.anvandarnamn} satt={satt('anvandarnamn')} disabled={!medlem.ny} />
        <Text etikett="E-post" typ="email" varde={f.epost} satt={satt('epost')} />
        <Text etikett="Telefon" varde={f.telefon} satt={satt('telefon')} />
      </div>
      <div className="faltrad">
        <Val
          etikett="Roll" varde={f.roll} satt={satt('roll')} tomtext={null}
          poster={Object.entries(ROLLNAMN).filter(([v]) => minstRoll(jag, v) || v === medlem.roll).map(([v, t]) => ({ varde: v, text: t }))}
        />
        <Text etikett="Egen kvot (timmar)" typ="number" varde={f.kvot_timmar} satt={satt('kvot_timmar')} placeholder="säsongens kvot" />
        <Text etikett={medlem.ny ? 'Lösenord' : 'Nytt lösenord'} varde={f.losenord} satt={satt('losenord')} placeholder={medlem.ny ? 'hak' : 'lämna tomt'} />
      </div>
      <Ruta etikett="Aktiv medlem" pa={f.aktiv} satt={satt('aktiv')} />
      {/* Kompetensen är inte bara en bemanningsnotering: `fik` och
          `uthyrning` ger kassan, uthyrningen och liftkorten. Rubriken
          sade bara "vilka positioner medlemmen kan bemanna", och den som
          kryssade i Fiket delade ut kassabehörighet utan att veta om det.
          Nu står det på knappen, och vad som är valt sammanfattas under. */}
      <div>
        <h4>Kompetens – vilka positioner medlemmen kan bemanna</h4>
        <p className="liten svag">
          Inget valt betyder att medlemmen kan bemanna alla positioner. Några positioner öppnar
          också delar av systemet – det står på knappen.
        </p>
        <div className="knapprad">
          {positioner.map((p) => (
            <button
              key={p.id}
              className={kompetens.includes(p.nyckel) ? 'primar liten' : 'liten'}
              title={p.ger?.length
                ? `Ger också: ${p.ger.map((g) => g.namn).join(', ')}`
                : 'Bara bemanning'}
              onClick={() =>
                sattKompetens((k) => (k.includes(p.nyckel) ? k.filter((x) => x !== p.nyckel) : [...k, p.nyckel]))
              }
            >
              {p.namn}
              {!!p.ger?.length && <span className="nyckelmark" aria-label="öppnar även behörigheter"> 🔑</span>}
            </button>
          ))}
        </div>
        <Kompetensfoljd positioner={positioner} valda={kompetens} />
      </div>
      <Text etikett="Anteckning" varde={f.anteckning} satt={satt('anteckning')} />
    </Lada>
  );
}

/**
 * Vad de valda kompetenserna ger, i klartext.
 *
 * Står under knapparna och inte i en tooltip: följden av ett val ska
 * synas utan att man letar efter den.
 */
function Kompetensfoljd({ positioner, valda }) {
  const ger = [...new Map(
    positioner
      .filter((p) => valda.includes(p.nyckel))
      .flatMap((p) => p.ger || [])
      .map((g) => [g.nyckel, g])
  ).values()];
  if (!ger.length) return null;
  return (
    <div className="meddelande varning liten">
      Det här öppnar också: {ger.map((g) => g.namn).join(', ')}. Vill du bara notera vem som kan
      stå var utan att ge tillträde, lämna de positionerna okryssade – bemanningen fungerar ändå.
    </div>
  );
}

function Utrustning() {
  const notis = useNotis();
  const utrustning = useHamta(() => api.hamta('/api/utrustning'));
  const omraden = useHamta(() => api.hamta('/api/omraden'));
  const [ny, sattNy] = useState(null);

  if (utrustning.laddar && !utrustning.data) return <Vanta />;
  const spara = (u, data) =>
    api.spara(`/api/utrustning/${u.id}`, data).then(utrustning.uppdatera).catch(fel(notis));

  return (
    <>
      <Kort
        titel={`Utrustning (${(utrustning.data || []).length})`}
        undertext="Lansar, fläktar, pumpar, liftar och maskiner"
        verktyg={<button className="primar liten" onClick={() => sattNy({})}>Ny utrustning</button>}
        tat
      >
        <Tabell
          rader={utrustning.data || []}
          maxhojd="62vh"
          kolumner={[
            { falt: 'namn', rubrik: 'Namn', redigera: { spara: (u, v) => spara(u, { namn: v }) } },
            {
              falt: 'typ', rubrik: 'Typ',
              redigera: {
                typ: 'val',
                poster: Object.entries(UTRUSTNINGSTYP).map(([v, t]) => ({ varde: v, text: t })),
                spara: (u, v) => spara(u, { typ: v }),
              },
            },
            {
              falt: 'omrade_id', rubrik: 'Område',
              redigera: {
                typ: 'val',
                poster: [{ varde: '', text: '–' }, ...(omraden.data || []).map((o) => ({ varde: o.id, text: o.namn }))],
                spara: (u, v) => spara(u, { omrade_id: v === '' ? null : v }),
              },
            },
            { falt: 'placering', rubrik: 'Placering', redigera: { spara: (u, v) => spara(u, { placering: v }) } },
            {
              falt: 'tillverkare', rubrik: 'Tillverkare',
              redigera: { spara: (u, v) => spara(u, { tillverkare: v }) },
            },
            { falt: 'modell', rubrik: 'Modell', redigera: { spara: (u, v) => spara(u, { modell: v }) } },
            {
              falt: 'serienummer', rubrik: 'Serienr',
              redigera: { spara: (u, v) => spara(u, { serienummer: v }) },
            },
            {
              falt: 'drifttimmar', rubrik: 'Drifttim', sifra: true,
              redigera: { typ: 'number', spara: (u, v) => spara(u, { drifttimmar: v }) },
            },
            {
              falt: 'munstycken', rubrik: 'Munstycken', sifra: true,
              redigera: { typ: 'number', spara: (u, v) => spara(u, { munstycken: v === '' ? null : v }) },
            },
            {
              falt: 'status', rubrik: 'Status',
              redigera: {
                typ: 'val',
                poster: [
                  { varde: 'drift', text: 'Drift' },
                  { varde: 'service', text: 'Service' },
                  { varde: 'ur_drift', text: 'Ur drift' },
                ],
                spara: (u, v) => spara(u, { status: v }),
              },
            },
            {
              falt: 'aktiv', rubrik: 'Aktiv',
              visa: (u) => (
                <input type="checkbox" checked={!!u.aktiv} onChange={(e) => spara(u, { aktiv: e.target.checked })} />
              ),
            },
          ]}
        />
      </Kort>

      {ny && (
        <EnkelLada
          titel="Ny utrustning"
          falt={[
            { nyckel: 'namn', etikett: 'Namn', krav: true },
            { nyckel: 'typ', etikett: 'Typ', val: Object.entries(UTRUSTNINGSTYP).map(([v, t]) => ({ varde: v, text: t })), standard: 'lans' },
            { nyckel: 'omrade_id', etikett: 'Område', val: (omraden.data || []).map((o) => ({ varde: o.id, text: o.namn })) },
            { nyckel: 'placering', etikett: 'Placering' },
            { nyckel: 'munstycken', etikett: 'Munstycken', typ: 'number' },
          ]}
          stang={() => sattNy(null)}
          skicka={(k) => api.skapa('/api/utrustning', k)}
          klar={() => { sattNy(null); utrustning.uppdatera(); notis('Sparat.'); }}
        />
      )}
    </>
  );
}

function Omraden() {
  const notis = useNotis();
  const omraden = useHamta(() => api.hamta('/api/omraden'));
  const [ny, sattNy] = useState(null);
  if (omraden.laddar && !omraden.data) return <Vanta />;
  const spara = (o, data) => api.spara(`/api/omraden/${o.id}`, data).then(omraden.uppdatera).catch(fel(notis));
  return (
    <>
      <Kort
        titel="Områden"
        undertext="Backar, liftar och byggnader. Checklistor kan knytas till ett område."
        verktyg={<button className="primar liten" onClick={() => sattNy({})}>Nytt område</button>}
        tat
      >
        <Tabell
          rader={omraden.data || []}
          kolumner={[
            { falt: 'namn', rubrik: 'Namn', redigera: { spara: (o, v) => spara(o, { namn: v }) } },
            {
              falt: 'slag', rubrik: 'Slag',
              redigera: {
                typ: 'val',
                poster: [
                  { varde: 'backe', text: 'Backe' }, { varde: 'lift', text: 'Lift' },
                  { varde: 'byggnad', text: 'Byggnad' }, { varde: 'ovrigt', text: 'Övrigt' },
                ],
                spara: (o, v) => spara(o, { slag: v }),
              },
            },
            { falt: 'ordning', rubrik: 'Ordning', sifra: true, redigera: { typ: 'number', spara: (o, v) => spara(o, { ordning: v }) } },
            {
              falt: 'aktiv', rubrik: 'Aktiv',
              visa: (o) => <input type="checkbox" checked={!!o.aktiv} onChange={(e) => spara(o, { aktiv: e.target.checked })} />,
            },
          ]}
        />
      </Kort>
      {ny && (
        <EnkelLada
          titel="Nytt område"
          falt={[
            { nyckel: 'namn', etikett: 'Namn', krav: true },
            {
              nyckel: 'slag', etikett: 'Slag', standard: 'backe',
              val: [
                { varde: 'backe', text: 'Backe' }, { varde: 'lift', text: 'Lift' },
                { varde: 'byggnad', text: 'Byggnad' }, { varde: 'ovrigt', text: 'Övrigt' },
              ],
            },
            { nyckel: 'ordning', etikett: 'Ordning', typ: 'number' },
          ]}
          stang={() => sattNy(null)}
          skicka={(k) => api.skapa('/api/omraden', k)}
          klar={() => { sattNy(null); omraden.uppdatera(); notis('Sparat.'); }}
        />
      )}
    </>
  );
}

/**
 * Positionerna i backen, och vilken maskin som står på var och en.
 *
 * Skillnaden mellan plats och maskin är hela poängen: vattenuttaget sitter
 * på platsen, munstycket på kanonen. Därför byts maskinen här i en egen
 * kolumn, och bytet hamnar i historiken.
 */
function Backpositioner() {
  const notis = useNotis();
  const data = useHamta(() => api.hamta('/api/platser'));
  const omraden = useHamta(() => api.hamta('/api/omraden'));
  const [ny, sattNy] = useState(false);
  const [historik, sattHistorik] = useState(null);

  if (data.laddar && !data.data) return <Vanta />;
  const { platser, olacerade, slagnamn } = data.data;

  const spara = (p, d) =>
    api.spara(`/api/platser/${p.id}`, d).then(data.uppdatera).catch((e) => notis(e.message, 'fel'));

  const stallUpp = async (p, utrustning_id) => {
    try {
      const r = await api.skapa(`/api/platser/${p.id}/maskin`, {
        utrustning_id: utrustning_id === '' ? null : Number(utrustning_id),
      });
      data.uppdatera();
      if (r.varning) notis(r.varning, 'info');
      else if (r.avflyttade?.length) notis('Den förra maskinen är avflyttad och ligger i historiken', 'ok');
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  // Maskiner som går att ställa på en plats: de som står lediga, plus den
  // som redan står där.
  const valbara = (p) =>
    [
      { varde: '', text: '– tom –' },
      ...(p.utrustning_id ? [{ varde: String(p.utrustning_id), text: p.maskin }] : []),
      ...olacerade.map((u) => ({ varde: String(u.id), text: u.namn })),
    ];

  return (
    <>
      <Kort
        titel={`Positioner i backen (${platser.length})`}
        undertext="Platsen är fast – vattenuttag, el och slangdragning hör till den. Maskinen som står där byts."
        verktyg={<button className="primar" onClick={() => sattNy(true)}>Ny position</button>}
      >
        <Tabell
          rader={platser}
          tomtext="Inga positioner upplagda."
          kolumner={[
            { falt: 'namn', rubrik: 'Position', redigera: { spara: (p, v) => spara(p, { namn: v }) } },
            {
              falt: 'slag', rubrik: 'För',
              visa: (p) => slagnamn[p.slag] || p.slag,
              redigera: {
                typ: 'val',
                varde: (p) => p.slag,
                poster: Object.entries(slagnamn).map(([varde, text]) => ({ varde, text })),
                spara: (p, v) => spara(p, { slag: v }),
              },
            },
            { falt: 'omrade', rubrik: 'Område' },
            { falt: 'placering', rubrik: 'Placering', redigera: { spara: (p, v) => spara(p, { placering: v }) } },
            { falt: 'vattenuttag', rubrik: 'Vattenuttag', redigera: { spara: (p, v) => spara(p, { vattenuttag: v }) } },
            { falt: 'elanslutning', rubrik: 'El', redigera: { spara: (p, v) => spara(p, { elanslutning: v }) } },
            {
              falt: 'maskin',
              rubrik: 'Maskin som står här',
              visa: (p) =>
                p.tom ? <span className="svag">tom</span> : (
                  <>
                    {p.maskin}
                    {p.maskin_modell && <span className="liten svag"> {p.maskin_modell}</span>}
                    {p.maskin_status === 'ur_drift' && <Bricka farg="fara">ur drift</Bricka>}
                  </>
                ),
              redigera: {
                // Cellen visar maskinens namn men väljer på id.
                typ: 'val',
                varde: (p) => (p.utrustning_id ? String(p.utrustning_id) : ''),
                poster: valbara,
                spara: (p, v) => stallUpp(p, v),
              },
            },
            {
              falt: 'aktiv', rubrik: 'Aktiv',
              visa: (p) => <Ruta pa={!!p.aktiv} satt={(v) => spara(p, { aktiv: v })} etikett={`Aktiv ${p.namn}`} />,
            },
            {
              // Egen knapp: raden är full av redigerbara celler, och ett
              // klick i en sådan ska sätta markören – inte öppna en ruta.
              falt: 'historik',
              rubrik: '',
              sortlos: true,
              visa: (p) => (
                <button className="tom" onClick={() => sattHistorik(p)}>
                  Historik
                </button>
              ),
            },
          ]}
        />
      </Kort>

      {!!olacerade.length && (
        <Kort titel={`Maskiner utan plats (${olacerade.length})`} undertext="Står i förrådet, på verkstaden eller i reserv." tat>
          <div className="brickrad">
            {olacerade.map((u) => (
              <span key={u.id} className="periodbricka">
                {u.namn}
                {u.modell ? ` · ${u.modell}` : u.tillverkare ? ` · ${u.tillverkare}` : ''}
              </span>
            ))}
          </div>
        </Kort>
      )}

      {ny && (
        <Lada titel="Ny position i backen" stang={() => sattNy(false)}>
          <NyBackposition
            omraden={omraden.data || []}
            slagnamn={slagnamn}
            klar={() => {
              sattNy(false);
              data.uppdatera();
              notis('Positionen är upplagd', 'ok');
            }}
          />
        </Lada>
      )}

      {historik && (
        <Lada titel={historik.namn} stang={() => sattHistorik(null)} bred>
          <Platshistorik plats={historik} />
        </Lada>
      )}
    </>
  );
}

function NyBackposition({ omraden, slagnamn, klar }) {
  const notis = useNotis();
  const [f, sattF] = useState({ namn: '', nummer: '', slag: 'lans', omrade_id: '', placering: '', vattenuttag: '', elanslutning: '' });
  const satt = (n) => (v) => sattF((x) => ({ ...x, [n]: v }));
  return (
    <>
      <div className="rad" style={{ alignItems: 'flex-end' }}>
        <Text etikett="Namn" varde={f.namn} satt={satt('namn')} krav placeholder="Lans 13" />
        <Text etikett="Nummer" typ="number" varde={f.nummer} satt={satt('nummer')} />
        <Val
          etikett="För"
          varde={f.slag}
          satt={satt('slag')}
          tomtext={null}
          poster={Object.entries(slagnamn).map(([varde, text]) => ({ varde, text }))}
        />
      </div>
      <div className="rad" style={{ alignItems: 'flex-end' }}>
        <Val
          etikett="Område"
          varde={f.omrade_id}
          satt={satt('omrade_id')}
          poster={omraden.map((o) => ({ varde: String(o.id), text: o.namn }))}
        />
        <Text etikett="Placering" varde={f.placering} satt={satt('placering')} placeholder="Stora backen, 480 m från toppen" />
      </div>
      <div className="rad" style={{ alignItems: 'flex-end' }}>
        <Text etikett="Vattenuttag" varde={f.vattenuttag} satt={satt('vattenuttag')} placeholder="V13" />
        <Text etikett="Elanslutning" varde={f.elanslutning} satt={satt('elanslutning')} placeholder="E13" />
      </div>
      <div className="knapprad">
        <button
          className="primar"
          disabled={!f.namn.trim()}
          onClick={async () => {
            try {
              await api.skapa('/api/platser', {
                ...f,
                nummer: f.nummer ? Number(f.nummer) : null,
                omrade_id: f.omrade_id ? Number(f.omrade_id) : null,
              });
              klar();
            } catch (e) {
              notis(e.message, 'fel');
            }
          }}
        >
          Spara
        </button>
      </div>
    </>
  );
}

/** Vad som stått på platsen, och vilka fel som hör till platsen respektive maskinen. */
function Platshistorik({ plats }) {
  const h = useHamta(() => api.hamta(`/api/platser/${plats.id}`));
  if (h.laddar && !h.data) return <Vanta />;
  const { maskin, historik, arenden_plats, arenden_maskin } = h.data;

  return (
    <>
      <dl className="uppgifter">
        <dt>Står här nu</dt><dd>{maskin ? `${maskin.namn}${maskin.modell ? ` · ${maskin.modell}` : ''}` : 'tom'}</dd>
        <dt>Placering</dt><dd>{plats.placering || '–'}</dd>
        <dt>Vattenuttag</dt><dd>{plats.vattenuttag || '–'}</dd>
        <dt>El</dt><dd>{plats.elanslutning || '–'}</dd>
      </dl>

      <Kort titel="Vad som stått här" tat>
        <Tabell
          rader={historik}
          tomtext="Ingen maskin har stått här ännu."
          kolumner={[
            { falt: 'maskin', rubrik: 'Maskin' },
            { falt: 'fran', rubrik: 'Från', visa: (r) => r.fran.slice(0, 10) },
            { falt: 'till', rubrik: 'Till', visa: (r) => (r.till ? r.till.slice(0, 10) : 'står kvar') },
            { falt: 'av', rubrik: 'Av', visa: (r) => r.av || '–' },
          ]}
        />
      </Kort>

      <Kort
        titel={`Fel på platsen (${arenden_plats.length})`}
        undertext="Vattenuttag, slang, el – sådant som stannar här när kanonen byts."
        tat
      >
        {arenden_plats.length === 0 ? (
          <span className="liten svag">Inga.</span>
        ) : (
          arenden_plats.map((a) => (
            <div key={a.id} className="liten">
              <strong>#{a.id}</strong> {a.titel} <span className="svag">· {namnet(ARENDESTATUS, a.status)}</span>
            </div>
          ))
        )}
      </Kort>

      <Kort
        titel={`Fel på maskinen som står här (${arenden_maskin.length})`}
        undertext="Följer med maskinen om den flyttas."
        tat
      >
        {arenden_maskin.length === 0 ? (
          <span className="liten svag">Inga.</span>
        ) : (
          arenden_maskin.map((a) => (
            <div key={a.id} className="liten">
              <strong>#{a.id}</strong> {a.titel} <span className="svag">· {namnet(ARENDESTATUS, a.status)}</span>
            </div>
          ))
        )}
      </Kort>
    </>
  );
}

function Positioner() {
  const notis = useNotis();
  const positioner = useHamta(() => api.hamta('/api/positioner'));
  const [ny, sattNy] = useState(null);
  if (positioner.laddar && !positioner.data) return <Vanta />;
  const spara = (p, data) => api.spara(`/api/positioner/${p.id}`, data).then(positioner.uppdatera).catch(fel(notis));
  return (
    <>
      <Kort
        titel="Positioner"
        undertext="Raderna i bemanningsschemat: fik, uthyrning, backansvarig, bandet och så vidare."
        verktyg={<button className="primar liten" onClick={() => sattNy({})}>Ny position</button>}
        tat
      >
        <Tabell
          rader={positioner.data || []}
          kolumner={[
            { falt: 'namn', rubrik: 'Namn', redigera: { spara: (p, v) => spara(p, { namn: v }) } },
            { falt: 'nyckel', rubrik: 'Nyckel' },
            { falt: 'kortnamn', rubrik: 'Kort', redigera: { spara: (p, v) => spara(p, { kortnamn: v }) } },
            {
              falt: 'farg', rubrik: 'Färg',
              visa: (p) => (
                <span className="rad">
                  <span className="prick" style={{ background: p.farg }} />
                  <span className="num liten">{p.farg}</span>
                </span>
              ),
            },
            {
              falt: 'kravs_roll', rubrik: 'Kräver roll',
              redigera: {
                typ: 'val',
                poster: [{ varde: '', text: '–' }, ...Object.entries(ROLLNAMN).map(([v, t]) => ({ varde: v, text: t }))],
                spara: (p, v) => spara(p, { kravs_roll: v || null }),
              },
            },
            { falt: 'ordning', rubrik: 'Ordning', sifra: true, redigera: { typ: 'number', spara: (p, v) => spara(p, { ordning: v }) } },
            {
              falt: 'aktiv', rubrik: 'Aktiv',
              visa: (p) => <input type="checkbox" checked={!!p.aktiv} onChange={(e) => spara(p, { aktiv: e.target.checked })} />,
            },
          ]}
        />
      </Kort>
      {ny && (
        <EnkelLada
          titel="Ny position"
          falt={[
            { nyckel: 'namn', etikett: 'Namn', krav: true },
            { nyckel: 'nyckel', etikett: 'Nyckel (små bokstäver)', krav: true },
            { nyckel: 'kortnamn', etikett: 'Kortnamn' },
            { nyckel: 'farg', etikett: 'Färg', standard: '#7aa2d0' },
            { nyckel: 'ordning', etikett: 'Ordning', typ: 'number' },
            {
              nyckel: 'kravs_roll', etikett: 'Kräver roll',
              val: Object.entries(ROLLNAMN).map(([v, t]) => ({ varde: v, text: t })),
            },
          ]}
          stang={() => sattNy(null)}
          skicka={(k) => api.skapa('/api/positioner', k)}
          klar={() => { sattNy(null); positioner.uppdatera(); notis('Sparat.'); }}
        />
      )}
    </>
  );
}

function Sasonger() {
  const jag = useJag();
  const notis = useNotis();
  const sasonger = useHamta(() => api.hamta('/api/sasonger'));
  const [ny, sattNy] = useState(null);
  const far = minstRoll(jag, 'anlaggningsansvarig');
  if (sasonger.laddar && !sasonger.data) return <Vanta />;
  const spara = (s, data) => api.spara(`/api/sasonger/${s.id}`, data).then(sasonger.uppdatera).catch(fel(notis));
  return (
    <>
      <Kort
        titel="Säsonger"
        undertext="Kvoten gäller per säsong. Egen kvot på en medlem går före."
        verktyg={far && <button className="primar liten" onClick={() => sattNy({})}>Ny säsong</button>}
        tat
      >
        <Tabell
          rader={sasonger.data || []}
          tomtext="Ingen säsong upplagd."
          kolumner={[
            { falt: 'namn', rubrik: 'Namn', redigera: far && { spara: (s, v) => spara(s, { namn: v }) } },
            { falt: 'start', rubrik: 'Start', redigera: far && { typ: 'date', spara: (s, v) => spara(s, { start: v }) } },
            { falt: 'slut', rubrik: 'Slut', redigera: far && { typ: 'date', spara: (s, v) => spara(s, { slut: v }) } },
            {
              falt: 'kvot_timmar', rubrik: 'Kvot h', sifra: true,
              redigera: far && { typ: 'number', spara: (s, v) => spara(s, { kvot_timmar: v }) },
              visa: (s) => tal(s.kvot_timmar),
            },
            {
              falt: 'kvot_nattpass', rubrik: 'Kvot nattpass', sifra: true,
              redigera: far && { typ: 'number', spara: (s, v) => spara(s, { kvot_nattpass: v }) },
              visa: (s) => tal(s.kvot_nattpass),
            },
            {
              falt: 'aktiv', rubrik: 'Aktiv',
              visa: (s) =>
                s.aktiv ? (
                  <Bricka farg="ok">Aktiv</Bricka>
                ) : far ? (
                  <button className="liten" onClick={() => spara(s, { aktiv: true })}>Aktivera</button>
                ) : (
                  <Bricka>Vilande</Bricka>
                ),
            },
          ]}
        />
      </Kort>
      {ny && (
        <EnkelLada
          titel="Ny säsong"
          falt={[
            { nyckel: 'namn', etikett: 'Namn', krav: true, standard: '' },
            { nyckel: 'start', etikett: 'Start', typ: 'date', krav: true },
            { nyckel: 'slut', etikett: 'Slut', typ: 'date', krav: true },
            { nyckel: 'kvot_timmar', etikett: 'Kvot timmar', typ: 'number', standard: '20' },
            { nyckel: 'kvot_nattpass', etikett: 'Kvot nattpass', typ: 'number', standard: '2' },
          ]}
          stang={() => sattNy(null)}
          skicka={(k) => api.skapa('/api/sasonger', { ...k, aktiv: true })}
          klar={() => { sattNy(null); sasonger.uppdatera(); notis('Säsongen skapad och aktiverad.'); }}
        />
      )}
    </>
  );
}

/** Liten generell nyhetslåda: en lista fältdefinitioner in, ett objekt ut. */
function EnkelLada({ titel, falt, stang, skicka, klar }) {
  const notis = useNotis();
  const [v, sattV] = useState(() =>
    Object.fromEntries(falt.map((f) => [f.nyckel, f.standard ?? (f.val ? '' : '')]))
  );
  const kravUppfyllt = falt.filter((f) => f.krav).every((f) => String(v[f.nyckel] || '').trim());
  return (
    <Lada
      titel={titel}
      stang={stang}
      fot={
        <>
          <button onClick={stang}>Avbryt</button>
          <button
            className="primar"
            disabled={!kravUppfyllt}
            onClick={async () => {
              try {
                await skicka(Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '')));
                klar();
              } catch (e) {
                notis(e.message, 'fel');
              }
            }}
          >
            Spara
          </button>
        </>
      }
    >
      <div className="faltrad">
        {falt.map((f) =>
          f.val ? (
            <Val
              key={f.nyckel}
              etikett={f.etikett}
              krav={f.krav}
              varde={v[f.nyckel]}
              satt={(x) => sattV((g) => ({ ...g, [f.nyckel]: x }))}
              poster={f.val}
              tomtext={f.krav ? null : '–'}
            />
          ) : (
            <Text
              key={f.nyckel}
              etikett={f.etikett}
              krav={f.krav}
              typ={f.typ}
              varde={v[f.nyckel]}
              satt={(x) => sattV((g) => ({ ...g, [f.nyckel]: x }))}
            />
          )
        )}
      </div>
    </Lada>
  );
}
