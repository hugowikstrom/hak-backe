// Givarna: vilka enheter som är backen, var de står, och vad de säger.
//
// Sidan har en enda viktig uppgift utöver att visa siffror, och det är att
// göra ROLLEN synlig. En givare som räknas som backens temperatur styr
// klartecknet för snöläggningen; en referensgivare gör det inte. Den
// skillnaden får inte vara begravd i en kolumn — därför står den som
// bricka på varje rad, i kartans färger, och i en egen mening under
// klartecknet.
import { useState } from 'react';
import { api } from '../api.js';
import { Bricka, Falt, Kort, Lada, Nyckeltal, Ruta, Text, useHamta, useNotis, Val, Vanta } from './bitar.jsx';
import { Karta } from './karta.jsx';
import { Tabell } from './tabell.jsx';
import { useJag } from '../app.jsx';
import { grader, KLARTECKEN, minstRoll, sedan, tal } from '../nytta.js';

const ROLLTEXT = { backen: 'Backen', referens: 'Referens' };

/** Nålens och brickans färg: samma språk i kartan som i tabellen. */
const slaget = (g) =>
  !g.aktiv ? 'tyst' : !g.farskhet?.farsk ? 'tyst' : g.roll === 'backen' ? 'givare' : 'referens';

const farg = (g) => (slaget(g) === 'givare' ? 'ok' : slaget(g) === 'referens' ? 'info' : '');

/** Avstånd i läsbar form. Under en kilometer i meter – då betyder siffran något. */
const avstand = (m) =>
  m == null ? '–' : m < 1000 ? `${m} m` : `${tal(m / 1000)} km`;

export function Givare() {
  const jag = useJag();
  const notis = useNotis();
  const { data, laddar, fel, uppdatera } = useHamta(() => api.hamta('/api/givare'));
  const karta = useHamta(() => api.hamta('/api/karta'));
  const [vald, sattVald] = useState(null);
  const [redigerar, sattRedigerar] = useState(null);

  if (laddar && !data) return <Kort titel="Givare i backen"><Vanta /></Kort>;
  if (fel) return <Kort titel="Givare i backen"><div className="meddelande fel">{fel}</div></Kort>;

  const far = minstRoll(jag, 'anlaggningsansvarig');
  const { plats, givare, stationer = [], lage, gradient, mark, oregistrerade, kallor } = data;
  // Stationerna kommer från vader-servern och står inte i vårt register,
  // men de är mätpunkter i backen och hör hemma på kartan och i listan.
  const alla = [...givare, ...stationer];
  const trasiga = (kallor || []).filter((k) => k.fel);

  // Backen själv är en nål, inte bara en mittpunkt: utan den går det inte
  // att se att en givare står någon annanstans.
  const nalar = [
    { ...plats, namn: plats.namn, slag: 'backen', text: 'Anläggningen' },
    ...alla
      .filter((g) => g.position)
      .map((g) => ({
        lat: g.position.lat, lon: g.position.lon, namn: g.namn,
        extern_id: g.extern_id, slag: slaget(g), vald: vald === g.id,
        text: `${ROLLTEXT[g.roll]} · ${g.farskhet.text}`,
      })),
  ];

  const utan = alla.filter((g) => !g.position);

  const andra = async (id, andring) => {
    try {
      await api.andra(`/api/givare/${id}`, andring);
      notis('Givaren är ändrad.');
      sattRedigerar(null);
      uppdatera();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  const registrera = async (o) => {
    try {
      await api.skapa('/api/givare', { kalla: o.kalla, extern_id: o.extern_id, namn: o.namn });
      notis(`${o.namn} är registrerad som referensgivare. Sätt höjd och roll för att den ska räknas som backen.`);
      uppdatera();
    } catch (e) {
      notis(e.message, 'fel');
    }
  };

  return (
    <>
      <Kort
        titel="Uppmätt i backen"
        undertext={lage.text}
        verktyg={<button onClick={uppdatera}>Uppdatera</button>}
      >
        <div className="rad gap-16 hopp" style={{ marginBottom: 10 }}>
          <Nyckeltal
            etikett="Våttemperatur"
            varde={lage.wetbulb != null ? tal(lage.wetbulb) : '–'}
            enhet="°C"
            farg={lage.klartecken.niva === 'nej' || lage.klartecken.niva === 'okant' ? 'fara'
              : lage.klartecken.niva === 'marginellt' ? 'varning' : 'ok'}
          >
            <span className="liten svag">{KLARTECKEN[lage.klartecken.niva]}</span>
          </Nyckeltal>
          <Nyckeltal etikett="Lufttemperatur" varde={lage.temp != null ? tal(lage.temp) : '–'} enhet="°C">
            {lage.fukt != null && <span className="liten svag">{lage.fukt} % fukt</span>}
          </Nyckeltal>
          <Nyckeltal etikett="Givare som räknas" varde={lage.antal} enhet={`/ ${lage.antal_givare}`} />
          {lage.spridning > 0 && (
            <Nyckeltal etikett="Spridning" varde={tal(lage.spridning)} enhet="°C">
              <span className="liten svag">{lage.kallast?.namn} – {lage.varmast?.namn}</span>
            </Nyckeltal>
          )}
        </div>

        {/* Klartecknet vilar på ett medelvärde av ett känt antal givare.
            Står det ingenting bakom siffran ska det sägas rakt ut. */}
        {lage.antal === 0 && (
          <div className="meddelande varning">
            Ingen givare ger ett värde som får styra snöläggningen just nu. Klartecknet kommer
            från prognosen, inte från mätning.
          </div>
        )}

        {gradient && <div className="meddelande">{gradient.text}</div>}
        {mark && <div className={`meddelande${mark.fruset ? '' : ' varning'}`}>{mark.text}</div>}

        {!!lage.forkastade.length && (
          <div className="liten svag" style={{ marginTop: 8 }}>
            Räknas inte med:{' '}
            {lage.forkastade.map((f, i) => (
              <span key={i}>{i > 0 && ' · '}<strong>{f.namn}</strong> ({f.skal})</span>
            ))}
          </div>
        )}

        {!!trasiga.length && (
          <div className="meddelande fel" style={{ marginTop: 8 }}>
            {trasiga.map((k) => `${k.namn}: ${k.fel}`).join(' · ')}
          </div>
        )}
      </Kort>

      <Kort titel="Var givarna står" undertext="Dra för att flytta, plus och minus för att zooma, ⌖ för att visa alla igen">
        <Karta
          punkter={nalar}
          mitt={plats}
          hojd={380}
          brickor={karta.data?.brickor}
          minZoom={karta.data?.min_z}
          maxZoom={karta.data?.max_z}
          upphov={karta.data?.upphov}
          upphovUrl={karta.data?.upphov_url}
          vidKlick={(p) => sattVald(alla.find((g) => g.extern_id === p.extern_id)?.id ?? null)}
        />
        <div className="kartnyckel">
          <span><i style={{ background: 'var(--klubb-djup)' }} />{plats.namn}</span>
          <span><i style={{ background: 'var(--ok)' }} />Räknas som backen</span>
          <span><i style={{ background: 'var(--info)' }} />Referensgivare</span>
          <span><i style={{ background: 'var(--text-svagare)' }} />Tyst eller avställd</span>
        </div>
        {!!utan.length && (
          <div className="liten svag" style={{ marginTop: 8 }}>
            Utan position: {utan.map((g) => g.namn).join(', ')}. En givare utan GNSS går att
            placera genom att skriva in koordinaterna.
          </div>
        )}
      </Kort>

      <Kort
        titel="Givarregister"
        undertext="Rollen avgör vad givaren betyder: bara »backen« räknas in i snöläggningens klartecken."
        tat
      >
        <Tabell
          rader={alla}
          nyckel={(g) => g.id ?? `${g.kalla}:${g.extern_id}`}
          tomtext="Ingen givare är registrerad ännu."
          vidKlick={(g) => sattVald((v) => (v === g.id ? null : g.id))}
          vald={vald}
          kolumner={[
            { falt: 'namn', rubrik: 'Givare', visa: (g) => <strong>{g.namn}</strong> },
            {
              falt: 'roll', rubrik: 'Roll', sortlos: true,
              visa: (g) => <Bricka farg={farg(g)}>{ROLLTEXT[g.roll]}</Bricka>,
            },
            { falt: 'hojd', rubrik: 'Höjd', sifra: true, visa: (g) => (g.hojd != null ? `${tal(g.hojd, 0)} m` : '–') },
            {
              falt: 'avstand_m', rubrik: 'Från backen', sifra: true,
              titel: 'Avstånd mellan givaren och anläggningen',
              visa: (g) => (
                <span className={g.avstand_m != null && g.avstand_m > 2000 ? 'num varning' : 'num'}>
                  {avstand(g.avstand_m)}
                </span>
              ),
            },
            { falt: 'temp', rubrik: 'Temp', sifra: true, sortlos: true, visa: (g) => grader(g.temp) },
            {
              falt: 'wetbulb', rubrik: 'Våttemp', sifra: true, sortlos: true,
              visa: (g) => (g.wetbulb != null ? <span className="num">{tal(g.wetbulb)} °C</span> : '–'),
            },
            {
              falt: 'farskhet', rubrik: 'Mätvärde', sortlos: true,
              visa: (g) => (
                <Bricka farg={g.farskhet.farsk ? 'ok' : g.farskhet.niva === 'blekt' ? 'varning' : ''} title={g.farskhet.text}>
                  {g.farskhet.farsk ? 'Färskt' : g.last_seen ? sedan(g.last_seen) : 'inget'}
                </Bricka>
              ),
            },
            ...(far ? [{
              falt: 'andra', rubrik: '', sortlos: true,
              // En station på vader-servern har ingen rad i vårt register
              // och ändras därför där den bor, inte här.
              visa: (g) => (g.id == null ? <span className="liten svag">vader-servern</span> : (
                <button className="liten" onClick={(e) => { e.stopPropagation(); sattRedigerar(g); }}>
                  Ändra
                </button>
              )),
            }] : []),
          ]}
        />
      </Kort>

      {!!oregistrerade.length && (
        <Kort
          titel="Enheter som inte är registrerade"
          undertext="Finns hos källan men betyder ingenting i Backis förrän någon placerat dem."
          tat
        >
          <Tabell
            rader={oregistrerade}
            nyckel={(o) => `${o.kalla}:${o.extern_id}`}
            kolumner={[
              { falt: 'namn', rubrik: 'Enhet', visa: (o) => <strong>{o.namn}</strong> },
              { falt: 'extern_id', rubrik: 'Id', visa: (o) => <span className="mono liten">{o.extern_id}</span> },
              {
                falt: 'har_temperatur', rubrik: 'Temperatur', sortlos: true,
                visa: (o) => <Bricka farg={o.har_temperatur ? 'ok' : ''}>{o.har_temperatur ? 'Ja' : 'Nej'}</Bricka>,
              },
              {
                falt: 'last_seen', rubrik: 'Senast sedd', sortlos: true,
                visa: (o) => <span className="liten svag">{o.last_seen ? sedan(o.last_seen) : 'aldrig'}</span>,
              },
              ...(far ? [{
                falt: 'ta', rubrik: '', sortlos: true,
                visa: (o) => <button className="liten" onClick={() => registrera(o)}>Registrera</button>,
              }] : []),
            ]}
          />
        </Kort>
      )}

      {redigerar && (
        <GivarLada
          givare={redigerar}
          stang={() => sattRedigerar(null)}
          spara={(a) => andra(redigerar.id, a)}
        />
      )}
    </>
  );
}

/**
 * Ändringsrutan.
 *
 * Rollvalet står först och har en mening under sig som säger vad valet
 * gör. Det är inte pedagogiskt pynt: den som sätter »backen« på en
 * givare bestämmer vad snöläggningens klartecken räknas på, och det ska
 * framgå i samma ögonblick som valet görs.
 */
function GivarLada({ givare, stang, spara }) {
  const [f, sattF] = useState({
    namn: givare.namn || '',
    roll: givare.roll || 'referens',
    hojd: givare.hojd ?? '',
    lat: givare.position && !givare.position.matt ? givare.position.lat : '',
    lon: givare.position && !givare.position.matt ? givare.position.lon : '',
    anteckning: givare.anteckning || '',
    aktiv: givare.aktiv,
  });
  const satt = (k) => (v) => sattF((g) => ({ ...g, [k]: v }));
  const mattPosition = givare.position?.matt;

  const skicka = () => {
    const a = {
      namn: f.namn,
      roll: f.roll,
      hojd: f.hojd === '' ? null : Number(f.hojd),
      anteckning: f.anteckning || null,
      aktiv: f.aktiv,
    };
    // Mätt position skrivs inte över av ett tomt fält.
    if (!mattPosition) {
      a.lat = f.lat === '' ? null : Number(f.lat);
      a.lon = f.lon === '' ? null : Number(f.lon);
    }
    spara(a);
  };

  return (
    <Lada
      titel={givare.namn}
      stang={stang}
      fot={
        <>
          <button onClick={stang}>Avbryt</button>
          <button className="primar" disabled={!f.namn.trim()} onClick={skicka}>Spara</button>
        </>
      }
    >
      <Text etikett="Namn" varde={f.namn} satt={satt('namn')} krav autoFocus />

      <Val
        etikett="Roll"
        varde={f.roll}
        satt={satt('roll')}
        tomtext={null}
        poster={[
          { varde: 'referens', text: 'Referens – visas men styr ingenting' },
          { varde: 'backen', text: 'Backen – räknas in i klartecknet' },
        ]}
      />
      <div className={`meddelande${f.roll === 'backen' ? ' varning' : ''}`}>
        {f.roll === 'backen'
          ? 'Givarens mätvärde kommer att räknas in i backens våttemperatur och därmed påverka '
            + 'klartecknet för snöläggning. Se till att den står i backen.'
          : 'Givaren visas med sina värden men påverkar inte snöläggningens klartecken.'}
      </div>

      <Text
        etikett="Höjd över havet (m)"
        varde={f.hojd}
        satt={satt('hojd')}
        typ="number"
        step="1"
        krav={f.roll === 'backen'}
      />
      <div className="liten svag">
        Höjden krävs för rollen »backen«: utan den går höjdgradienten genom backen inte att
        räkna, och det är den som säger om man ska börja snölägga högt eller lågt.
      </div>

      {mattPosition ? (
        <Falt etikett="Position">
          <div className="meddelande">
            Givaren rapporterar sin egen position ({tal(givare.position.lat, 5)},{' '}
            {tal(givare.position.lon, 5)}
            {givare.position.noggrannhet != null ? ` ±${tal(givare.position.noggrannhet)} m` : ''}).
            Den mätta positionen används och går inte att skriva över här.
          </div>
        </Falt>
      ) : (
        <div className="faltrad">
          <Text etikett="Latitud" varde={f.lat} satt={satt('lat')} typ="number" step="0.00001" />
          <Text etikett="Longitud" varde={f.lon} satt={satt('lon')} typ="number" step="0.00001" />
        </div>
      )}

      <Text etikett="Anteckning" varde={f.anteckning} satt={satt('anteckning')} />

      <Ruta etikett="Givaren är i drift" pa={f.aktiv} satt={satt('aktiv')} />
    </Lada>
  );
}
