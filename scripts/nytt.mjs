// Bygger "Nytt i Backis" ur git-historiken.
//
//   node scripts/nytt.mjs
//
// Commit-meddelandena i det här repot är skrivna som berättelser: vad som
// var fel, varför det spelade roll, och vad som gjordes. Det är redan en
// ändringslogg – den har bara aldrig visats för någon som inte läser git.
//
// Därför genereras loggen i stället för att skrivas två gånger. En
// handskriven lista vid sidan av historiken skulle sluta stämma första
// veckan någon hade bråttom.
//
// Resultatet är en JSON-fil som klienten läser. Servern behöver därmed
// inte ha git installerat, och sidan går lika fort som vilken annan.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UT = join(ROT, 'web', 'delad', 'nytt.json');

// Skiljetecken som inte kan stå i ett commit-meddelande.
const POST = '\u0001POST\u0001';
const FALT = '\u0002';

/**
 * Vilken del av systemet en ändring rör.
 *
 * Avgörs av filerna som ändrats, inte av vad meddelandet säger. Texten
 * kan ljuga eller utelämna; filerna kan inte.
 */
const OMRADEN = [
  [/^android\//, 'Android-appen'],
  [/skipass|liftkort|liftregler|svep/, 'Liftkort'],
  [/jour/, 'Jour'],
  [/bemanning|autoplan|pass/, 'Bemanning'],
  [/fik|kiosk|kassa/, 'Kiosk'],
  [/uthyrning|hyres/, 'Uthyrning'],
  [/bokforing|ekonomi|planbok|pengar|utlagg/, 'Ekonomi'],
  [/checklist|rond|kontroll/, 'Checklistor'],
  [/sno(laggning|plan|rond|teknik)|vader|givare/, 'Snöläggning'],
  [/underhall|komponent|service|reservdel/, 'Underhåll'],
  [/incident/, 'Incidenter'],
  [/arende/, 'Ärenden'],
  [/behorighet|tilltrade|auth|provinlogg|register/, 'Behörigheter'],
  [/forening|medlem|traning|evenemang|samakning/, 'Föreningen'],
  [/projekt|ide/, 'Projektsidan'],
  [/rapport|oversikt/, 'Rapporter'],
  [/drift|schema\.sql|db\.mjs|index\.mjs|caddy|systemd/, 'Driften'],
  [/docs\//, 'Dokumentation'],
  [/tests?\/|sim\//, 'Provning'],
];

/**
 * Vad slags ändring det är.
 *
 * Ordningen är med flit: en commit som både lagar ett säkerhetshål och
 * lägger till en funktion ska stå som säkerhet, för det är det som folk
 * behöver veta.
 */
/**
 * En commit får säga sitt eget slag med raden `Nytt: sakerhet`.
 *
 * Heuristiken nedan är bra men inte exakt, och det går inte att göra
 * exakt: om en ändring är "ett fel som rättas" eller "en funktion som
 * tillkommer" är ibland en bedömning. Den som skriver committen vet.
 */
function uttalatSlag(text) {
  const m = /^Nytt:\s*(nyhet|rattning|sakerhet)\s*$/im.exec(text);
  return m ? m[1].toLowerCase() : null;
}

function slag(rubrik, text) {
  const uttalat = uttalatSlag(text);
  if (uttalat) return uttalat;
  const allt = `${rubrik}\n${text}`.toLowerCase();

  // Säkerhet kräver att någon KUNDE göra något hen inte skulle. Orden
  // "behörighet" och "spärr" ensamma räcker inte – de står i varannan
  // commit i det här repot, eftersom behörigheter är en del av vad
  // systemet gör. Den som filtrerar på Säkerhet vill se hålen, inte
  // varje gång ordet nämnts.
  const hal = [
    /\b(kunde|gick att|går att)\b[^.]{0,80}\b(logga in|komma åt|läsa|ändra|ta över|skapa ett admin|handla|betala|dra pengar)/,
    /behörighetshål|säkerhetshål|eskaler|obehörig|komma åt andras|andras pengar|i klartext/,
    /lösenord(et)? (står|låg|fanns|kunde)|hemlighet(en)? (låg|fanns)|nyckel (låg|fanns|bar)/,
    /läck(er|te|an)|röjde|stod öppen|på vid gavel/,
  ];
  if (hal.some((r) => r.test(allt))) return 'sakerhet';

  // Rättning: något var fel och är nu rätt. Prövas mot rubriken i
  // första hand – kroppen i det här repot förklarar ofta ett tidigare
  // fel även när ändringen i sig är en nyhet.
  const fel = [
    /gick inte|går inte att|fungerade inte|kraschade|räknade fel|stämde inte|visade fel/,
    /\brättar?\b|\blagar?\b|\bbugg(en|ar)?\b|föll på|tappade|försvann|dubbel(räknade|bokförde)/,
  ];
  if (fel.some((r) => r.test(rubrik.toLowerCase()))) return 'rattning';
  // I kroppen krävs ett tydligare uttryck för att det var ett fel.
  if (/^\s*(ett|två|tre|fyra|fem|sex|sju|åtta|nio|tio|\d+)\s+(fel|buggar|brister)\b/m.test(allt)) return 'rattning';
  if (/\bfelet\b|\bbuggen\b|hålet:/.test(allt)) return 'rattning';

  return 'nyhet';
}

const SLAGNAMN = { nyhet: 'Nytt', rattning: 'Rättat', sakerhet: 'Säkerhet' };

/** Raderna som hör till verktyget och inte till läsaren. */
const AVSLUT = /^(Co-Authored-By:|Claude-Session:|Nytt:|🤖 Generated with|https:\/\/claude\.ai\/code)/;

function stada(kropp) {
  return kropp
    .split('\n')
    .filter((r) => !AVSLUT.test(r.trim()))
    .join('\n')
    .trim();
}

/**
 * Bryter kroppen i stycken.
 *
 * Commit-kroppar är radbrutna vid ~72 tecken för gits skull. På en
 * webbsida blir det taggiga rader mitt i meningar, så raderna fogas ihop
 * inom varje stycke och blanka rader blir styckegränser. Rubrikrader i
 * versaler (som "VERIFIERAT") behålls som egna stycken.
 */
function stycken(kropp) {
  return kropp
    .split(/\n\s*\n/)
    .map((s) => s.split('\n').map((r) => r.trim()).join(' ').trim())
    .filter(Boolean);
}

function omrade(filer) {
  const traffar = new Map();
  for (const f of filer) {
    for (const [monster, namn] of OMRADEN) {
      if (monster.test(f)) {
        traffar.set(namn, (traffar.get(namn) || 0) + 1);
        break;
      }
    }
  }
  if (!traffar.size) return null;
  // Det område flest ändrade filer hör till. Står det lika vinner det
  // som står först i listan, alltså det mest specifika.
  return [...traffar].sort((a, b) => b[1] - a[1])[0][0];
}

const ut = execFileSync('git', [
  'log', '--no-merges', `--format=${POST}%H${FALT}%ad${FALT}%s${FALT}%b${FALT}`, '--date=short',
  '--name-only',
], { cwd: ROT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const poster = [];
for (const bit of ut.split(POST)) {
  if (!bit.trim()) continue;
  const [hash, datum, rubrik, kropp, filtext = ''] = bit.split(FALT);
  const filer = filtext.split('\n').map((r) => r.trim()).filter(Boolean);
  const text = stada(kropp || '');
  poster.push({
    id: hash.slice(0, 7),
    datum,
    typ: slag(rubrik, text),
    omrade: omrade(filer) || 'Backis',
    rubrik: rubrik.trim(),
    stycken: stycken(text),
    filer: filer.length,
  });
}

writeFileSync(UT, `${JSON.stringify(poster, null, 2)}\n`);
const per = (t) => poster.filter((p) => p.typ === t).length;
console.log(
  `${poster.length} poster till ${UT.replace(ROT + '/', '')}\n` +
  `  ${per('nyhet')} nytt · ${per('rattning')} rättat · ${per('sakerhet')} säkerhet\n` +
  `  ${poster.at(-1).datum} – ${poster[0].datum}`
);
export { SLAGNAMN };
