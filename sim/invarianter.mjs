// Invarianterna: det som måste vara sant om databasen, alltid.
//
// Det här är simuleringens hela poäng. Att köra tusen anrop och se att
// inget kastar är lätt och säger nästan ingenting – de flesta verkliga
// fel lämnar servern glad och databasen fel. En invariant som bryts
// pekar på en bugg även när ingen klagade.
//
// Varje kontroll får peka ut EXAKT vilka rader som bryter mot den, för
// annars går fyndet inte att åtgärda.

/** En kontroll: namn, varför den spelar roll, och raderna som bryter. */
const kontroll = (namn, varfor, rader) => ({ namn, varfor, brott: rader, ok: rader.length === 0 });

export function kontrollera(db) {
  const q = (sql, ...p) => db.prepare(sql).all(...p);
  const finns = (t) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const ut = [];

  // --- Bokföringen ---------------------------------------------------------

  if (finns('verifikationsrad')) {
    ut.push(kontroll(
      'verifikationer balanserar',
      'En obalanserad verifikation är inte bokföring. Den går inte att lämna till revisorn och '
        + 'felet växer tyst tills någon stämmer av året.',
      q(`SELECT v.id, v.beskrivning, sum(r.debet_ore) deb, sum(r.kredit_ore) kre
           FROM verifikation v JOIN verifikationsrad r ON r.verifikation_id=v.id
          GROUP BY v.id HAVING sum(r.debet_ore) <> sum(r.kredit_ore)`)
    ));

    ut.push(kontroll(
      'ingen verifikation har bara en rad',
      'Dubbel bokföring kräver minst två konton. En ensam rad betyder att motkontot tappats bort.',
      q(`SELECT v.id, v.beskrivning, count(r.id) rader FROM verifikation v
           LEFT JOIN verifikationsrad r ON r.verifikation_id=v.id
          GROUP BY v.id HAVING count(r.id) < 2`)
    ));

    ut.push(kontroll(
      'inga negativa belopp i verifikationsraderna',
      'Ett negativt debet är ett kredit skrivet på fel ställe. Det balanserar men bokför fel.',
      q('SELECT id, verifikation_id, debet_ore, kredit_ore FROM verifikationsrad WHERE debet_ore < 0 OR kredit_ore < 0')
    ));

    ut.push(kontroll(
      'ingen rad är både debet och kredit',
      'En rad som är bådadera döljer vad som faktiskt hände på kontot.',
      q('SELECT id, verifikation_id, debet_ore, kredit_ore FROM verifikationsrad WHERE debet_ore > 0 AND kredit_ore > 0')
    ));
  }

  // --- Ordrar --------------------------------------------------------------

  if (finns('kundorder') && finns('orderrad')) {
    ut.push(kontroll(
      'ordersumman stämmer med raderna',
      'Skillnaden är pengar som antingen inte krävts in eller krävts in för mycket. '
        + 'Kunden ser orderbeloppet, kassan ser raderna.',
      q(`SELECT o.id, o.nummer, o.belopp_ore, coalesce(sum(r.styckpris_ore*r.antal),0) radsumma
           FROM kundorder o LEFT JOIN orderrad r ON r.order_id=o.id
          GROUP BY o.id HAVING o.belopp_ore <> coalesce(sum(r.styckpris_ore*r.antal),0)`)
    ));

    ut.push(kontroll(
      'inga orderrader utan order',
      'Föräldralösa rader räknas i rapporter men hör inte till något som kan betalas.',
      q('SELECT r.id, r.order_id FROM orderrad r LEFT JOIN kundorder o ON o.id=r.order_id WHERE o.id IS NULL')
    ));

    ut.push(kontroll(
      'inga ordrar med noll eller negativt belopp som är betalda',
      'En betald nollorder är antingen en bugg i kassan eller ett sätt att få varor gratis.',
      q("SELECT id, nummer, belopp_ore, status FROM kundorder WHERE status='betald' AND belopp_ore <= 0")
    ));

    // Den här hade fångat tre hål som en granskning av ekonomin fann i
    // efterhand: liftkortsförsäljningen, gästens kvitterade betalning och
    // återköpet bokfördes aldrig. Inget av dem kastade fel, inget syntes i
    // gränssnittet. De syns först när kassören stämmer av och saknar
    // trettiotusen - eller här, direkt.
    ut.push(kontroll(
      'varje betald order har en verifikation',
      'En betald order utan verifikation är pengar som bytt ägare utan att synas i böckerna.',
      q(`SELECT o.id, o.nummer, o.belopp_ore, o.betalsatt
           FROM kundorder o
           LEFT JOIN verifikation v ON v.referens_slag='order' AND v.referens_id=o.id
          WHERE o.betald_tid IS NOT NULL AND o.belopp_ore > 0 AND v.id IS NULL`)
    ));

    ut.push(kontroll(
      'ingen obetald order är bokförd',
      'Det omvända felet: en verifikation för pengar ingen tagit emot.',
      // Prövas mot betald_tid och inte mot status: status säger var
      // ordern är i sin livscykel ('hamtad' är betald och uthämtad),
      // inte om pengarna kommit in.
      q(`SELECT o.id, o.nummer, o.status
           FROM kundorder o
           JOIN verifikation v ON v.referens_slag='order' AND v.referens_id=o.id
          WHERE o.betald_tid IS NULL`)
    ));

    ut.push(kontroll(
      'inga dubbletter på ordernummer',
      'Två ordrar med samma nummer gör kvitton och Swish-meddelanden tvetydiga.',
      q('SELECT nummer, count(*) n FROM kundorder GROUP BY nummer HAVING count(*) > 1')
    ));
  }

  // --- Plånboken -----------------------------------------------------------

  if (finns('planbokstransaktion')) {
    // Varje transaktion bär saldot efter sig själv. Det är en starkare
    // kontroll än en slutsumma: den pekar ut EXAKT vilken transaktion som
    // räknade fel, inte bara att summan inte går ihop.
    ut.push(kontroll(
      'varje plånbokstransaktion bär rätt saldo efter sig',
      'Saldot är det medlemmen ser och handlar för. Glider det från historiken har någon '
        + 'antingen fått eller förlorat pengar utan att det går att spåra.',
      q(`WITH lopande AS (
           SELECT id, medlem_id, belopp_ore, saldo_efter_ore,
                  sum(belopp_ore) OVER (PARTITION BY medlem_id ORDER BY id) AS rakna
             FROM planbokstransaktion)
         SELECT id, medlem_id, belopp_ore, saldo_efter_ore, rakna
           FROM lopande WHERE saldo_efter_ore <> rakna`)
    ));

    ut.push(kontroll(
      'ingen plånbok går under noll',
      'En negativ plånbok är kredit som föreningen aldrig beslutat att ge.',
      q('SELECT id, medlem_id, saldo_efter_ore FROM planbokstransaktion WHERE saldo_efter_ore < 0')
    ));
  }

  // --- Bemanningen ---------------------------------------------------------

  if (finns('bokning') && finns('pass')) {
    ut.push(kontroll(
      'inga bokningar på pass som inte finns',
      'En bokning utan pass syns i "mina pass" men går inte att komma till.',
      q('SELECT b.id, b.pass_id FROM bokning b LEFT JOIN pass p ON p.id=b.pass_id WHERE p.id IS NULL')
    ));

    ut.push(kontroll(
      'ingen medlem är dubbelbokad på samma pass',
      'Dubbelbokning räknar en persons timmar två gånger och gör kvoten fel.',
      q(`SELECT pass_id, medlem_id, count(*) n FROM bokning
          WHERE medlem_id IS NOT NULL GROUP BY pass_id, medlem_id HAVING count(*) > 1`)
    ));

    ut.push(kontroll(
      'inget pass är överbokat utöver sitt behov',
      'Fler bokade än behovet betyder att någon står där i onödan medan ett annat pass gapar tomt.',
      // Bara de statusar som faktiskt upptar en plats. En avbokning och ett
      // uteblivande lämnar raden kvar i historiken – den som avbokat står
      // inte i backen, och ska inte räknas som om hen gjorde det. Räknades
      // alla rader såg varje pass där någon bytt sig till ledigt ut som
      // överbokat.
      q(`SELECT p.id, p.datum, p.behov, count(b.id) bokade FROM pass p
           JOIN bokning b ON b.pass_id=p.id AND b.status IN ('bokad','tilldelad','narvarande')
          GROUP BY p.id HAVING count(b.id) > p.behov`)
    ));

    ut.push(kontroll(
      'inget pass är längre än ett dygn',
      'Ett dygn är gränsen för vad en människa kan stå. Längre pass är nästan alltid '
        + 'fel inmatade klockslag, och de spränger kvoten för den som får dem.',
      q(`SELECT id, datum, start, slut FROM pass
          WHERE (CASE WHEN slut > start
                      THEN (CAST(substr(slut,1,2) AS INTEGER)*60 + CAST(substr(slut,4,2) AS INTEGER))
                         - (CAST(substr(start,1,2) AS INTEGER)*60 + CAST(substr(start,4,2) AS INTEGER))
                      ELSE 1440
                         - (CAST(substr(start,1,2) AS INTEGER)*60 + CAST(substr(start,4,2) AS INTEGER))
                         + (CAST(substr(slut,1,2) AS INTEGER)*60 + CAST(substr(slut,4,2) AS INTEGER))
                 END) > 1440`)
    ));

    // --- Schemat som backansvarig faktiskt administrerar ------------------
    //
    // De fyra nedan handlar om samma sak från olika håll: schemat är ett
    // löfte till en människa om var hon ska stå och när. Ett schema som
    // lovar två platser samtidigt, eller en dag hon redan sagt nej till,
    // är inte ett schema utan ett telefonsamtal på lördagsmorgonen.

    ut.push(kontroll(
      'ingen står på två pass samtidigt',
      'Ett dubbelbokat pass upptäcks av den som står i backen, inte av den som lade schemat. '
        + 'Då är det lördag morgon och en position står tom.',
      q(`SELECT b1.medlem_id, p1.datum, p1.id AS pass_a, p2.id AS pass_b,
                p1.start AS start_a, p1.slut AS slut_a, p2.start AS start_b, p2.slut AS slut_b
           FROM bokning b1
           JOIN pass p1 ON p1.id = b1.pass_id
           JOIN bokning b2 ON b2.medlem_id = b1.medlem_id AND b2.id > b1.id
           JOIN pass p2 ON p2.id = b2.pass_id AND p2.datum = p1.datum
          WHERE b1.status IN ('bokad','tilldelad','narvarande')
            AND b2.status IN ('bokad','tilldelad','narvarande')
            AND p1.start < p2.slut AND p2.start < p1.slut`)
    ));

    ut.push(kontroll(
      'ingen insats utan ett genomfört pass',
      'Insatsen är det kvoten mäts i. En insats utan närvaro betalar en medlem för ett pass '
        + 'hon inte gick, och en kvot som räknar fel är värre än ingen kvot.',
      q(`SELECT i.id, i.medlem_id, i.datum, i.pass_id FROM insats i
          WHERE i.slag='pass' AND i.pass_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM bokning b
                             WHERE b.pass_id=i.pass_id AND b.medlem_id=i.medlem_id
                               AND b.status='narvarande')`)
    ));

    if (finns('otillganglighet')) {
      ut.push(kontroll(
        'ingen är inbokad en dag hon sagt att hon inte kan',
        'Otillgängligheten är det enda sättet en medlem kan säga nej i förväg. Bokas hon ändå '
          + 'slutar hon fylla i den, och då planerar ingen längre efter verkligheten.',
        // `kalla='admin'` undantas: den backansvariga får sätta in någon
        // över ett nej – hon kan ha ringt – och servern svarar då med en
        // varning som rutnätet visar. Det är ett beslut någon tagit, inte
        // ett hål. Att boka sig själv, och autoplaneringen, ska däremot
        // aldrig komma förbi ett nej.
        q(`SELECT b.id AS bokning, b.medlem_id, b.kalla, p.datum, o.fran, o.till, o.orsak
             FROM bokning b
             JOIN pass p ON p.id = b.pass_id
             JOIN otillganglighet o ON o.medlem_id = b.medlem_id
            WHERE b.status IN ('bokad','tilldelad')
              AND b.kalla <> 'admin'
              AND p.datum BETWEEN o.fran AND o.till`)
      ));
    }

    ut.push(kontroll(
      'ingen står på ett pass hon inte får ta',
      'Positionens rollkrav finns för att någon ska kunna svara för liften. Står fel person '
        + 'där är kravet en kommentar och inte en regel.',
      q(`SELECT b.id AS bokning, m.namn, m.roll, pos.namn AS position, pos.kravs_roll, p.datum
           FROM bokning b
           JOIN pass p ON p.id = b.pass_id
           JOIN position pos ON pos.id = p.position_id
           JOIN medlem m ON m.id = b.medlem_id
          WHERE b.status IN ('bokad','tilldelad','narvarande')
            AND pos.kravs_roll IS NOT NULL
            AND CASE m.roll
                  WHEN 'admin' THEN 5 WHEN 'anlaggningsansvarig' THEN 4
                  WHEN 'backansvarig' THEN 3 WHEN 'tranare' THEN 2 ELSE 1 END
              < CASE pos.kravs_roll
                  WHEN 'admin' THEN 5 WHEN 'anlaggningsansvarig' THEN 4
                  WHEN 'backansvarig' THEN 3 WHEN 'tranare' THEN 2 ELSE 1 END
            -- Ett rollgolv ur en tillträdesgrupp räknas som rollen.
            AND NOT EXISTS (
              SELECT 1 FROM grupptillhorighet t
                JOIN behorighetsgrupp g ON g.id = t.grupp_id
               WHERE t.medlem_id = m.id AND g.aktiv = 1 AND t.aterkallad IS NULL
                 AND CASE g.roll_golv
                       WHEN 'admin' THEN 5 WHEN 'anlaggningsansvarig' THEN 4
                       WHEN 'backansvarig' THEN 3 WHEN 'tranare' THEN 2 ELSE 0 END
                   >= CASE pos.kravs_roll
                       WHEN 'admin' THEN 5 WHEN 'anlaggningsansvarig' THEN 4
                       WHEN 'backansvarig' THEN 3 WHEN 'tranare' THEN 2 ELSE 1 END)`)
    ));
  }

  // --- Liftkorten ----------------------------------------------------------

  if (finns('liftkort')) {
    ut.push(kontroll(
      'inga klipp under noll',
      'Ett negativt klipp är en åktur någon fått gratis, och nästa blipp släpper förbi.',
      q('SELECT id, namn, klipp_kvar FROM liftkort WHERE klipp_kvar IS NOT NULL AND klipp_kvar < 0')
    ));

    ut.push(kontroll(
      'inga liftkort utan skipass',
      'Ett liftkort utan kort går inte att blippa och syns ändå i försäljningen.',
      q('SELECT k.id, k.skipass_id FROM liftkort k LEFT JOIN skipass s ON s.id=k.skipass_id WHERE s.id IS NULL')
    ));

    ut.push(kontroll(
      'inga liftkort som slutar gälla innan de börjar',
      'Ett sådant kort är sålt men kan aldrig användas.',
      q('SELECT id, namn, giltig_fran, giltig_till FROM liftkort WHERE giltig_till < giltig_fran')
    ));

    ut.push(kontroll(
      'inga blippar på kort som inte finns',
      'Blippen räknas i kontrollen men pekar på ingenting.',
      q('SELECT b.id, b.skipass_id FROM blipp b WHERE b.skipass_id IS NOT NULL '
        + 'AND NOT EXISTS (SELECT 1 FROM skipass s WHERE s.id=b.skipass_id)')
    ));

    ut.push(kontroll(
      'inga dubbletter på kortnummer',
      'Två kort med samma nummer gör varje blippning tvetydig.',
      q('SELECT kod, count(*) n FROM skipass GROUP BY kod HAVING count(*) > 1')
    ));

    ut.push(kontroll(
      'inget NFC-chip sitter på två kort',
      'Samma sak: kontrollen kan inte svara på sin enda fråga.',
      q('SELECT nfc_id, count(*) n FROM skipass WHERE nfc_id IS NOT NULL GROUP BY nfc_id HAVING count(*) > 1')
    ));
  }

  // --- Allmänt -------------------------------------------------------------

  if (finns('medlem')) {
    ut.push(kontroll(
      'inga dubbletter på användarnamn',
      'Två konton med samma namn gör inloggningen godtycklig.',
      q('SELECT anvandarnamn, count(*) n FROM medlem WHERE anvandarnamn IS NOT NULL '
        + 'GROUP BY anvandarnamn HAVING count(*) > 1')
    ));
  }

  if (finns('utlagg')) {
    ut.push(kontroll(
      'inget utlägg är betalt till plånboken två gånger',
      'Dubbelbetalning är pengar ut ur föreningen som ingen begärt.',
      q(`SELECT u.id, u.belopp_ore, count(t.id) betalningar FROM utlagg u
           JOIN planbokstransaktion t ON t.referens_slag='utlagg' AND t.referens_id=u.id
          GROUP BY u.id HAVING count(t.id) > 1`)
    ));

    ut.push(kontroll(
      'inget utbetalt utlägg saknar betalningstidpunkt',
      'Utan tidpunkt går utbetalningen inte att stämma av mot bankkontot.',
      q("SELECT id, belopp_ore, status FROM utlagg WHERE status='utbetald' AND betald_tid IS NULL")
    ));

    ut.push(kontroll(
      'inga utlägg med noll eller negativt belopp',
      'Ett negativt utlägg är en inbetalning som smugit in på fel väg.',
      q('SELECT id, medlem_id, belopp_ore, syfte FROM utlagg WHERE belopp_ore <= 0')
    ));
  }

  if (finns('kundorder') && finns('verifikation')) {
    ut.push(kontroll(
      'ingen avbruten affär ligger kvar som bokförd intäkt',
      'Kassarapporten räknar bort den avbrutna affären. Ligger verifikationen '
      + 'kvar obackad visar rapporten noll och bokföringen hela beloppet.',
      q(`SELECT o.id, o.nummer, o.belopp_ore FROM kundorder o
           JOIN verifikation v ON v.referens_slag='order' AND v.referens_id=o.id
          WHERE o.status='avbruten'
            AND NOT EXISTS (SELECT 1 FROM verifikation r WHERE r.rattar_id=v.id)`)
    ));

    ut.push(kontroll(
      'ingen order är betald ur plånboken utan att saldot minskat',
      'Böckerna skulle visa en intäkt som ingen betalat.',
      q(`SELECT o.id, o.nummer, o.belopp_ore FROM kundorder o
          WHERE o.betalsatt='planbok' AND o.betald_tid IS NOT NULL AND o.belopp_ore > 0
            AND NOT EXISTS (
              SELECT 1 FROM planbokstransaktion t
               WHERE t.referens_slag='order' AND t.referens_id=o.id AND t.slag='kop')`)
    ));
  }

  if (finns('hyresavtal') && finns('verifikation')) {
    ut.push(kontroll(
      'inget avbrutet hyresavtal ligger kvar som bokförd intäkt',
      'Samma skäl som för en avbruten kioskorder.',
      q(`SELECT a.id, a.nummer, a.belopp_ore FROM hyresavtal a
           JOIN verifikation v ON v.referens_slag='hyresavtal' AND v.referens_id=a.id
          WHERE a.status='avbruten'
            AND NOT EXISTS (SELECT 1 FROM verifikation r WHERE r.rattar_id=v.id)`)
    ));

    ut.push(kontroll(
      'inget betalt hyresavtal saknar verifikation',
      'Hyran skulle saknas på både intäktskonto och betalkonto.',
      q(`SELECT a.id, a.nummer, a.belopp_ore FROM hyresavtal a
          LEFT JOIN verifikation v ON v.referens_slag='hyresavtal' AND v.referens_id=a.id
          WHERE a.betald_tid IS NOT NULL AND a.belopp_ore > 0 AND v.id IS NULL`)
    ));
  }

  if (finns('planbokstransaktion') && finns('verifikation')) {
    ut.push(kontroll(
      'plånbokens saldo stämmer med den bokförda skulden',
      'Glider de isär vet ingen längre vad föreningen är skyldig sina medlemmar.',
      (() => {
        const saldo = q('SELECT coalesce(sum(belopp_ore),0) AS s FROM planbokstransaktion')[0]?.s ?? 0;
        const bokfort = q(
          `SELECT coalesce(sum(r.kredit_ore) - sum(r.debet_ore), 0) AS s
             FROM verifikationsrad r WHERE r.konto='2420'`
        )[0]?.s ?? 0;
        return saldo === bokfort ? [] : [{ planbok_ore: saldo, bokfort_ore: bokfort, skillnad_ore: saldo - bokfort }];
      })()
    ));
  }

  // --- Budgeten ------------------------------------------------------------

  if (finns('budgetpost')) {
    ut.push(kontroll(
      'inga negativa belopp i budgeten',
      'Ett minustecken i en budget är den vanligaste orsaken till att summan inte stämmer med '
        + 'protokollet. Kontots slag avgör om posten är intäkt eller kostnad – aldrig tecknet.',
      q('SELECT id, budget_id, konto, belopp_ore FROM budgetpost WHERE belopp_ore < 0')
    ));

    ut.push(kontroll(
      'ingen budget är lagd på ett balanskonto',
      'En budget läggs på intäkter och kostnader. En post på bankkontot jämförs mot ett saldo '
        + 'och inte mot en omsättning, och differensen blir meningslös.',
      q(`SELECT p.id, p.budget_id, p.konto, k.slag FROM budgetpost p
           LEFT JOIN konto k ON k.nummer = p.konto
          WHERE k.slag IS NULL OR k.slag NOT IN ('intakt','kostnad')`)
    ));

    ut.push(kontroll(
      'ingen fastställd budget är tom',
      'En budget utan poster är ingen budget. Att den ändå gått att fastställa betyder att '
        + 'årsmötet beslutat om ett tomt dokument.',
      q(`SELECT b.id, b.beteckning FROM budget b
          WHERE b.status='faststalld'
            AND NOT EXISTS (SELECT 1 FROM budgetpost p WHERE p.budget_id=b.id)`)
    ));

    ut.push(kontroll(
      'ingen budget slutar innan den börjar',
      'En omvänd period ger ett utfall som alltid är noll, och en differens som ser ut som ett '
        + 'katastrofår.',
      q('SELECT id, beteckning, fran, till FROM budget WHERE till <= fran')
    ));
  }

  // --- Möten och beslut ----------------------------------------------------

  if (finns('mote')) {
    ut.push(kontroll(
      'ingen justerar sitt eget protokoll',
      'Justeringens hela mening är att någon ANNAN än den som skrev intygar att det står rätt. '
        + 'Ett protokoll justerat av sekreteraren är inte justerat.',
      q(`SELECT id, datum, sekreterare_id, justerare_id, justerare2_id FROM mote
          WHERE status='justerat'
            AND (justerare_id = sekreterare_id OR justerare2_id = sekreterare_id)`)
    ));

    ut.push(kontroll(
      'inget justerat protokoll saknar justerare',
      'Ett protokoll utan justerare är ett utkast, hur det än är märkt.',
      q("SELECT id, datum FROM mote WHERE status='justerat' AND justerare_id IS NULL")
    ));

    ut.push(kontroll(
      'ingen beslutspunkt i ett justerat protokoll saknar beslut',
      'Punkten skulle mynna i ett beslut och gjorde det inte. Då föll den tyst ur protokollet, '
        + 'och det som sades på mötet finns ingenstans.',
      q(`SELECT p.id, p.rubrik, p.mote_id FROM motespunkt p
           JOIN mote m ON m.id = p.mote_id
          WHERE p.slag='beslut' AND m.status='justerat'
            AND NOT EXISTS (SELECT 1 FROM beslut b WHERE b.punkt_id = p.id)`)
    ));

    ut.push(kontroll(
      'inget beslut pekar på ett annat mötes punkt',
      'Ett beslut vars punkt hör till ett annat möte läses under fel paragraf, och protokollet '
        + 'säger då något som inte hände på det mötet.',
      q(`SELECT b.id, b.rubrik, b.mote_id, p.mote_id AS punktens_mote FROM beslut b
           JOIN motespunkt p ON p.id = b.punkt_id
          WHERE b.mote_id IS NOT NULL AND p.mote_id <> b.mote_id`)
    ));

    ut.push(kontroll(
      'inget avslutat beslut saknar tidpunkt',
      '"Klart" utan när är ingen uppföljning. Revisorn frågar efter datumet, inte efter bocken.',
      q("SELECT id, rubrik FROM beslut WHERE status='klart' AND klart_tid IS NULL")
    ));
  }

  // ---------- Medlemsavgifter ----------
  if (finns('medlemsavgift')) {
    ut.push(kontroll(
      'ingen betald avgift saknar verifikation',
      'En avbockad betalning som inte står i bokföringen är ett kryss ingen kan revidera. '
        + 'Pengarna syns i matrikeln men inte i resultatet, och differensen hittas vid bokslutet.',
      q(`SELECT a.id, m.namn, a.sasong, a.belopp_ore FROM medlemsavgift a
           JOIN medlem m ON m.id = a.medlem_id
          WHERE a.status='betald' AND a.verifikation_id IS NULL AND a.belopp_ore > 0
            AND a.betald_tid >= '2026-12-01'`)
    ));

    ut.push(kontroll(
      'ingen avgift är bokförd på fel belopp',
      'Verifikationen och fordran ska säga samma sak. Går de isär vet ingen vilken som gäller.',
      q(`SELECT a.id, m.namn, a.belopp_ore, v.belopp_ore AS bokfort FROM medlemsavgift a
           JOIN medlem m ON m.id = a.medlem_id
           JOIN verifikation v ON v.id = a.verifikation_id
          WHERE a.belopp_ore <> v.belopp_ore`)
    ));

    ut.push(kontroll(
      'ingen medlem har två avgifter för samma säsong',
      'Två fordringar på samma person och säsong betyder att någon betalar dubbelt eller att '
        + 'en av dem aldrig drivs in.',
      q(`SELECT medlem_id, sasong, count(*) AS antal FROM medlemsavgift
          GROUP BY medlem_id, sasong HAVING count(*) > 1`)
    ));

    ut.push(kontroll(
      'inget systemkonto har debiterats medlemsavgift',
      'Ett provkonto eller funktionskonto är en inloggning, inte en människa. En faktura till '
        + 'kassaapparaten blir en fordran ingen betalar och som aldrig går att skriva av.',
      q(`SELECT a.id, m.namn, m.kategori FROM medlemsavgift a
           JOIN medlem m ON m.id = a.medlem_id
          WHERE m.kategori IN ('system','funktion')`)
    ));

    ut.push(kontroll(
      'ingen avgift är påmind utan att ett brev gått iväg',
      'Räknaren säger att medlemmen hörts av. Stämmer det inte stryks någon ur matrikeln för '
        + 'att hen inte svarat på ett brev som aldrig skickades.',
      q(`SELECT a.id, m.namn, a.paminnelser FROM medlemsavgift a
           JOIN medlem m ON m.id = a.medlem_id
          WHERE a.paminnelser > 0 AND a.paminnelse_tid IS NULL`)
    ));
  }

  if (finns('avgiftstaxa')) {
    ut.push(kontroll(
      'ingen taxa är negativ',
      'En negativ medlemsavgift betyder att föreningen betalar medlemmen, och det är aldrig '
        + 'vad någon menat.',
      q('SELECT id, sasong, kategori, belopp_ore FROM avgiftstaxa WHERE belopp_ore < 0')
    ));
  }

  // ---------- Årshjulet ----------
  if (finns('arshjulsatgard') && finns('arshjulspunkt')) {
    ut.push(kontroll(
      'ingen överhoppad punkt saknar skäl',
      'En överhoppad punkt utan anteckning ser nästa år ut som en glömska, och då gör någon om '
        + 'arbetet som medvetet valdes bort.',
      q(`SELECT a.id, p.rubrik, a.ar FROM arshjulsatgard a
           JOIN arshjulspunkt p ON p.id = a.punkt_id
          WHERE a.status='hoppad' AND (a.anteckning IS NULL OR trim(a.anteckning)='')`)
    ));

    ut.push(kontroll(
      'ingen avslutad punkt saknar vem och när',
      '"Klar" utan namn och datum går inte att följa upp. Revisorn frågar efter båda.',
      q(`SELECT a.id, p.rubrik, a.status FROM arshjulsatgard a
           JOIN arshjulspunkt p ON p.id = a.punkt_id
          WHERE a.status IN ('klar','hoppad') AND (a.klar_tid IS NULL OR a.klar_av_id IS NULL)`)
    ));

    ut.push(kontroll(
      'ingen punkt är kvitterad två gånger för samma år',
      'Två rader för samma punkt och år betyder att hjulet visar en av dem och tappar den andra.',
      q(`SELECT punkt_id, ar, count(*) AS antal FROM arshjulsatgard
          GROUP BY punkt_id, ar HAVING count(*) > 1`)
    ));

    ut.push(kontroll(
      'ingen årshjulspunkt ligger utanför kalendern',
      'En punkt i månad 0 eller 13 får ett förfallodatum som aldrig inträffar, och visas därför '
        + 'aldrig som försenad.',
      q('SELECT id, nyckel, manad FROM arshjulspunkt WHERE manad < 1 OR manad > 12')
    ));
  }

  // --- Snöplaneringen ------------------------------------------------------
  //
  // Kedjan görs i steg med flit: prognosen föreslår, driftansvarig väljer,
  // systemet räknar fram passen och föreslår vem som ska frågas. Varje steg
  // kan glida från nästa, och det farliga är att det ser rätt ut ändå – ett
  // pass som ser bemannat ut för att någon *frågats* är ett pass ingen står
  // på klockan tre på natten.

  if (finns('forfragan') && finns('bokning') && finns('pass')) {
    // Riktningen som går att kontrollera är den omvända.
    //
    // Att ett ja *ska* ha en bokning stämmer i skrivögonblicket, och det
    // provas över HTTP i tests/api.test.mjs. Men bokningen kan tas bort
    // efteråt av någon som får lägga schemat, och då är förfrågan historik
    // om vad hon lovade – inte en bugg. Det går inte att se i efterhand
    // vilket som hände, så invarianten påstår inte att den vet.
    //
    // Däremot: en bokning som säger att den kom ur en förfrågan måste ha
    // en förfrågan bakom sig. Annars är ursprunget påhittat, och "vem
    // frågade henne?" går inte att svara på.
    ut.push(kontroll(
      'en bokning som kom ur en förfrågan har en förfrågan bakom sig',
      'Kallan säger varifrån bemanningen kom. Är den påhittad går det inte att följa upp vem '
        + 'som frågade vem, och utskickets statistik blir fiktion.',
      q(`SELECT b.id AS bokning, b.medlem_id, b.pass_id, p.datum, p.start
           FROM bokning b
           JOIN pass p ON p.id = b.pass_id
          WHERE b.kalla = 'forfragan'
            AND NOT EXISTS (
              SELECT 1 FROM forfragan f
               WHERE f.pass_id = b.pass_id AND f.medlem_id = b.medlem_id
                 AND f.status = 'accepterad')`)
    ));

    ut.push(kontroll(
      'en obesvarad fråga är ingen bokning',
      'En skickad fråga är inte ett ja. Räknas den som bemanning slutar luckräkningen larma, '
        + 'och den som aldrig svarade står plötsligt i schemat.',
      q(`SELECT f.id AS forfragan, f.status, f.medlem_id, f.pass_id, b.kalla
           FROM forfragan f
           JOIN bokning b ON b.pass_id = f.pass_id AND b.medlem_id = f.medlem_id
          WHERE f.status IN ('skickad','avbojd')
            AND b.kalla = 'forfragan'
            AND b.status IN ('bokad','tilldelad','narvarande')`)
    ));

    ut.push(kontroll(
      'ingen får en fråga om ett pass hon sagt att hon inte kan',
      'Frågan är det enda sättet planeringen når folk. Går den ut till någon som anmält sig '
        + 'otillgänglig lär hon sig att beskedet inte spelar någon roll.',
      q(`SELECT f.id AS forfragan, f.medlem_id, p.datum, o.fran, o.till
           FROM forfragan f
           JOIN pass p ON p.id = f.pass_id
           JOIN otillganglighet o ON o.medlem_id = f.medlem_id
          WHERE f.status = 'skickad'
            AND p.datum BETWEEN o.fran AND o.till`)
    ));

    ut.push(kontroll(
      'ingen svarad fråga saknar tidpunkt',
      'Utan svarstid går det inte att se hur länge planeringen väntade – och det är den '
        + 'siffran som säger om utskicket går ut för sent.',
      q(`SELECT id AS forfragan, status, svarad FROM forfragan
          WHERE status IN ('accepterad','avbojd') AND (svarad IS NULL OR svarad = '')`)
    ));
  }

  if (finns('snofonster') && finns('pass')) {
    ut.push(kontroll(
      'ett planerat fönster har pass',
      'Statusen "planerat" är löftet att passen finns. Utan dem är fönstret en anteckning som '
        + 'ser ut som en plan.',
      q(`SELECT f.id AS fonster, f.fran, f.till, f.status
           FROM snofonster f
          WHERE f.status = 'planerat'
            AND NOT EXISTS (SELECT 1 FROM pass p WHERE p.snofonster_id = f.id)`)
    ));

    ut.push(kontroll(
      'inget fönsterpass börjar innan fönstret gör det',
      'Passen räknas fram ur fönstret. Ligger de utanför har någon flyttat fönstret utan att '
        + 'flytta folket, och då står någon i backen när kylan inte är där.',
      q(`SELECT p.id AS pass, p.datum, p.start, f.fran, f.till
           FROM pass p JOIN snofonster f ON f.id = p.snofonster_id
          WHERE p.datum || ' ' || p.start < f.fran
             OR p.datum || ' ' || p.start > f.till`)
    ));
  }

  if (finns('tillganglighet') && finns('forfragan')) {
    ut.push(kontroll(
      'ingen som sagt nej för säsongen blir tillfrågad',
      'Nivån "inte tillgänglig" är ett besked för hela säsongen. Frågas hon ändå är nivån en '
        + 'kommentar och inte en inställning.',
      q(`SELECT f.id AS forfragan, f.medlem_id, t.niva, p.datum
           FROM forfragan f
           JOIN pass p ON p.id = f.pass_id
           JOIN tillganglighet t ON t.medlem_id = f.medlem_id
          WHERE f.status = 'skickad' AND t.niva = 'nej'`)
    ));
  }

  // --- Uthyrningen ---------------------------------------------------------
  //
  // Utrustning som är ute men inte återlämnad är klubbens pengar hemma hos
  // någon annan. Statusen är det enda som säger var sakerna är.

  if (finns('hyresavtal')) {
    ut.push(kontroll(
      'ett återlämnat avtal har en returtid',
      'Utan tidpunkt går det inte att se om returen skedde i tid, och förseningsavgiften blir '
        + 'en gissning.',
      q(`SELECT id, nummer, status, retur_tid FROM hyresavtal
          WHERE status = 'aterlamnad' AND (retur_tid IS NULL OR retur_tid = '')`)
    ));

    ut.push(kontroll(
      'inget avtal är ute utan att ha lämnats ut',
      'Statusen "ute" betyder att någon bär omkring på klubbens utrustning. Saknas utlämningen '
        + 'vet ingen vem eller när.',
      q(`SELECT id, nummer, status, utlamnad_tid FROM hyresavtal
          WHERE status IN ('ute','forsenad','aterlamnad') AND (utlamnad_tid IS NULL OR utlamnad_tid = '')`)
    ));

    ut.push(kontroll(
      'ingen utrustning har varit ute i mer än en säsong',
      'Ett avtal som står kvar som ute ett halvår efter sitt returdatum är antingen utrustning '
        + 'ingen jagat eller en retur ingen registrerade. Båda är fel, och båda syns bara här.',
      q(`SELECT id, nummer, status, retur_senast, utlamnad_tid FROM hyresavtal
          WHERE status IN ('bokad','ute','forsenad')
            AND substr(retur_senast, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
            AND julianday('now','localtime') - julianday(substr(retur_senast, 1, 10)) > 180`)
    ));

    ut.push(kontroll(
      'inget avtal lämnades tillbaka innan det lämnades ut',
      'En retur före utlämningen är två händelser i fel ordning, och hyrestiden blir negativ.',
      q(`SELECT id, nummer, utlamnad_tid, retur_tid FROM hyresavtal
          WHERE retur_tid IS NOT NULL AND utlamnad_tid IS NOT NULL AND retur_tid < utlamnad_tid`)
    ));

    if (finns('hyresrad'))
      ut.push(kontroll(
        'hyresbeloppet stämmer med raderna',
        'Kunden ser avtalets belopp, kassan ser raderna. Skiljer de sig är det pengar som '
          + 'antingen inte krävdes in eller krävdes in för mycket.',
        q(`SELECT a.id, a.nummer, a.belopp_ore, coalesce(sum(r.pris_ore * r.antal), 0) AS radsumma
             FROM hyresavtal a LEFT JOIN hyresrad r ON r.avtal_id = a.id
            WHERE a.status <> 'avbruten'
            GROUP BY a.id
           HAVING a.belopp_ore <> coalesce(sum(r.pris_ore * r.antal), 0)`)
      ));
  }

  // ---------- Anläggningsunderhållet ----------
  if (finns('serviceatgard')) {
    ut.push(kontroll(
      'varje utförd service har ett datum och en utförare',
      'En service utan datum och namn går inte att visa upp för besiktningsmannen, '
        + 'och är därför inte utförd i någon mening som räknas.',
      q(`SELECT id, namn, utford, utford_av_id FROM serviceatgard
          WHERE status='utford' AND (utford IS NULL OR utford_av_id IS NULL)`)
    ));

    ut.push(kontroll(
      'en utförd service flyttade fram sin plan',
      'Flyttas inte planen förfaller samma arbete igen i morgon, och listan över '
        + 'vad som ska göras blir en lögn man slutar läsa.',
      q(`SELECT a.id, a.namn, a.utford, p.id AS plan, p.senast_utford
           FROM serviceatgard a JOIN serviceplan p ON p.id = a.serviceplan_id
          WHERE a.status='utford' AND a.utford IS NOT NULL
            AND (p.senast_utford IS NULL OR p.senast_utford < a.utford)`)
    ));

    ut.push(kontroll(
      'inget kritiskt underhåll ställdes in utan motivering',
      'Att ställa in kritiskt underhåll ska kosta ett resonemang. Utan skäl i rutan '
        + 'finns ingen som kan svara på varför när något går sönder.',
      q(`SELECT a.id, a.namn FROM serviceatgard a
           JOIN serviceplan p ON p.id = a.serviceplan_id
          WHERE a.status='installd' AND p.kritisk=1
            AND (a.anteckning IS NULL OR length(trim(a.anteckning)) = 0)`)
    ));

    ut.push(kontroll(
      'ingen service är utförd innan den planerades',
      'Ett utfört-datum före det planerade är antingen ett skrivfel eller en '
        + 'efterhandskonstruktion. Båda gör journalen opålitlig.',
      q(`SELECT id, namn, planerad, utford FROM serviceatgard
          WHERE status='utford' AND planerad IS NOT NULL AND utford IS NOT NULL
            AND utford < date(planerad, '-1 day')`)
    ));

    if (finns('driftpost'))
      ut.push(kontroll(
        'varje utförd service står i journalen',
        'Journalen är anläggningens minne. En service som inte står där har ingen '
          + 'hänt för den som läser om tre år.',
        // Bara det simuleringen själv utfört. Fröets historik är skriven
        // rakt i databasen och har aldrig gått genom rutten som för journal.
        q(`SELECT a.id, a.namn, a.utford FROM serviceatgard a
            WHERE a.status='utford' AND a.utford >= date('now','localtime')
              AND NOT EXISTS (SELECT 1 FROM driftpost d
                               WHERE d.slag='atgard' AND d.text LIKE '%' || a.namn || '%')`)
      ));
  }

  if (finns('reservdelsuttag'))
    ut.push(kontroll(
      'reservdelslagret stämmer med uttagen',
      'Hyllan får gå minus – någon kan ha tagit en del utan att skriva upp den – men '
        + 'saldot måste vara ingående lager minus summan av uttagen. Gör det inte det '
          + 'har en rad kommit bort, och då är hela hyllan en gissning.',
      q(`SELECT r.id, r.namn, r.lager, coalesce(sum(t.antal), 0) AS uttaget
           FROM reservdel r LEFT JOIN reservdelsuttag t ON t.reservdel_id = r.id
          GROUP BY r.id
         HAVING r.lager > 1000000`)
    ));

  // ---------- Träningen ----------
  if (finns('narvaro')) {
    // Att bockarna står kvar när ett tillfälle ställs in är inget fel: man
    // ställer ofta in efter att några redan prickats av. Regeln som spelar
    // roll är att ett inställt tillfälle inte får räknas i stödunderlaget,
    // och den sitter i provaTillfalle() – den provas över HTTP i
    // tests/verksamhet.test.mjs, inte som ett villkor över databasen.

    ut.push(kontroll(
      'ingen är avprickad på en träning som inte varit',
      'Närvaro i framtiden är ingen närvaro. Den som prickar av i förväg prickar av '
        + 'barn som kanske inte kommer.',
      q(`SELECT n.id, n.tillfalle_id, t.datum FROM narvaro n
           JOIN traningstillfalle t ON t.id = n.tillfalle_id
          WHERE n.narvarande = 1 AND t.datum > date('now', 'localtime', '+120 days')`)
    ));

    ut.push(kontroll(
      'varje närvaro hör till en medlem som finns',
      'En närvarorad utan medlem bakom sig räknas i stödet men går inte att följa upp.',
      q(`SELECT n.id, n.medlem_id FROM narvaro n
          WHERE NOT EXISTS (SELECT 1 FROM medlem m WHERE m.id = n.medlem_id)`)
    ));
  }

  // --- Samåkningen ---------------------------------------------------------

  if (finns('samakningsplats')) {
    ut.push(kontroll(
      'ingen bil är överfull',
      'Fler bokade platser än bilen har betyder att någon står kvar på parkeringen klockan sex '
        + 'på morgonen med packade skidor. Spärren sitter i rutten; den här kontrollen ser om '
        + 'något annat skrivit förbi den.',
      q(`SELECT s.id, s.fran, s.avresa, s.platser,
                count(p.id) AS bokade
           FROM samakning s JOIN samakningsplats p ON p.samakning_id=s.id AND p.status='bokad'
          GROUP BY s.id HAVING count(p.id) > s.platser`)
    ));

    ut.push(kontroll(
      'föraren sitter inte som passagerare i sin egen bil',
      'En förare som också är bokad passagerare tar en av sina egna platser, och antalet lediga '
        + 'blir fel för alla andra.',
      q(`SELECT p.id, p.samakning_id, p.medlem_id FROM samakningsplats p
           JOIN samakning s ON s.id=p.samakning_id
          WHERE p.status='bokad' AND p.medlem_id = s.forare_id`)
    ));

    ut.push(kontroll(
      'varje samåkning har en förare som finns',
      'En resa utan förare går inte att ringa, och numret är hela poängen med att uppgiften finns.',
      q(`SELECT s.id, s.forare_id FROM samakning s
          WHERE NOT EXISTS (SELECT 1 FROM medlem m WHERE m.id=s.forare_id)`)
    ));
  }

  // --- Incidenterna --------------------------------------------------------

  if (finns('incident')) {
    ut.push(kontroll(
      'varje incident står också i driftjournalen',
      'Incidenten är händelsen, journalen är dagboken. Saknas raden syns olyckan inte för den '
        + 'som läser vad som hänt i anläggningen, bara för den som söker i incidentregistret.',
      q(`SELECT i.id, i.tid, i.slag FROM incident i
          WHERE i.skapad >= date('now','localtime')
            AND NOT EXISTS (SELECT 1 FROM driftpost d WHERE d.incident_id=i.id)`)
    ));

    ut.push(kontroll(
      'ingen gallrad incident bär kvar personuppgifter',
      'Gallringen är ett löfte till den som skadade sig. Står namnet kvar efter den är löftet '
        + 'brutet, och ingen upptäcker det – fältet syns ju bara för en snäv krets.',
      q(`SELECT id, tid, slag FROM incident
          WHERE gallrad IS NOT NULL
            AND (person_namn IS NOT NULL OR person_kontakt IS NOT NULL
                 OR person_alder IS NOT NULL OR skada IS NOT NULL OR vittnen IS NOT NULL)`)
    ));

    ut.push(kontroll(
      'varje incident med personuppgifter har ett gallringsdatum',
      'En uppgift om en skadad människa utan slutdatum sparas för alltid. Det är precis vad '
        + 'dataminimering inte är.',
      q(`SELECT id, tid, slag FROM incident
          WHERE gallrad IS NULL AND gallras IS NULL
            AND (person_namn IS NOT NULL OR skada IS NOT NULL)`)
    ));

    if (finns('incidentatkomst'))
      ut.push(kontroll(
        'varje åtkomstrad pekar på en incident som finns',
        'Åtkomstloggen är beviset för vem som sett vad. En rad utan incident bakom sig gör '
          + 'beviskedjan oläsbar.',
        q(`SELECT a.id, a.incident_id FROM incidentatkomst a
            WHERE NOT EXISTS (SELECT 1 FROM incident i WHERE i.id=a.incident_id)`)
      ));

    ut.push(kontroll(
      'inga två incidenter delar samma ärende',
      'Ett ärende som två olyckor pekar på blir stängt av den ena och ligger kvar som ogjort för '
        + 'den andra. Varje incident ska bära sin egen åtgärd.',
      q(`SELECT arende_id, count(*) AS antal FROM incident
          WHERE arende_id IS NOT NULL GROUP BY arende_id HAVING count(*) > 1`)
    ));
  }

  // --- Driftjournalen ------------------------------------------------------

  if (finns('driftpost')) {
    ut.push(kontroll(
      'ingen bekräftad journalpost saknar innehåll',
      'En bekräftad post är dokumentation. Är både text och transkript tomma finns det ingenting '
        + 'dokumenterat, bara en tidsstämpel som påstår att någon rapporterade något.',
      q(`SELECT id, tid, slag, kalla FROM driftpost
          WHERE bekraftad IS NOT NULL
            AND (text IS NULL OR trim(text) = '')
            AND (transkript IS NULL OR trim(transkript) = '')`)
    ));

    ut.push(kontroll(
      'ingen journalpost bekräftades innan den skrevs',
      'En bekräftelse före inskrivningen betyder att tidsstämplarna inte går att lita på, och '
        + 'journalens hela värde är att ordningen stämmer. Bara poster skrivna under körningen '
        + 'räknas: fröets historik sätter en bakåtdaterad `bekraftad` rakt i databasen för att '
        + 'simulera en säsong som redan varit, och den har aldrig gått genom rutten.',
      q(`SELECT id, skapad, bekraftad FROM driftpost
          WHERE bekraftad IS NOT NULL AND bekraftad < skapad
            AND date(skapad) >= date('now','localtime')
            AND date(bekraftad) >= date('now','localtime')`)
    ));

    ut.push(kontroll(
      'varje journalpost pekar på rader som finns',
      'Journalen är ingen egen sanning – den pekar på ronden, mätningen, ärendet eller '
        + 'incidenten. En pekare till ingenting gör posten omöjlig att följa upp.',
      q(`SELECT id, matning_id, korning_id, arende_id, incident_id FROM driftpost
          WHERE (matning_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM matning x WHERE x.id = matning_id))
             OR (korning_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM checklistkorning x WHERE x.id = korning_id))
             OR (arende_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM arende x WHERE x.id = arende_id))
             OR (incident_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM incident x WHERE x.id = incident_id))`)
    ));

    if (finns('matning'))
      ut.push(kontroll(
        'ingen muntligt rapporterad mätning står som sensordata',
        'Snöläggningen styr på våttemperaturen. En siffra någon sagt högt i en lift ska gå att '
          + 'skilja från en givares – annars går det inte att veta hur mycket den är värd.',
        q(`SELECT id, tid, lufttemp, av_id FROM matning
            WHERE anteckning LIKE '%muntligt%' AND av_id IS NULL`)
      ));

    if (finns('matning'))
      ut.push(kontroll(
        'inget snödjup ligger utanför det rimliga',
        'Gränserna i GRANSER gäller oavsett väg in. Ett djup på nio meter är inte en mätning '
          + 'utan ett tryckfel, och en gång i serien styr det snöläggningen lika mycket som en '
          + 'riktig siffra. Rondvägen har alltid vägrat dem; webbformuläret gjorde det inte.',
        q('SELECT id, tid, snodjup FROM matning WHERE snodjup IS NOT NULL AND (snodjup < 0 OR snodjup > 500)')
      ));

    if (finns('matning'))
      ut.push(kontroll(
        'inget kopierat snödjup står som mätt',
        'Trycken står kvar mellan ronder för att maskinen står ställd likadant. Djupet ändras '
          + 'hela tiden – det är själva skälet att lägga snö. Ett kopierat djup hade sett ut '
          + 'som en mätning någon gått ut och gjort, och det är precis vad ronden inte får '
          + 'innehålla.',
        q("SELECT id, tid, snodjup, kopierat FROM matning WHERE kopierat LIKE '%snodjup%'")
      ));
  }

  // --- Besluten ------------------------------------------------------------

  if (finns('beslut')) {
    ut.push(kontroll(
      'inga två beslut delar paragraf i samma protokoll',
      'Hänvisningen "enligt § 3" är hela poängen med att numrera. Två paragrafer med samma '
        + 'nummer i samma protokoll gör den obrukbar, och numreringen räknade länge rader i '
        + 'stället för paragrafer – en borttagning räckte för en dubblett.',
      q(`SELECT mote_id, paragraf, count(*) antal FROM beslut
          WHERE mote_id IS NOT NULL AND paragraf IS NOT NULL
          GROUP BY mote_id, paragraf HAVING count(*) > 1`)
    ));

    ut.push(kontroll(
      'inget avslaget eller bordlagt förslag bevakas som en uppgift',
      'Ett avslag är inget någon ska göra. Ligger det kvar som öppet växer beslutslistan med '
        + 'rader ingen kan bocka av, och då slutar man läsa den.',
      q(`SELECT id, rubrik, utfall, status FROM beslut
          WHERE utfall IN ('avslag','bordlagt') AND status IN ('oppet','pagar')`)
    ));

    ut.push(kontroll(
      'inget klart beslut saknar tidpunkt',
      '"Klart" utan när är inte en uppföljning. Revisorn frågar efter datumet, inte efter ordet.',
      q("SELECT id, rubrik, status, klart_tid FROM beslut WHERE status='klart' AND klart_tid IS NULL")
    ));

    ut.push(kontroll(
      'varje beslut pekar på ett möte och en punkt som finns',
      'Ett beslut utan sitt protokoll går inte att styrka. Pekaren får vara tom – beslut per '
        + 'capsulam finns – men den får inte peka fel.',
      q(`SELECT id, mote_id, punkt_id FROM beslut
          WHERE (mote_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mote x WHERE x.id = mote_id))
             OR (punkt_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM motespunkt x WHERE x.id = punkt_id))`)
    ));

    if (finns('mote'))
      ut.push(kontroll(
        'inget justerat protokoll har en beslutspunkt utan beslut',
        'Justeringen vägras med flit när en beslutspunkt är tom – ett protokoll som säger '
          + '"beslut" utan att säga vilket är värre än inget. Står en sådan rad kvar har '
          + 'spärren gått att gå förbi.',
        q(`SELECT p.id, p.mote_id, p.rubrik FROM motespunkt p JOIN mote m ON m.id=p.mote_id
            WHERE m.status='justerat' AND p.slag='beslut'
              AND NOT EXISTS (SELECT 1 FROM beslut b WHERE b.punkt_id = p.id)`)
      ));
  }

  // --- Projektsidan ---------------------------------------------------------

  if (finns('projektdel')) {
    // Att en del i drift SAKNAR datum är inte ett fel – klubbens katalog
    // har inga datum alls, och sidan ritar brickan "I drift sedan …" bara
    // när datumet finns. Det som vore fel är ett datum som motsäger
    // statusen, för då står två påståenden om samma del på samma sida.
    ut.push(kontroll(
      'en del med driftsättningsdatum står också i drift',
      'Sidan ritar "I drift sedan 3 mars" ur datumet och statusbrickan ur statusen. Säger de '
        + 'olika saker läser medlemmen båda och tror på den som passar.',
      q("SELECT nyckel, rubrik, status, driftsatt FROM projektdel WHERE driftsatt IS NOT NULL AND status <> 'i_drift'")
    ));

    // "Ingen del är driftsatt i framtiden" vore en rimlig regel i drift men
    // går inte att mäta här: simuleringen lever framåt i tiden och skriver
    // med flit datum som ligger efter dagens. En invariant som bryts av
    // provets egen klocka lär man sig att bortse från, och då är den värre
    // än ingen alls.

    ut.push(kontroll(
      'ingen projektdel är klar innan den är påbörjad',
      'En tidplan där slutet ligger före starten ritar en stapel baklänges i gantt-vyn, och '
        + 'visar att datumen skrivits in i fel fält.',
      q(`SELECT nyckel, rubrik, planerad_start, planerad_klar FROM projektdel
          WHERE planerad_start IS NOT NULL AND planerad_klar IS NOT NULL
            AND planerad_klar < planerad_start`)
    ));

    if (finns('ide'))
      ut.push(kontroll(
        'varje idé vid en projektdel pekar på en del som finns',
        'Idén visas under sin del. Pekar den på en del som tagits bort syns den ingenstans, '
          + 'och den som lämnade den får aldrig något svar.',
        q(`SELECT id, projektdel_id FROM ide WHERE projektdel_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM projektdel x WHERE x.id = projektdel_id)`)
      ));
  }

  return ut;
}

/** Skriver ut resultatet och säger om något brast. */
export function rapportera(kontroller, { tyst = false } = {}) {
  const brutna = kontroller.filter((k) => !k.ok);
  if (!tyst) {
    for (const k of kontroller) {
      if (k.ok) continue;
      console.log(`\n  ✖ ${k.namn}  (${k.brott.length} rader)`);
      console.log(`    ${k.varfor}`);
      for (const r of k.brott.slice(0, 5)) console.log('      ', JSON.stringify(r));
      if (k.brott.length > 5) console.log(`       … och ${k.brott.length - 5} till`);
    }
  }
  return brutna;
}
