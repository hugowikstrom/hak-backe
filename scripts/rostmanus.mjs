/**
 * Manus för röstprovet: det folk faktiskt säger in i telefonen.
 *
 * VARFÖR DET SER UT SÅ HÄR. Backis har fyra vägar där tal blir text, och
 * ingen av dem har någonsin provats med riktigt tal. Testsviten skickar
 * tre tusen bytes slumpljud mot en avstängd STT-router och kontrollerar
 * att bytes kommer fram som bytes. Det är rätt prov för rutten och fel
 * prov för funktionen: ingen vet vad Whisper gör av "wetbulben ligger på
 * minus fyra komma fem" förrän någon säger det.
 *
 * Raderna är skrivna som TALAD svenska, inte skriven. Inga siffror, inga
 * förkortningar, inga paragraftecken – för det är inte vad en röst
 * innehåller, och ett manus med "42 000 kr" mäter talsyntesens
 * sifferuppläsning i stället för appens öra.
 *
 * `nyckelord` är det som MÅSTE överleva för att posten ska vara värd
 * något för den som läser den efteråt. Ett transkript får gärna tappa
 * "liksom" och "alltså". Tappar det "snökanon fyra" är ronden förlorad.
 *
 * `vag` säger vilken av de fyra vägarna raden hör hemma i:
 *   rond     POST /api/snorond/tal   (data-URL, webb)
 *   mobil    POST /api/snorond/ljud  (rått ljud, mobilens knapp)
 *   journal  POST /api/drift/tal      (ljud → förslag → människa)
 *   ide      POST /api/ideer         (vem som helst, även gäst)
 */

export const MANUS = [
  // --- ronder: det vanliga, sagt som det sägs -------------------------
  {
    id: 'rond-kall-morgon',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Nu är klockan halv sex på morgonen och det är minus sju grader uppe '
      + 'vid toppstationen. Wetbulben ligger på minus åtta. Vi kör snökanonerna '
      + 'i Storbacken för fullt.',
    nyckelord: ['minus sju', 'minus åtta', 'snökanon', 'Storbacken'],
  },
  {
    id: 'rond-blot',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Det har blivit för blött. Plus en grad och nittio procent luftfuktighet, '
      + 'så jag stänger av lanserna i nedre delen och låter de två översta stå kvar.',
    nyckelord: ['plus en grad', 'nittio procent', 'lans'],
  },
  {
    id: 'rond-fynd-skoter',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Pistmaskinen drar åt vänster när jag backar och det läcker hydraulolja '
      + 'under vänstra bandet. Den behöver in på verkstad innan helgen.',
    nyckelord: ['pistmaskinen', 'hydraulolja', 'verkstad'],
  },
  {
    id: 'rond-isflack',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Det ligger en stor isfläck precis nedanför liftlinjen i barnbacken. '
      + 'Jag har satt ut två käppar men den måste fräsas upp i morgon bitti.',
    nyckelord: ['isfläck', 'liftlinjen', 'barnbacken'],
  },
  {
    id: 'rond-siffror',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Snödjupet är sextio centimeter vid starten, fyrtiofem på mitten och '
      + 'bara tjugo centimeter nere vid utloppet.',
    nyckelord: ['sextio', 'fyrtiofem', 'tjugo', 'centimeter'],
  },
  {
    id: 'rond-kort',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Allt lugnt. Ingenting att rapportera.',
    nyckelord: ['lugnt'],
  },

  // --- jour: frågan som inte är en rond --------------------------------
  {
    id: 'jour-enbart',
    vag: 'rond',
    roll: 'volontar',
    text: 'Ring jouren, tack.',
    nyckelord: ['jouren'],
    vantar: { jour: true, rond: false },
  },
  {
    id: 'jour-mitt-i',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Drivstationen i släpliften låter illa och linan hoppar ur linhjulet. '
      + 'Ring jouren, det här klarar inte jag själv.',
    nyckelord: ['drivstationen', 'linhjulet', 'jouren'],
    vantar: { jour: true, rond: true },
  },
  {
    id: 'jour-berattat',
    vag: 'rond',
    roll: 'backansvarig',
    text: 'Jag ringde jouren i går kväll om dieseln, så den saken är redan löst.',
    nyckelord: ['ringde', 'jouren', 'dieseln'],
    vantar: { jour: false, rond: true },
  },

  // --- mobilens knapp: samma tal, rått ljud ----------------------------
  {
    id: 'mobil-rond',
    vag: 'mobil',
    roll: 'backansvarig',
    text: 'Jag står vid mellanstationen nu. Minus tre grader, lätt snöfall och '
      + 'nästan ingen vind. Pistningen blev bra hela vägen ner.',
    nyckelord: ['mellanstationen', 'minus tre', 'snöfall', 'pistningen'],
  },
  {
    id: 'mobil-bradska',
    vag: 'mobil',
    roll: 'backansvarig',
    text: 'En stolpe i staketet vid utfarten är avkörd och ligger ute på vägen. '
      + 'Jag flyttar den nu men den behöver lagas på riktigt.',
    nyckelord: ['stolpe', 'staketet', 'avkörd'],
  },

  // --- driftjournalen: noteringen som blir ett förslag ------------------
  {
    id: 'journal-filter',
    vag: 'journal',
    roll: 'anlaggningsansvarig',
    text: 'Jag har bytt alla fjorton vattenfilter i pumphuset och spolat silen. '
      + 'Nästa byte bör göras om tre månader.',
    nyckelord: ['fjorton', 'vattenfilter', 'pumphuset'],
  },
  {
    id: 'journal-olja',
    vag: 'journal',
    roll: 'anlaggningsansvarig',
    text: 'Oljebytet på aggregatet är gjort, tjugo liter gick åt, och jag noterade '
      + 'att packboxen börjar svettas lite grann.',
    nyckelord: ['oljebytet', 'tjugo liter', 'packboxen'],
  },

  // --- idélådan: medlemmen som pratar in något -------------------------
  {
    id: 'ide-belysning',
    vag: 'ide',
    roll: 'medlem',
    text: 'Jag tycker att vi borde sätta upp belysning längs hela nedfarten så att '
      + 'ungarna kan åka efter skolan när det är mörkt.',
    nyckelord: ['belysning', 'nedfarten'],
  },
  {
    id: 'ide-kiosk',
    vag: 'ide',
    roll: 'medlem',
    text: 'Kan vi inte sälja varm choklad i kiosken på helgerna? Det räcker med en '
      + 'termos och en kanna, och många frågar efter det.',
    nyckelord: ['choklad', 'kiosken'],
  },
  {
    id: 'ide-lang',
    vag: 'ide',
    roll: 'medlem',
    text: 'Jag har en idé om liftkorten. I dag måste man gå in i stugan och köpa '
      + 'kort av den som sitter i kassan, och står det kö där så står folk i '
      + 'pjäxor och väntar i kylan. Om man i stället kunde köpa kortet i telefonen '
      + 'innan man åker hemifrån, och sedan bara blippa det i luckan, så skulle '
      + 'både kön och tjafset försvinna.',
    nyckelord: ['liftkorten', 'kassan', 'telefonen'],
  },
];

/** Raderna som hör till en viss väg. */
export const forVag = (vag) => MANUS.filter((r) => r.vag === vag);
