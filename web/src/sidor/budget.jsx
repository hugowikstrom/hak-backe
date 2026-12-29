// Budget mot utfall.
//
// Sidan svarar på en enda fråga, och den ska gå att läsa på tre sekunder
// mitt i ett styrelsemöte: ligger vi i fas?
//
// Därför är den byggd kring årets gång och inte kring helårssiffran. Att
// liftintäkterna ligger på 31 % av budget säger ingenting i november; att
// de ligger på 31 % när 58 % av året gått säger allt. Varje rad har en
// mätare med två märken — var man ligger, och var man borde ligga — och
// det är jämförelsen mellan dem som är hela sidan.
//
// Tecknet är enhetligt: PLUS är alltid bra för föreningen. Mer intäkt än
// budgeterat, eller mindre kostnad. En vy där ett plus ibland är bra och
// ibland dåligt tvingar läsaren att räkna om i huvudet varje rad, och då
// läser ingen den.
import { useState } from 'react';
import { api } from '../api.js';
import {
  Bricka, Falt, Kort, Lada, Nyckeltal, Text, Tomt, useHamta, useNotis, Val, Vanta,
} from '../delar/bitar.jsx';
import { Tabell } from '../delar/tabell.jsx';
import { idag } from '../nytta.js';

const STATUS = { utkast: 'Utkast', faststalld: 'Fastställd', ersatt: 'Ersatt' };
const STATUSFARG = { utkast: 'varning', faststalld: 'ok', ersatt: '' };

export function Budget() {
  const notis = useNotis();
  const { data, laddar, uppdatera } = useHamta(() => api.hamta('/api/budget'));
  const [vald, sattVald] = useState(null);
  const [ny, sattNy] = useState(false);

  if (laddar && !data) return <Vanta />;
  if (!data) return <Tomt>Budgeten gick inte att hämta.</Tomt>;

  const { budgetar, konton } = data;
  // Den aktuella budgeten öppnas av sig själv. Nio gånger av tio är det
  // den man kom hit för, och ett extra klick varje gång är ett klick för
  // mycket.
  const id = vald ?? budgetar.find((b) => b.aktuell && b.status !== 'ersatt')?.id ?? budgetar[0]?.id;

  return (
    <>
      <div className="sidhuvud">
        <div>
          <h1>Budget</h1>
          <div className="undertext">Vad som var tänkt, och vad som hänt</div>
        </div>
        <div className="knapprad">
          {budgetar.length > 1 && (
            <Val etikett="" varde={String(id || '')} satt={(v) => sattVald(Number(v))} tomtext={null}
              poster={budgetar.map((b) => ({
                varde: String(b.id),
                text: `${b.beteckning}${b.status === 'ersatt' ? ' (ersatt)' : ''}`,
              }))} />
          )}
          <button className="primar" onClick={() => sattNy(true)}>Ny budget</button>
        </div>
      </div>

      {id ? (
        <Budgetvy id={id} konton={konton} budgetar={budgetar} uppdaterat={uppdatera} />
      ) : (
        <Kort titel="Ingen budget ännu" tat>
          <p>
            En budget gör bokföringen läsbar. Utan den är ”vi har 180 000 kr på kontot” en siffra
            utan innebörd – den kan betyda att året går strålande eller att liftbesiktningen inte är
            betald ännu.
          </p>
          <button className="primar" onClick={() => sattNy(true)}>Lägg den första</button>
        </Kort>
      )}

      {ny && (
        <NyBudget
          budgetar={budgetar}
          stang={() => sattNy(false)}
          klar={(b) => { sattNy(false); uppdatera(); sattVald(b.id); notis('Budgeten är upplagd.'); }}
        />
      )}
    </>
  );
}

function Budgetvy({ id, konton, budgetar, uppdaterat }) {
  const notis = useNotis();
  const { data: b, laddar, sattData, uppdatera } = useHamta(() => api.hamta(`/api/budget/${id}`), [id]);
  const [nyPost, sattNyPost] = useState(false);

  if (laddar && !b) return <Vanta />;
  if (!b) return null;

  const las = b.status !== 'utkast';
  const gor = async (fn, meddelande) => {
    try {
      const svar = await fn();
      if (svar?.poster) sattData(svar); else uppdatera();
      uppdaterat();
      if (meddelande) notis(meddelande);
      return svar;
    } catch (e) {
      notis(e.message, 'fel');
      return null;
    }
  };

  const procent = Math.round(b.andel_gangen * 100);
  const avvikande = [...b.poster].filter((p) => p.avviker);
  const intakter = b.poster.filter((p) => p.slag === 'intakt');
  const kostnader = b.poster.filter((p) => p.slag === 'kostnad');

  return (
    <>
      <Kort
        titel={b.beteckning}
        undertext={`${b.fran} – ${b.till}${b.rakenskapsar ? ` · räkenskapsår ${b.rakenskapsar}` : ''}`}
        verktyg={
          <div className="knapprad">
            <Bricka farg={STATUSFARG[b.status]}>{STATUS[b.status]}</Bricka>
            {b.status === 'utkast' && (
              <Faststall budget={b} gor={gor} />
            )}
          </div>
        }
      >
        <div className="rad hopp gap-16">
          <Nyckeltal etikett="Av perioden gången" varde={procent} enhet="%" />
          <Nyckeltal etikett="Intäkter" varde={b.summa.utfall_intakter}>
            <span className="liten svag">av {b.summa.budget_intakter}</span>
          </Nyckeltal>
          <Nyckeltal etikett="Kostnader" varde={b.summa.utfall_kostnader}>
            <span className="liten svag">av {b.summa.budget_kostnader}</span>
          </Nyckeltal>
          <Nyckeltal
            etikett="Resultat"
            varde={b.summa.utfall_resultat}
            farg={b.summa.utfall_resultat_ore < 0 ? 'fara' : 'ok'}
          >
            <span className="liten svag">budget {b.summa.budget_resultat}</span>
          </Nyckeltal>
          <Nyckeltal
            etikett="Mot budget"
            varde={b.summa.avvikelse}
            farg={b.summa.avvikelse_ore < 0 ? 'fara' : 'ok'}
          />
        </div>

        {/* Det enda larmet på sidan, och det pekar på rader och inte på en
            summa: "resultatet avviker" säger ingen vad man ska göra åt.
            När nästan allt avviker säger det inte heller något — då är
            det nästan alltid bokföringen som släpar och inte tolv olika
            saker i verksamheten som gått fel samtidigt. Den slutsatsen
            är mer användbar än en lista på tolv namn. */}
        <Avvikelser avvikande={avvikande} antal={b.poster.length} />
        {b.status === 'faststalld' && (
          <p className="liten svag">
            Fastställd {b.faststalld_tid}{b.faststalld_av ? ` av ${b.faststalld_av}` : ''}. Budgeten
            ändras inte – en reviderad budget läggs som en ny, och då syns båda.
          </p>
        )}
        {b.status === 'ersatt' && (
          <div className="meddelande info liten">
            Den här budgeten är ersatt av en senare version. Den ligger kvar för att frågan ”vad
            lovade vi i mars” ska gå att svara på.
          </div>
        )}
      </Kort>

      <Postkort rubrik="Intäkter" poster={intakter} budget={b} las={las} gor={gor} />
      <Postkort rubrik="Kostnader" poster={kostnader} budget={b} las={las} gor={gor} />

      {!!b.obudgeterat.length && (
        <Kort
          titel="Utanför budgeten"
          undertext="Konton med utfall men utan budgetpost. Ofta är det här den intressanta avvikelsen ligger."
          tat
        >
          <Postlista poster={b.obudgeterat} budget={b} las gor={gor} />
        </Kort>
      )}

      {!las && (
        <div className="knapprad">
          <button className="primar" onClick={() => sattNyPost(true)}>Lägg till post</button>
        </div>
      )}

      {nyPost && (
        <NyPost
          budget={b}
          konton={konton}
          stang={() => sattNyPost(false)}
          klar={async (falt) => {
            const r = await gor(() => api.skapa(`/api/budget/${b.id}/poster`, falt));
            if (r) sattNyPost(false);
          }}
        />
      )}
    </>
  );
}

/**
 * Larmet, med en tolkning i stället för en uppräkning.
 *
 * Tröskeln är två tredjedelar: avviker fler poster än så åt samma håll är
 * det inte tolv oberoende avvikelser, det är en gemensam orsak. Oftast
 * att bokföringen inte är ikapp — en förening bokför i klump en gång i
 * månaden — och ibland att perioden är fel satt.
 */
function Avvikelser({ avvikande, antal }) {
  if (!avvikande.length) return null;
  const under = avvikande.filter((p) => p.differens_ore < 0 || p.utfall_ore < (p.forvantat_ore ?? 0));
  if (antal >= 4 && avvikande.length >= antal * (2 / 3) && under.length === avvikande.length)
    return (
      <div className="meddelande info">
        Nästan hela budgeten ligger under årets gång ({avvikande.length} av {antal} poster). När allt
        pekar åt samma håll är det sällan verksamheten – kontrollera att bokföringen är ikapp och att
        periodens datum stämmer.
      </div>
    );
  return (
    <div className="meddelande varning">
      {avvikande.length === 1 ? 'En post ligger' : `${avvikande.length} poster ligger`} tydligt fel
      mot årets gång: {avvikande.slice(0, 4).map((p) => p.namn).join(', ')}
      {avvikande.length > 4 && ' m.fl.'}
    </div>
  );
}

function Postkort({ rubrik, poster, budget, las, gor }) {
  if (!poster.length) return null;
  const summa = (f) => poster.reduce((a, p) => a + (p[f] || 0), 0);
  return (
    <Kort
      titel={rubrik}
      undertext={`Budget ${kr(summa('belopp_ore'))} · utfall ${kr(summa('utfall_ore'))}`}
      tat
    >
      <Postlista poster={poster} budget={budget} las={las} gor={gor} />
    </Kort>
  );
}

const kr = (ore) =>
  `${new Intl.NumberFormat('sv-SE').format(Math.round((ore || 0) / 100))} kr`;

function Postlista({ poster, budget, las, gor }) {
  return (
    <Tabell
      rader={poster}
      nyckel={(p) => p.id ?? `u-${p.konto}`}
      kolumner={[
        {
          falt: 'namn',
          rubrik: 'Post',
          visa: (p) => (
            <>
              <strong>{p.namn}</strong>
              <div className="liten svag">
                {p.konto}{p.kontonamn && p.kontonamn !== p.namn ? ` ${p.kontonamn}` : ''}
              </div>
              {p.anteckning && <div className="liten svag">{p.anteckning}</div>}
            </>
          ),
        },
        { falt: 'belopp_ore', rubrik: 'Budget', sifra: true, visa: (p) => (p.belopp_ore ? p.belopp : <span className="svagare">–</span>) },
        { falt: 'utfall_ore', rubrik: 'Utfall', sifra: true, visa: (p) => p.utfall },
        {
          falt: 'andel',
          rubrik: 'Mot årets gång',
          sortlos: true,
          visa: (p) => <Fasmatare post={p} andel={budget.andel_gangen} />,
        },
        {
          falt: 'differens_ore',
          // Kvar till helårsbudgeten, sagt i ord. Som ren differens blev en
          // intäktspost som låg FÖRE årets gång – grön mätare, hälften inne
          // när en fjärdedel av året gått – ändå röd och minus, för att hela
          // årets intäkt inte kommit in än. Rött betyder nu en enda sak: en
          // kostnad som gått över sin budget.
          rubrik: 'Kvar till budget',
          sifra: true,
          visa: (p) => {
            if (!p.belopp_ore) return <span className="svagare">–</span>;
            const d = p.differens_ore;
            if (p.slag === 'intakt')
              return d < 0 ? `${kr(-d)} kvar` : <span className="oktext">{kr(d)} över</span>;
            return d >= 0 ? `${kr(d)} kvar` : <span className="farotext">{kr(-d)} över</span>;
          },
        },
        ...(las ? [] : [{
          falt: 'red',
          rubrik: '',
          sortlos: true,
          visa: (p) => (p.id ? (
            <div className="knapprad">
              <input
                className="beloppsfalt"
                type="number"
                defaultValue={Math.round(p.belopp_ore / 100)}
                aria-label={`Budget för ${p.namn}`}
                onBlur={(e) => gor(() => api.spara(`/api/budget/poster/${p.id}`,
                  { belopp_ore: Math.round(Number(e.target.value || 0) * 100) }))}
              />
              <button className="tom liten"
                onClick={() => gor(() => api.tabort(`/api/budget/poster/${p.id}`))}>Ta bort</button>
            </div>
          ) : null),
        }]),
      ]}
    />
  );
}

/**
 * Mätaren med två märken: var man ligger, och var man borde ligga.
 *
 * Det är hela sidans poäng kokat till femton pixlar. En ensam
 * procentsiffra kräver att läsaren själv kommer ihåg hur långt året
 * gått — och det gör ingen mitt i ett möte.
 */
function Fasmatare({ post, andel }) {
  if (!post.belopp_ore) return <span className="svagare">–</span>;
  const kvot = Math.max(0, Math.min(1.4, post.utfall_ore / post.belopp_ore));
  const bra = post.slag === 'intakt' ? kvot >= andel : kvot <= andel;
  return (
    <div className="fasmatare" title={`Utfall ${post.andel} % av budget, ${Math.round(andel * 100)} % av perioden gången`}>
      <div className="spar">
        <div className={`fyllt ${bra ? 'ok' : 'under'}`} style={{ width: `${(kvot / 1.4) * 100}%` }} />
        <div className="marke" style={{ left: `${(andel / 1.4) * 100}%` }} />
      </div>
      <span className="liten svag">{post.andel} %</span>
    </div>
  );
}

/** Fastställandet, med beslutet i protokollet när det finns ett. */
function Faststall({ budget, gor }) {
  const [oppet, sattOppet] = useState(false);
  const beslut = useHamta(() => api.hamta('/api/moten/beslut?status=klart').catch(() => null), []);
  if (!oppet)
    return <button className="liten primar" onClick={() => sattOppet(true)}>Fastställ</button>;
  const kandidater = (beslut.data?.beslut || []).filter((b) => /budget/i.test(b.rubrik));
  return (
    <div className="rad" style={{ gap: 8, alignItems: 'center' }}>
      <span className="liten">Fastställd budget ändras inte.</span>
      <button className="tom liten" onClick={() => sattOppet(false)}>Avbryt</button>
      {kandidater.length > 0 && (
        <select id="beslutsval" aria-label="Beslut i protokollet" defaultValue="">
          <option value="">– utan beslut –</option>
          {kandidater.map((b) => (
            <option key={b.id} value={b.id}>{b.paragraf} {b.rubrik}</option>
          ))}
        </select>
      )}
      <button
        className="primar liten"
        onClick={async () => {
          const val = document.getElementById('beslutsval')?.value;
          const r = await gor(() => api.skapa(`/api/budget/${budget.id}/faststall`,
            val ? { beslut_id: Number(val) } : {}), 'Budgeten är fastställd.');
          if (r) sattOppet(false);
        }}
      >
        Ja, fastställ
      </button>
    </div>
  );
}

function NyPost({ budget, konton, stang, klar }) {
  const [f, sattF] = useState({ konto: '', benamning: '', belopp: '', anteckning: '' });
  const satt = (n) => (v) => sattF((x) => ({ ...x, [n]: v }));
  const lediga = konton
    .filter((k) => (k.slag === 'intakt' || k.slag === 'kostnad') && k.aktiv !== 0)
    .filter((k) => !budget.poster.some((p) => p.konto === k.nummer));
  const valt = konton.find((k) => k.nummer === f.konto);

  return (
    <Lada
      titel="Ny budgetpost"
      stang={stang}
      fot={
        <div className="knapprad">
          <button className="tom" onClick={stang}>Avbryt</button>
          <button
            className="primar"
            disabled={!f.konto}
            onClick={() => klar({
              konto: f.konto,
              benamning: f.benamning || null,
              belopp_ore: Math.round(Number(f.belopp || 0) * 100),
              anteckning: f.anteckning || null,
            })}
          >
            Lägg till
          </button>
        </div>
      }
    >
      <div className="kolumn gap-16">
        <Val etikett="Konto" varde={f.konto} satt={satt('konto')} krav
          tomtext="– välj konto –"
          poster={lediga.map((k) => ({ varde: k.nummer, text: `${k.nummer} ${k.namn}` }))} />
        <Text etikett="Egen rubrik" varde={f.benamning} satt={satt('benamning')}
          placeholder={valt?.namn || 'Kontots namn används'} />
        <Text etikett="Belopp (kr)" typ="number" varde={f.belopp} satt={satt('belopp')} />
        <Falt etikett="Anteckning">
          <textarea rows={2} value={f.anteckning} onChange={(e) => satt('anteckning')(e.target.value)} />
        </Falt>
        {/* Beloppet är alltid positivt. Kontots slag avgör riktningen, och
            det ska stå i rutan och inte i ett felmeddelande efteråt. */}
        {valt && (
          <div className="meddelande info liten">
            {valt.slag === 'intakt'
              ? 'Intäktskonto: beloppet är vad ni räknar med att få in.'
              : 'Kostnadskonto: beloppet är vad ni räknar med att lägga ut. Skriv det positivt.'}
          </div>
        )}
      </div>
    </Lada>
  );
}

function NyBudget({ budgetar, stang, klar }) {
  const notis = useNotis();
  const ar = Number(idag().slice(0, 4));
  const [f, sattF] = useState({
    beteckning: String(ar + 1), fran: `${ar + 1}-01-01`, till: `${ar + 1}-12-31`,
    efter: 'utfall', efter_id: '', ersatter_id: '',
  });
  const satt = (n) => (v) => sattF((x) => ({ ...x, [n]: v }));

  return (
    <Lada
      titel="Ny budget"
      stang={stang}
      fot={
        <div className="knapprad">
          <button className="tom" onClick={stang}>Avbryt</button>
          <button
            className="primar"
            disabled={!f.beteckning || !f.fran || !f.till}
            onClick={async () => {
              try {
                klar(await api.skapa('/api/budget', {
                  beteckning: f.beteckning, fran: f.fran, till: f.till,
                  efter: f.efter === 'tom' ? null : f.efter,
                  efter_id: f.efter === 'budget' ? Number(f.efter_id) || null : null,
                  ersatter_id: f.ersatter_id ? Number(f.ersatter_id) : null,
                }));
              } catch (e) {
                notis(e.message, 'fel');
              }
            }}
          >
            Skapa
          </button>
        </div>
      }
    >
      <div className="kolumn gap-16">
        <Text etikett="Beteckning" varde={f.beteckning} satt={satt('beteckning')} krav
          placeholder="2027 eller 2026/27" />
        <div className="rad hopp" style={{ alignItems: 'flex-end' }}>
          <Text etikett="Från" typ="date" varde={f.fran} satt={satt('fran')} krav />
          <Text etikett="Till" typ="date" varde={f.till} satt={satt('till')} krav />
        </div>
        <Val etikett="Utgå från" varde={f.efter} satt={satt('efter')} tomtext={null}
          poster={[
            { varde: 'utfall', text: 'Föregående periods utfall' },
            { varde: 'budget', text: 'En tidigare budget' },
            { varde: 'tom', text: 'Tom budget' },
          ]} />
        {f.efter === 'budget' && (
          <Val etikett="Vilken budget" varde={f.efter_id} satt={satt('efter_id')}
            poster={budgetar.map((b) => ({ varde: String(b.id), text: b.beteckning }))} />
        )}
        {f.efter === 'utfall' && (
          <div className="meddelande info liten">
            Posterna fylls i med vad som faktiskt hände samma period ett år tidigare. Det är den
            siffran man annars sitter och skriver av ur bokföringen rad för rad.
          </div>
        )}
        {!!budgetar.length && (
          <Val etikett="Ersätter (reviderad budget)" varde={f.ersatter_id} satt={satt('ersatter_id')}
            tomtext="– ingen –"
            poster={budgetar.filter((b) => b.status !== 'ersatt')
              .map((b) => ({ varde: String(b.id), text: b.beteckning }))} />
        )}
      </div>
    </Lada>
  );
}
