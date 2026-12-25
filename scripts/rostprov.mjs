#!/usr/bin/env node
/**
 * Röstprov: talar in manuset med husets TTS och mäter vad appen hör.
 *
 * VARFÖR. Fyra vägar i Backis gör text av tal – snöronden, mobilknappen,
 * driftjournalen och idélådan – och fram till nu har ingen av dem hört en
 * mänsklig mening. Testsviten skickar slumpbytes mot en stängd router,
 * vilket provar rutten men inte örat. Det här provar örat.
 *
 * Kedjan är den riktiga hela vägen: Piper (127.0.0.1:8082) talar in
 * manuset, ljudet läggs på disk som riktiga filer, och samma STT-router
 * som driften använder (127.0.0.1:8084) skriver av det. Inget moln, inget
 * stubbat lager. Går någon länk ner säger provet det i klartext i stället
 * för att tyst mäta ingenting.
 *
 *   node scripts/rostprov.mjs                      # örat: syntes + avskrift
 *   node scripts/rostprov.mjs --modell=kb-sv,large-v3
 *   node scripts/rostprov.mjs --rost=alla          # tre röster i stället för en
 *   node scripts/rostprov.mjs --bas=http://127.0.0.1:8492  # hela vägen genom appen
 *   node scripts/rostprov.mjs --bas=… --som=jonas --losen=hak
 *   node scripts/rostprov.mjs --bara=jour          # bara rader vars id matchar
 *
 * Ljudet hamnar under `data/rostprov/` och återanvänds mellan körningar –
 * nyckeln är texten, rösten och tempot, så en ändrad rad talas om och en
 * oförändrad inte. `--om` tvingar ny syntes.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANUS } from './rostmanus.mjs';
// Samma lagning som servern gör av avskriften – annars mäter provet en
// text ingen användare någonsin ser.
import { laga } from '../server/tal.mjs';

const ROT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LJUD = join(ROT, 'data', 'rostprov');

const TTS = process.env.HAK_TTS_URL || 'http://127.0.0.1:8082/v1/audio/speech';
const STT = process.env.HAK_STT_URL || 'http://127.0.0.1:8084/v1/audio/transcriptions';

const ROSTER = {
  kvinna: 'sv_SE-lisa-medium',
  kvinna2: 'sv_SE-alma-medium',
  man: 'sv_SE-nst-medium',
};

const flagga = (namn, fall) => {
  const t = process.argv.find((a) => a.startsWith(`--${namn}=`));
  return t ? t.split('=').slice(1).join('=') : fall;
};
const finns = (namn) => process.argv.includes(`--${namn}`);

// ---------------------------------------------------------------- jämförelse

/**
 * Sifferorden tillbaka till siffror.
 *
 * Whisper skriver "4" där manuset säger "fyra", och det är inget fel –
 * det är samma yttrande. Utan den här översättningen hade varje mätvärde
 * i manuset räknats som ett avskrivningsfel och provet mätt
 * normaliseringsstil i stället för hörsel.
 */
const TAL = {
  noll: 0, en: 1, ett: 1, en_: 1, två: 2, tre: 3, fyra: 4, fem: 5, sex: 6, sju: 7,
  åtta: 8, nio: 9, tio: 10, elva: 11, tolv: 12, tretton: 13, fjorton: 14, femton: 15,
  sexton: 16, sjutton: 17, arton: 18, nitton: 19, tjugo: 20, trettio: 30, fyrtio: 40,
  femtio: 50, sextio: 60, sjuttio: 70, åttio: 80, nittio: 90, hundra: 100, tusen: 1000,
};
for (const [tio, n] of Object.entries({ tjugo: 20, trettio: 30, fyrtio: 40, femtio: 50, sextio: 60, sjuttio: 70, åttio: 80, nittio: 90 }))
  for (const [ental, e] of Object.entries({ ett: 1, en: 1, två: 2, tre: 3, fyra: 4, fem: 5, sex: 6, sju: 7, åtta: 8, nio: 9 }))
    TAL[`${tio}${ental}`] = n + e;

/** Jämförbar form: gemener, utan skiljetecken, sifferord som siffror. */
export function jamnad(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[.,!?;:«»"'()–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((o) => (o in TAL ? String(TAL[o]) : o))
    .map((o) => (o === 'igår' ? 'i går' : o === 'ikväll' ? 'i kväll' : o))
    .join(' ')
    .replace(/\s+/g, ' ');
}

/** Ordfelsprocent: Levenshtein på ordnivå, delat med facits längd. */
export function ordfel(facit, hord) {
  const a = jamnad(facit).split(' ');
  const b = jamnad(hord).split(' ');
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = a[i - 1] === b[j - 1]
        ? d[i - 1][j - 1]
        : 1 + Math.min(d[i - 1][j - 1], d[i - 1][j], d[i][j - 1]);
  return { fel: d[a.length][b.length], ord: a.length, andel: d[a.length][b.length] / a.length };
}

/** Nyckelorden som inte överlevde avskriften. */
const tappade = (rad, hord) => {
  const h = jamnad(hord);
  return (rad.nyckelord || []).filter((n) => !h.includes(jamnad(n)));
};

// ---------------------------------------------------------------- kedjan

async function tala(text, rost, tempo) {
  const nyckel = createHash('sha256').update(`${text}|${rost}|${tempo}`).digest('hex').slice(0, 16);
  const fil = join(LJUD, `${nyckel}.wav`);
  if (existsSync(fil) && !finns('om')) return { fil, bytes: readFileSync(fil), cachad: true };
  const r = await fetch(TTS, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ input: text, voice: rost, speed: tempo, response_format: 'wav' }),
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) throw new Error(`TTS ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const bytes = Buffer.from(await r.arrayBuffer());
  mkdirSync(LJUD, { recursive: true });
  writeFileSync(fil, bytes);
  return { fil, bytes, cachad: false };
}

async function skriv_av(bytes, modell, filnamn = 'prov.wav') {
  const form = new FormData();
  form.append('file', new Blob([bytes]), filnamn);
  form.append('model', modell);
  form.append('language', 'sv');
  form.append('response_format', 'json');
  const r = await fetch(STT, { method: 'POST', body: form, signal: AbortSignal.timeout(600000) });
  if (!r.ok) throw new Error(`STT ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const d = await r.json();
  return laga(d.text || d.transcript || '');
}

// ---------------------------------------------------------------- appvägen

/** Loggar in mot en provserver och ger kakan. */
async function loggaIn(bas, anvandarnamn, losenord = 'hak') {
  const r = await fetch(`${bas}/api/logga-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hak': '1' },
    body: JSON.stringify({ anvandarnamn, losenord }),
  });
  if (!r.ok) throw new Error(`inloggning ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (r.headers.getSetCookie?.() || []).map((k) => k.split(';')[0]).join('; ');
}

const dataUrl = (bytes) => `data:audio/wav;base64,${bytes.toString('base64')}`;

/** Skickar en rad genom den väg den hör hemma i, och ger appens svar. */
async function genomAppen(bas, kaka, rad, bytes) {
  const huvud = { 'x-hak': '1', cookie: kaka };
  if (rad.vag === 'mobil') {
    const r = await fetch(`${bas}/api/snorond/ljud?kalla=mobil`, {
      method: 'POST',
      headers: { ...huvud, 'content-type': 'audio/wav' },
      body: bytes,
      signal: AbortSignal.timeout(600000),
    });
    return { kod: r.status, data: await r.json().catch(() => null) };
  }
  const vagar = {
    rond: ['/api/snorond/tal', { ljud: dataUrl(bytes), kalla: 'webb' }],
    journal: ['/api/drift/tal', { ljud: dataUrl(bytes) }],
    ide: ['/api/ideer', { ljud: dataUrl(bytes) }],
  };
  const [stig, kropp] = vagar[rad.vag];
  const r = await fetch(`${bas}${stig}`, {
    method: 'POST',
    headers: { ...huvud, 'content-type': 'application/json' },
    body: JSON.stringify(kropp),
    signal: AbortSignal.timeout(600000),
  });
  return { kod: r.status, data: await r.json().catch(() => null) };
}

/** Transkriptet ur appens svar, oavsett vilken väg det kom. */
const transkriptUr = (svar) =>
  svar?.data?.transkript
  ?? svar?.data?.rond?.transkript
  ?? svar?.data?.post?.transkript
  ?? svar?.data?.ide?.transkript
  ?? svar?.data?.transkript
  ?? null;

// ---------------------------------------------------------------- körningen

const halsa = async (url, namn) => {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`svarade ${r.status}`);
    return true;
  } catch (e) {
    console.error(`FEL: ${namn} svarar inte (${url}): ${e.message}`);
    return false;
  }
};

const procent = (x) => `${(x * 100).toFixed(1)} %`;

async function kor() {
  const bara = flagga('bara', '');
  const rader = MANUS.filter((r) => !bara || r.id.includes(bara) || r.vag === bara);
  const roster = flagga('rost', 'kvinna') === 'alla' ? Object.values(ROSTER)
    : (ROSTER[flagga('rost', 'kvinna')] ? [ROSTER[flagga('rost', 'kvinna')]] : [flagga('rost', 'kvinna')]);
  const modeller = flagga('modell', 'kb-sv').split(',');
  const tempo = Number(flagga('tempo', '1'));
  const bas = flagga('bas', '');

  if (!(await halsa(TTS.replace(/\/v1.*/, '/health'), 'TTS (Piper)'))) process.exit(1);
  if (!(await halsa(STT.replace(/\/v1.*/, '/health'), 'STT-routern'))) process.exit(1);

  console.log(`Röstprov: ${rader.length} rader × ${roster.length} röst(er) × ${modeller.length} modell(er)`);
  console.log(`Ljud: ${LJUD}\n`);

  let kaka = null;
  if (bas) {
    kaka = await loggaIn(bas, flagga('som', 'jonas'), flagga('losen', 'hak'));
    console.log(`Inloggad mot ${bas}\n`);
  }

  const utfall = [];
  for (const rost of roster) {
    for (const modell of modeller) {
      console.log(`== ${rost}  /  ${modell} ${'='.repeat(Math.max(0, 46 - rost.length - modell.length))}`);
      for (const rad of rader) {
        const { fil, bytes, cachad } = await tala(rad.text, rost, tempo);
        const hord = await skriv_av(bytes, modell, `${rad.id}.wav`);
        const m = ordfel(rad.text, hord);
        const miss = tappade(rad, hord);
        let app = null;
        if (bas) {
          const svar = await genomAppen(bas, kaka, rad, bytes);
          app = { kod: svar.kod, transkript: transkriptUr(svar), jour: !!svar.data?.jour, rond: !!svar.data?.rond };
        }
        utfall.push({ id: rad.id, vag: rad.vag, rost, modell, fil, cachad, hord, ...m, tappade: miss, app });
        const flagg = miss.length ? `TAPPADE: ${miss.join(', ')}` : m.andel > 0.2 ? 'hög ordfelsprocent' : '';
        console.log(`  ${miss.length ? '✗' : m.andel > 0.2 ? '!' : '·'} ${rad.id.padEnd(20)} ${procent(m.andel).padStart(7)}  ${flagg}`);
        if (miss.length || m.andel > 0.2) console.log(`      hörde: ${hord}`);
        if (app && rad.vantar) {
          for (const [f, v] of Object.entries(rad.vantar))
            if (!!app[f] !== v) console.log(`      APPEN: ${f} blev ${!!app[f]}, väntat ${v}`);
        }
        if (app && app.kod >= 400) console.log(`      APPEN: ${app.kod}`);
      }
      console.log();
    }
  }

  // --- sammanfattning ---------------------------------------------------
  const per = (nyckel) => {
    const grupper = new Map();
    for (const u of utfall) {
      const k = u[nyckel];
      if (!grupper.has(k)) grupper.set(k, []);
      grupper.get(k).push(u);
    }
    return [...grupper].map(([k, v]) => [
      k,
      v.reduce((a, u) => a + u.fel, 0) / v.reduce((a, u) => a + u.ord, 0),
      v.reduce((a, u) => a + u.tappade.length, 0),
      v.reduce((a, u) => a + (u.nyckelord?.length ?? 0), 0),
    ]);
  };
  console.log('Sammanfattning');
  for (const nyckel of ['modell', 'rost', 'vag']) {
    for (const [k, wer, tapp] of per(nyckel))
      console.log(`  ${nyckel.padEnd(7)} ${String(k).padEnd(22)} ordfel ${procent(wer).padStart(7)}   tappade nyckelord ${tapp}`);
  }
  const rapport = join(LJUD, 'rapport.json');
  writeFileSync(rapport, JSON.stringify(utfall, null, 1));
  console.log(`\nRapport: ${rapport}`);
}

if (process.argv[1] && process.argv[1].endsWith('rostprov.mjs')) await kor();
