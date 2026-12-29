// Medlemsavgifter.
//
// Sidan ersätter kalkylarket, och är byggd kring den ordning arbetet
// faktiskt sker i: först beslutas taxan, sedan debiteras säsongen, sedan
// bockar man av inbetalningar under hösten, och till sist påminner man
// dem som glömt.
//
// Två saker är medvetet obekväma. Debiteringen visar alltid en
// torrkörning först – en knapp som skriver sjuttio fordringar utan att
// säga hur många och hur mycket är en knapp ingen vågar trycka på. Och en
// betalning bokförs i samma veva, för en avbockning som inte syns i
// bokföringen är bara ett kryss som ingen kan revidera.
import { useState } from 'react';
import { api } from '../api.js';
import {
  Bricka, Falt, Kort, Lada, Matare, Nyckeltal, Ruta, Text, Tomt, useHamta, useNotis, Val, Vanta,
} from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { BETALSATT, BETALSATT_AVGIFT, valen } from '../nytta.js';

const STATUSFARG = { obetald: 'varning', betald: 'ok', eftergiven: '' };
const STATUSNAMN = { obetald: 'Obetald', betald: 'Betald', eftergiven: 'Eftergiven' };
/** Betalsätten en avgift kan kvitteras med. Se web/delad/ordlista.js. */
const BETALSATTEN = valen(BETALSATT).filter((b) => BETALSATT_AVGIFT.includes(b.varde));

/** Säsongen efter en given. Taxan för nästa år beslutas på årsmötet i vår. */
const nastaSasong = (s) => {
  const start = Number(String(s).slice(0, 4));
  return Number.isFinite(start)
    ? `${start + 1}/${String((start + 2) % 100).padStart(2, '0')}`
    : s;
};

export function Avgifter() {
  const notis = useNotis();
  const [sasong, sattSasong] = useState(null);
  const { data, laddar, uppdatera } = useHamta(
    () => api.hamta(`/api/avgifter${sasong ? `?sasong=${encodeURIComponent(sasong)}` : ''}`),
    [sasong]
  );
  const [lada, sattLada] = useState(null);
  // Kassörens fråga är sällan "visa alla" utan "vem har inte betalat".
  const [filter, sattFilter] = useState('alla');

  if (laddar && !data) return <Vanta />;
  if (!data) return <Tomt>Kunde inte hämta avgifterna.</Tomt>;

  // Säsongsregeln kommer från servern: juli bryter året, och server och
  // gränssnitt ska inte kunna räkna olika.
  const { taxor, lage, sasonger, kategorinamn, sasong_nu: sasongNu } = data;
  const vald = sasong || data.sasong || sasongNu;
  const avgifter = data.avgifter.filter((a) =>
    (filter === 'obetalda' ? a.status === 'obetald'
      : filter === 'forsenade' ? a.forsenad
        : filter === 'utan_brev' ? a.status === 'obetald' && !a.epost_till
          : true));

  const gor = async (fn, meddelande) => {
    try {
      const r = await fn();
      if (meddelande) notis(typeof meddelande === 'function' ? meddelande(r) : meddelande);
      uppdatera();
      return r;
    } catch (e) {
      notis(e.message, 'fel');
      return null;
    }
  };

  return (
    <>
      {/* Samma sidhuvud som Budget och Kassa. Sidan hade en egen ram i ramen
          och en h2 i stället för rubrik – den såg ut att höra till ett annat
          program. */}
      <div className="sidhuvud">
        <div>
          <h1>Medlemsavgifter</h1>
          <div className="undertext">Vem som ska betala vad, och vem som har gjort det</div>
        </div>
        <div className="knapprad">
          <Val
            varde={vald}
            satt={sattSasong}
            tomtext={null}
            // Nästa säsong står alltid med, även innan den finns: taxan för
            // kommande år beslutas på vårens årsmöte, och utan raden fanns
            // det ingenstans att lägga den.
            poster={[...new Set([...sasonger, sasongNu, nastaSasong(sasongNu)])]
              .sort().reverse()
              .map((s) => ({ varde: s, text: s === nastaSasong(sasongNu) ? `${s} (nästa)` : s }))}
          />
          <button className="liten" onClick={() => sattLada({ slag: 'taxa' })}>Taxan</button>
          <button className="primar" onClick={() => sattLada({ slag: 'debitera' })}>
            Debitera säsongen
          </button>
        </div>
      </div>

      {!taxor.length && (
        <div className="meddelande varning">
          Ingen taxa är lagd för {vald}. Taxan är beslutet om vad en medlem ska betala – lägg den
          först, så kan debiteringen räkna ut resten.
        </div>
      )}

      {!!lage && <Laget lage={lage} />}

      {!!lage?.utan_epost && (
        <div className="meddelande liten">
          {lage.utan_epost} {lage.utan_epost === 1 ? 'obetald avgift saknar' : 'obetalda avgifter saknar'}
          {' '}e-postadress – de måste nås på annat sätt. Sortera på Brev för att hitta dem.
        </div>
      )}

      <Kort
        titel="Avgifterna"
        undertext={`${avgifter.length} av ${data.avgifter.length} ${
          data.avgifter.length === 1 ? 'rad' : 'rader'} för ${vald}`}
        verktyg={
          <button
            className="liten"
            disabled={!lage?.obetalda}
            onClick={() => sattLada({ slag: 'paminnelse' })}
          >
            Påminn
          </button>
        }
      >
        <div className="knapprad">
          {[
            ['alla', `Alla ${data.avgifter.length}`],
            ['obetalda', `Obetalda ${lage?.obetalda ?? 0}`],
            ['forsenade', `Försenade ${lage?.forsenade ?? 0}`],
            ['utan_brev', `Utan adress ${lage?.utan_epost ?? 0}`],
          ].map(([v, t]) => (
            <button key={v} className={filter === v ? 'primar liten' : 'liten'}
              onClick={() => sattFilter(v)}>{t}</button>
          ))}
        </div>
        <Avgiftstabell
          avgifter={avgifter}
          kategorinamn={kategorinamn}
          vidVal={(a) => sattLada({ slag: 'avgift', a })}
        />
      </Kort>

      {lada?.slag === 'taxa' && (
        <Taxelada sasong={vald} taxor={taxor} kategorinamn={kategorinamn}
          stang={() => sattLada(null)} gor={gor} />
      )}
      {lada?.slag === 'debitera' && (
        <Debiteringslada sasong={vald} stang={() => sattLada(null)} gor={gor} />
      )}
      {lada?.slag === 'paminnelse' && (
        <Paminnelselada sasong={vald} lage={lage} stang={() => sattLada(null)} gor={gor} />
      )}
      {lada?.slag === 'avgift' && (
        <Avgiftslada a={lada.a} stang={() => sattLada(null)} gor={gor} />
      )}
    </>
  );
}

/**
 * Läget.
 *
 * Mätaren visar andelen av det debiterade som kommit in – den siffra
 * kassören rapporterar till styrelsen, och den enda som går att jämföra
 * mellan säsonger.
 */
function Laget({ lage }) {
  // Matare räknar i procent, inte i andel.
  const andel = lage.debiterat_ore ? (lage.betalt_ore / lage.debiterat_ore) * 100 : 0;
  return (
    <Kort tat>
      <div className="rad gap-16 bryt">
        <Nyckeltal etikett="Inbetalt" varde={lage.betalt} farg={andel >= 90 ? 'ok' : ''} />
        <Nyckeltal etikett="Utestående" varde={lage.utestaende}
          farg={lage.forsenade ? 'varning' : ''} />
        <Nyckeltal etikett="Betalda" varde={`${lage.betalda} / ${lage.antal}`} />
        {!!lage.forsenade && (
          <Nyckeltal etikett="Försenade" varde={lage.forsenade} farg="fara" />
        )}
        {!!lage.opaminda && (
          <Nyckeltal etikett="Inte påminda" varde={lage.opaminda} />
        )}
      </div>
      <Matare andel={andel} farg={andel >= 90 ? 'ok' : andel >= 60 ? '' : 'varning'} />
      <p className="liten svag">
        {Math.round(andel)} % av {lage.debiterat} är inbetalt.
        {!!lage.eftergivna && ` ${lage.eftergivna} eftergivna räknas inte som skuld.`}
      </p>
    </Kort>
  );
}

function Avgiftstabell({ avgifter, kategorinamn, vidVal }) {
  return (
    <Tabell
      rader={avgifter}
      standardsort="namn"
      tomtext="Inga avgifter för säsongen. Debitera den, så skapas fordringarna."
      vidKlick={vidVal}
      kolumner={[
        { falt: 'namn', rubrik: 'Medlem' },
        {
          falt: 'kategori', rubrik: 'Kategori',
          visa: (r) => kategorinamn[r.kategori] || r.kategori,
        },
        { falt: 'belopp_ore', rubrik: 'Belopp', sifra: true, visa: (r) => r.belopp },
        {
          falt: 'forfallodag', rubrik: 'Senast',
          visa: (r) => (r.forfallodag
            ? <span className={r.forsenad ? 'farotext' : ''}>{r.forfallodag}</span>
            : <span className="svag">–</span>),
        },
        {
          falt: 'status', rubrik: 'Läge',
          visa: (r) => (
            <Bricka farg={r.forsenad ? 'fara' : STATUSFARG[r.status]}>
              {r.forsenad ? 'Försenad' : STATUSNAMN[r.status]}
            </Bricka>
          ),
        },
        {
          falt: 'paminnelser', rubrik: 'Brev', sifra: true,
          visa: (r) => (r.status !== 'obetald'
            ? <span className="svag">–</span>
            : !r.epost_till
              ? <Bricka farg="varning" title="Ingen e-postadress – måste nås på annat sätt">Saknas</Bricka>
              : r.paminnelser || <span className="svag">0</span>),
        },
      ]}
    />
  );
}

// ---------------------------------------------------------------------------
// Taxan
// ---------------------------------------------------------------------------

function Taxelada({ sasong, taxor, kategorinamn, stang, gor }) {
  const [ny, sattNy] = useState(null);
  return (
    <Lada titel={`Taxan för ${sasong}`} stang={stang} bred>
      <p className="liten svag">
        Taxan är beslutet: vad en medlem i en viss kategori ska betala. En åldersgräns gör en
        billigare ungdomstaxa – den gäller den som är under åldern när säsongen debiteras, och går
        före kategorins allmänna taxa.
      </p>
      {!taxor.length && <Tomt>Ingen taxa lagd ännu.</Tomt>}
      {taxor.map((t) => (
        <div className="beslutsrad" key={t.id}>
          <div className="rad hopp gap-16">
            <div>
              <strong>{kategorinamn[t.kategori] || t.kategori}</strong>
              {t.max_alder != null && <Bricka farg="info">under {t.max_alder} år</Bricka>}
              {!!t.benamning && <span className="liten svag"> {t.benamning}</span>}
            </div>
            <div className="rad gap-8">
              <strong>{t.belopp}</strong>
              <button
                className="liten fara"
                onClick={() => gor(
                  () => api.tabort(`/api/avgifter/taxa/${t.id}`),
                  'Taxan togs bort. Redan debiterade avgifter står kvar.'
                )}
              >Ta bort</button>
            </div>
          </div>
          {!!t.forfallodag && <p className="liten svag">Senast {t.forfallodag}</p>}
        </div>
      ))}

      {ny ? (
        <div className="beslutsform">
          <div className="faltrad">
            <Val etikett="Kategori" varde={ny.kategori} satt={(v) => sattNy({ ...ny, kategori: v })}
              poster={Object.entries(kategorinamn).map(([v, t]) => ({ varde: v, text: t }))} krav />
            <Text etikett="Belopp (kr)" typ="number" varde={ny.kronor}
              satt={(v) => sattNy({ ...ny, kronor: v })} krav />
            <Text etikett="Under ålder" typ="number" varde={ny.max_alder}
              satt={(v) => sattNy({ ...ny, max_alder: v })} placeholder="alla åldrar" />
          </div>
          <div className="faltrad">
            <Text etikett="Benämning" varde={ny.benamning}
              satt={(v) => sattNy({ ...ny, benamning: v })} placeholder="t.ex. Aktiv ungdom" />
            <Text etikett="Senast betald" typ="date" varde={ny.forfallodag}
              satt={(v) => sattNy({ ...ny, forfallodag: v })} />
          </div>
          <div className="knapprad">
            <button
              className="primar"
              disabled={!ny.kategori || ny.kronor === '' || ny.kronor == null}
              onClick={async () => {
                const r = await gor(() => api.skapa('/api/avgifter/taxa', {
                  sasong,
                  kategori: ny.kategori,
                  belopp_ore: Math.round(Number(ny.kronor) * 100),
                  max_alder: ny.max_alder === '' ? null : Number(ny.max_alder),
                  benamning: ny.benamning || null,
                  forfallodag: ny.forfallodag || null,
                }), 'Taxan lagd.');
                if (r) sattNy(null);
              }}
            >Lägg taxan</button>
            <button className="liten" onClick={() => sattNy(null)}>Avbryt</button>
          </div>
        </div>
      ) : (
        <button className="liten" onClick={() => sattNy({ kategori: 'aktiv', kronor: '', max_alder: '' })}>
          Ny taxa
        </button>
      )}
    </Lada>
  );
}

// ---------------------------------------------------------------------------
// Debiteringen
// ---------------------------------------------------------------------------

/**
 * Debiteringen visar alltid torrkörningen först.
 *
 * Det är inte försiktighet för sakens skull: sjuttio fordringar är svåra
 * att ta bort igen om kategorierna var fel, och listan över vem som INTE
 * blir debiterad är ofta det mest upplysande på sidan.
 */
function Debiteringslada({ sasong, stang, gor }) {
  const [prov, sattProv] = useState(null);
  const [kor, sattKor] = useState(false);
  const notis = useNotis();

  const torrkor = async () => {
    try {
      sattProv(await api.skapa('/api/avgifter/debitera', { sasong }));
    } catch (e) { notis(e.message, 'fel'); stang(); }
  };
  if (prov === null) { torrkor(); return <Lada titel="Räknar …" stang={stang}><Vanta /></Lada>; }

  return (
    <Lada titel={`Debitera ${sasong}`} stang={stang} bred>
      {!prov.nya.length ? (
        <Tomt>
          Alla aktiva medlemmar har redan en avgift för {sasong}.
          {!!prov.utan_taxa.length && ' Utom de nedan, som saknar taxa.'}
        </Tomt>
      ) : (
        <>
          <p>
            <strong>{prov.nya.length}</strong> nya fordringar på sammanlagt <strong>{prov.summa}</strong>.
            {!!prov.fanns && ` ${prov.fanns} medlemmar har redan en avgift och rörs inte.`}
          </p>
          <Tabell
            rader={prov.nya}
            nyckel={(r) => r.medlem_id}
            standardsort="namn"
            maxhojd={320}
            kolumner={[
              { falt: 'namn', rubrik: 'Medlem' },
              { falt: 'belopp_ore', rubrik: 'Belopp', sifra: true, visa: (r) => r.belopp },
              { falt: 'forfallodag', rubrik: 'Senast', visa: (r) => r.forfallodag || '–' },
            ]}
          />
        </>
      )}

      {!!prov.utan_taxa.length && (
        <div className="meddelande varning">
          <strong>{prov.utan_taxa.length} blir inte debiterade</strong> för att ingen taxa finns för
          deras kategori: {prov.utan_taxa.map((u) => u.namn).join(', ')}. En medlem som tyst faller
          ur debiteringen är en medlem som är gratis.
        </div>
      )}

      <div className="knapprad">
        {!prov.nya.length ? (
          <button className="primar" onClick={stang}>Stäng</button>
        ) : (
        <button
          className="primar"
          disabled={kor}
          onClick={async () => {
            sattKor(true);
            const r = await gor(
              () => api.skapa('/api/avgifter/debitera', { sasong, torrkor: false }),
              (x) => `${x.antal} avgifter debiterade på ${x.summa}.`
            );
            sattKor(false);
            if (r) stang();
          }}
        >{kor ? 'Debiterar …' : `Debitera ${prov.nya.length} medlemmar`}</button>
        )}
        {!!prov.nya.length && <button className="liten" onClick={stang}>Avbryt</button>}
      </div>
    </Lada>
  );
}

// ---------------------------------------------------------------------------
// Påminnelsen
// ---------------------------------------------------------------------------

function Paminnelselada({ sasong, lage, stang, gor }) {
  const [bara, sattBara] = useState(true);
  const [kor, sattKor] = useState(false);
  return (
    <Lada titel="Påminn om avgiften" stang={stang}>
      <p className="liten svag">
        Brevet går till obetalda avgifter med e-postadress. Barn utan egen adress nås via
        målsmannen. Ett brev som inte går fram räknas inte som en påminnelse, så en död adress
        förbrukar inga försök.
      </p>
      <Ruta etikett="Bara de som passerat sin förfallodag" pa={bara} satt={sattBara} />
      <div className="rad gap-16">
        <Nyckeltal etikett="Obetalda" varde={lage.obetalda} />
        <Nyckeltal etikett="Försenade" varde={lage.forsenade} farg={lage.forsenade ? 'varning' : ''} />
        <Nyckeltal etikett="Aldrig påminda" varde={lage.opaminda} />
      </div>
      {!!lage.utan_epost && (
        <p className="liten varningstext">
          {lage.utan_epost} av de obetalda saknar adress och får inget brev.
        </p>
      )}
      <div className="knapprad">
        <button
          className="primar"
          disabled={kor}
          onClick={async () => {
            sattKor(true);
            const r = await gor(
              () => api.skapa('/api/avgifter/paminnelse', { sasong, bara_forsenade: bara }),
              (x) => (x.skickade
                ? `${x.skickade} påminnelser skickade.`
                : x.skal || 'Inga brev att skicka.')
            );
            sattKor(false);
            if (r) stang();
          }}
        >{kor ? 'Skickar …' : 'Skicka påminnelser'}</button>
        <button className="liten" onClick={stang}>Avbryt</button>
      </div>
    </Lada>
  );
}

// ---------------------------------------------------------------------------
// Den enskilda avgiften
// ---------------------------------------------------------------------------

function Avgiftslada({ a, stang, gor }) {
  const [betalsatt, sattBetalsatt] = useState('swish');
  const [datum, sattDatum] = useState('');
  const [anteckning, sattAnteckning] = useState(a.anteckning || '');
  const [kor, sattKor] = useState(false);

  return (
    <Lada titel={a.namn} stang={stang}>
      <div className="rad gap-16">
        <Nyckeltal etikett="Belopp" varde={a.belopp} />
        <Nyckeltal etikett="Säsong" varde={a.sasong} />
        <Nyckeltal
          etikett="Läge"
          varde={a.forsenad ? 'Försenad' : STATUSNAMN[a.status]}
          farg={a.forsenad ? 'fara' : STATUSFARG[a.status]}
        />
      </div>
      {!!a.forfallodag && <p className="liten svag">Senast {a.forfallodag}.</p>}
      {!!a.paminnelser && (
        <p className="liten svag">
          {a.paminnelser} {a.paminnelser === 1 ? 'påminnelse' : 'påminnelser'} skickade
          {a.paminnelse_tid ? `, senast ${a.paminnelse_tid.slice(0, 10)}` : ''}.
        </p>
      )}

      {a.status === 'betald' ? (
        <div className="meddelande ok liten">
          Betald {a.betald_tid?.slice(0, 10)} med {a.betalsatt || 'okänt betalsätt'}.
          {a.verifikation_id
            ? ' Bokförd – en rättelse görs i bokföringen, inte här.'
            : ' Inte kopplad till någon verifikation.'}
        </div>
      ) : (
        <>
          <div className="faltrad">
            <Val etikett="Betalsätt" varde={betalsatt} satt={sattBetalsatt} poster={BETALSATTEN}
              tomtext={null} />
            <Text etikett="Betaldatum" typ="date" varde={datum} satt={sattDatum}
              placeholder="i dag" />
          </div>
          <div className="knapprad">
            <button
              className="primar"
              disabled={kor}
              onClick={async () => {
                sattKor(true);
                const r = await gor(
                  () => api.skapa(`/api/avgifter/${a.id}/betald`, {
                    betalsatt, datum: datum || undefined,
                  }),
                  (x) => (x.varning
                    ? `Bokförd som ${x.verifikation.serie}${x.verifikation.nummer}. ${x.varning}`
                    : `Betalningen bokförd som ${x.verifikation.serie}${x.verifikation.nummer}.`)
                );
                sattKor(false);
                if (r) stang();
              }}
            >Betald – bokför</button>
            {a.status === 'obetald' && (
              <button
                className="liten"
                onClick={async () => {
                  const r = await gor(
                    () => api.spara(`/api/avgifter/${a.id}`, { status: 'eftergiven', anteckning }),
                    'Avgiften eftergiven.'
                  );
                  if (r) stang();
                }}
              >Efterge</button>
            )}
          </div>
        </>
      )}

      <Falt etikett="Anteckning">
        <textarea
          value={anteckning}
          rows={2}
          onChange={(e) => sattAnteckning(e.target.value)}
          onBlur={() => anteckning !== (a.anteckning || '')
            && gor(() => api.spara(`/api/avgifter/${a.id}`, { anteckning }))}
          placeholder="t.ex. skäl till eftergift, eller styrelsebeslut"
        />
      </Falt>
    </Lada>
  );
}
