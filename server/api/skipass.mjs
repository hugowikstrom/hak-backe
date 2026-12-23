// Skipass, liftkort och svep.
//
// Tre saker som hänger ihop men inte är samma:
//
//   skipass  – det fysiska kortet. Bär en kod och ingenting annat av värde.
//   liftkort – en giltighet som ligger på ett kort. Säljs, kan spärras.
//   svep     – kontrollrundan där alla i backen blippar sitt kort.
//
// Behörigheterna skiljer dem åt. Att *blippa* och att registrera ett kort
// kräver `liftkort` – kretsen som står vid liften eller i luckan, för annars
// går ingen kontroll att genomföra. Att *sälja* kräver `kassa`, för en
// försäljning är pengar och hamnar i bokföringen. Den som sveper behöver
// inte kunna bokföra, och den som bokför behöver inte stå i kön.
//
// Försäljningen får ingen egen väg förbi kassan. Ett liftkort säljs som en
// vanlig order med en vanlig orderrad, och faller därmed in i Swish,
// plånbok, dagsavstämning och intäktskontot 3030 utan att något av det
// behöver skrivas en gång till. Liftkortsraden i `liftkort` är giltigheten
// i backen; orderraden är affären. Att låta orderraden vara båda hade gjort
// en rättelse i kassan till en ändring av vem som får åka.
import { randomBytes } from 'node:crypto';
import { alla, en, spara, transaktion, uppdatera } from '../db.mjs';
import { ettAv, fel, heltal, rutt, svar, text, txt } from '../http.mjs';
import { idag, nu, plusDagar } from '../tid.mjs';
import {
  garAtt, giltighetFor, normaliseraKod, normaliseraNfc, provaBlipp, RESULTATNAMN,
  skaKlippa,
} from '../liftkort.mjs';
import { bokforOrder, hamtaOrder, skapaOrder, tak } from './fik.mjs';
import { bokforRattelse, verifikationFor } from '../bokforing.mjs';
import { tolkaKortfoto } from '../kortfoto.mjs';
import { qrkod, swishPa, swishnummer } from '../swish.mjs';

const STATUSAR = ['aktivt', 'sparrat', 'forlorat'];
const METODER = ['nfc', 'kamera', 'kod'];

const PASS_SQL = `
  SELECT s.*, m.namn AS medlemsnamn
    FROM skipass s
    LEFT JOIN medlem m ON m.id = s.medlem_id`;

export const liftkortFor = (skipass_id) =>
  alla('SELECT * FROM liftkort WHERE skipass_id=? ORDER BY giltig_till DESC, id DESC', skipass_id);

/**
 * Kortet, dess liftkort och den senaste historiken.
 *
 * Namnet på kortet är medlemmens när det finns en, annars det lösa namnet.
 * Ett kort utan båda är inte ett fel: panta in ett kort till en gäst som
 * bara ska åka en dag, och ingen behöver lämna ifrån sig sitt namn för det.
 */
export function hamtaPass(id) {
  const p = en(`${PASS_SQL} WHERE s.id=?`, id);
  if (!p) return null;
  return {
    ...p,
    namn: p.medlemsnamn || p.innehavare || null,
    liftkort: liftkortFor(id),
    blippar: alla('SELECT * FROM blipp WHERE skipass_id=? ORDER BY tid DESC LIMIT 20', id),
  };
}

export const passMedKod = (kod) => en('SELECT * FROM skipass WHERE kod=?', normaliseraKod(kod));

/**
 * Kortet som en kod pekar ut, oavsett om koden är tryckt eller läst med NFC.
 *
 * NFC-serienumret är en andra ingång till samma kort och inte ett eget
 * kort. Hittas inget på `kod` prövas `nfc_id`, för annars hade samma kort
 * blivit två rader så fort kontrollanten bytte från kamera till telefon.
 */
export function slaUppKort(kod) {
  const k = normaliseraKod(kod);
  if (!k) return null;
  return en('SELECT * FROM skipass WHERE kod=? OR nfc_id=?', k, k);
}

/** Registrerar ett kort, eller lämnar tillbaka det som redan finns. */
export function sakerstallKort({ kod, nfc_id, innehavare, medlem_id, anteckning, av }) {
  const k = normaliseraKod(kod);
  if (!k) throw fel(400, 'Kortet saknar kod');
  if (k.length < 4) throw fel(400, 'Koden är för kort för att vara ett kortnummer');
  const fanns = slaUppKort(k);
  if (fanns) {
    // Ett kort som redan finns ska inte få sina uppgifter överskrivna av
    // ett slarvigt andra försök. Bara det som faktiskt saknas fylls i.
    const fyll = {};
    if (nfc_id && !fanns.nfc_id) fyll.nfc_id = normaliseraNfc(nfc_id);
    if (innehavare && !fanns.innehavare && !fanns.medlem_id) fyll.innehavare = txt(innehavare, 120);
    if (medlem_id && !fanns.medlem_id) fyll.medlem_id = heltal(medlem_id);
    if (Object.keys(fyll).length) uppdatera('skipass', fanns.id, fyll);
    return { id: fanns.id, nytt: false };
  }
  return {
    id: spara('skipass', {
      kod: k,
      nfc_id: nfc_id ? normaliseraNfc(nfc_id) : null,
      innehavare: txt(innehavare, 120),
      medlem_id: medlem_id ? heltal(medlem_id) : null,
      anteckning: txt(anteckning, 300),
      av_id: av?.id ?? null,
    }),
    nytt: true,
  };
}

/**
 * Säljer ett liftkort på ett kort.
 *
 * Ordern och giltigheten skrivs i samma transaktion. Skulle bara den ena
 * gå igenom vore resultatet antingen en betalning utan åkning eller en
 * åkning utan betalning, och båda upptäcks först när någon står i kön.
 */
export function saljLiftkort({ skipass_id, artikel_id, fran, betalsatt, mobil, av, betalning = 'bekraftad' }) {
  const pass = en('SELECT * FROM skipass WHERE id=?', skipass_id);
  if (!pass) throw fel(404, 'Kortet finns inte');
  if (pass.status !== 'aktivt') throw fel(409, `Kortet är ${pass.status === 'forlorat' ? 'anmält förlorat' : 'spärrat'}`);
  const artikel = en('SELECT * FROM artikel WHERE id=? AND aktiv=1', heltal(artikel_id));
  if (!artikel) throw fel(400, 'Artikeln finns inte');
  if (artikel.kategori !== 'liftkort') throw fel(400, `${artikel.namn} är inte ett liftkort`);

  const g = giltighetFor(artikel, fran || idag());
  return transaktion(() => {
    const order = skapaOrder({
      rader: [{ artikel_id: artikel.id, antal: 1 }],
      kanal: 'kassa',
      mobil,
      anteckning: `Liftkort på skipass ${pass.kod}`,
      betalsatt,
      av,
    });
    // Bokföringen hörde hit från början och saknades. skapaOrder() sätter
    // status 'betald' men bokför inte - det gör bokforOrder(), och den
    // anropades bara från kioskens två kassarutter. Ett liftkort sålt
    // härifrån gav därför 0 kr i bokförd intäkt. Hundra kort à 300 kr är
    // 30 000 kr som fanns i kassan men inte i böckerna.
    //
    // Bara när pengarna faktiskt bytt ägare: en gästs uppgivna Swish är
    // inte sedd än, och den bokförs när kassan kvitterar den.
    if (betalsatt && betalsatt !== 'ej_betald' && betalning !== 'uppgiven')
      bokforOrder(order, { betalmedel: betalsatt, av, medlem_id: null });

    const id = spara('liftkort', {
      skipass_id: pass.id,
      artikel_id: artikel.id,
      namn: artikel.namn,
      slag: g.slag,
      giltig_fran: g.giltig_fran,
      giltig_till: g.giltig_till,
      klipp_kvar: g.klipp_kvar,
      pris_ore: artikel.pris_ore,
      betalning: betalning === 'uppgiven' ? 'uppgiven' : 'bekraftad',
      order_id: order.id,
      av_id: av?.id ?? null,
    });
    return { liftkort: en('SELECT * FROM liftkort WHERE id=?', id), order };
  });
}

/**
 * Blippet: kortet in, besked ut.
 *
 * Allt loggas, också det som inte gick igenom. En kontroll som bara sparar
 * de godkända kan inte svara på den enda fråga den gjordes för – hur många
 * åkte utan liftkort? Ett okänt kort loggas med sin kod i klartext, för
 * utan koden går blippen inte att följa upp efteråt.
 */
export function blippa({
  kod, svep_id, metod = 'kod', plats, av,
  tid: angivenTid, kalla = 'direkt', lokalt_resultat, lokal_id,
}) {
  const k = metod === 'nfc' ? normaliseraNfc(kod) : normaliseraKod(kod);
  if (!k) throw fel(400, 'Ingen kod att blippa');
  const tid = kalla === 'offline' ? rimligTid(angivenTid) : nu().slice(0, 16);
  const pass = slaUppKort(k);
  const kort = pass ? liftkortFor(pass.id) : [];

  // Samma kort i samma svep: en kontroll och inte en spärr. Den som gått
  // förbi kontrollanten två gånger har åkt en dag, inte två.
  const tidigare = pass && svep_id
    ? alla('SELECT * FROM blipp WHERE svep_id=? AND skipass_id=?', svep_id, pass.id)
    : [];

  // Hur många gånger varje liftkort redan släppt personen förbi i dag.
  // Räknas per LIFTKORT och inte per skipass: räknades det per skipass
  // kostade en flytt av klippkortet till ett nytt kort ett extra klipp
  // samma dag, för blipparna på det gamla kortet hittades inte.
  const idag_ = tid.slice(0, 10);
  const blippIdag = {};
  for (const k of kort)
    blippIdag[k.id] = en(
      "SELECT count(*) AS n FROM blipp WHERE liftkort_id=? AND resultat='giltigt' AND substr(tid,1,10)=?",
      k.id, idag_
    ).n;

  const dom = provaBlipp({ skipass: pass, liftkort: kort, tid, tidigare, blippIdag });

  const id = transaktion(() => {
    if (dom.liftkort) {
      if (skaKlippa(dom.liftkort, tid, blippIdag[dom.liftkort.id] || 0))
        uppdatera('liftkort', dom.liftkort.id, { klipp_kvar: Math.max(0, (dom.liftkort.klipp_kvar ?? 0) - 1) });
    }
    return spara('blipp', {
      svep_id: svep_id ? heltal(svep_id) : null,
      skipass_id: pass?.id ?? null,
      liftkort_id: dom.liftkort?.id ?? null,
      kod: k,
      resultat: dom.resultat,
      metod: METODER.includes(metod) ? metod : 'kod',
      plats: txt(plats, 60),
      tid: `${tid}:00`,
      av_id: av?.id ?? null,
      kalla: kalla === 'offline' ? 'offline' : 'direkt',
      // Bara när domarna skiljer sig. Står telefonens besked kvar på varje
      // rad blir kolumnen brus; står det bara när det avviker är det en
      // signal man faktiskt tittar på.
      lokalt_resultat: lokalt_resultat && lokalt_resultat !== dom.resultat ? txt(lokalt_resultat, 20) : null,
      lokal_id: lokal_id ? txt(lokal_id, 60) : null,
    });
  });

  return {
    blipp_id: id,
    resultat: dom.resultat,
    ok: dom.ok,
    redan: !!dom.redan,
    rubrik: RESULTATNAMN[dom.resultat],
    text: dom.text,
    kod: k,
    skipass: pass ? { id: pass.id, kod: pass.kod, namn: namnPa(pass), status: pass.status } : null,
    liftkort: dom.liftkort
      ? { id: dom.liftkort.id, namn: dom.liftkort.namn, slag: dom.liftkort.slag,
          giltig_till: dom.liftkort.giltig_till, klipp_kvar: dom.liftkort.klipp_kvar }
      : null,
  };
}

/**
 * Telefonens tid, inom rimlighetens gräns.
 *
 * En blipp ur offlinekön bär tiden den gjordes, inte tiden den kom fram –
 * annars hamnar hela förmiddagens kontroll på klockan som täckningen kom
 * tillbaka, och svepet går inte att läsa.
 *
 * Men telefonens klocka är telefonens. En tid i framtiden flyttas till nu,
 * och något äldre än en vecka läses som en trasig klocka och inte som en
 * kontroll någon gjort. Utan spärrarna kan en felställd telefon skriva in
 * blippar i nästa säsong.
 */
export function rimligTid(v) {
  const nuText = nu().slice(0, 16);
  const t = String(v ?? '').replace('T', ' ').slice(0, 16);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(t)) return nuText;
  if (t > nuText) return nuText;
  if (t < `${plusDagar(idag(), -7)} 00:00`) return nuText;
  return t;
}

/**
 * Koden på ett kort som klubben själv delar ut.
 *
 * Koden ÄR biljetten: den som har den får åka, precis som med ett fysiskt
 * kort man lånar ut. Därför slumpad och inte löpande – ett löpnummer går
 * att gissa, och gissade liftkort är gratis liftkort.
 *
 * Crockfords alfabet utan I, L, O och U: koden läses upp i telefon och
 * skrivs av för hand, och ett O som blir en nolla är ett kort som inte finns.
 */
const ALFABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function nyKortkod() {
  for (let forsok = 0; forsok < 20; forsok++) {
    const byte = randomBytes(10);
    const kod = `HAK${[...byte].map((b) => ALFABET[b % 32]).join('')}`;
    if (!en('SELECT id FROM skipass WHERE kod=?', kod)) return kod;
  }
  throw fel(500, 'Kunde inte skapa en kortkod');
}

/**
 * Gästens eget köp: nytt kort och liftkort i ett svep.
 *
 * Ordern läggs som en vanlig kioskorder med uppgiven Swish-betalning, precis
 * som när någon beställer en korv från bordet. Skillnaden är att ingen står
 * i luckan och ser pengarna – därför märks liftkortet `uppgiven`, och det
 * syns i kontrollen.
 */
/**
 * Kopplar ett NFC-chips serienummer till ett kort.
 *
 * Det här är vad som gör NFC användbart alls. Ett Skidata- eller
 * Axess-kort bär inget vi skrivit – chippets UID är bara ett nummer
 * tillverkaren satt, utan samband med det tryckta kortnumret. Först när
 * någon en gång säger "det här chippet sitter på det här kortet" kan en
 * blippning med NFC leda någonstans.
 *
 * Kopplingen görs av kontrollanten, i backen, med kortet i handen. Det är
 * den enda plats där båda numren finns samtidigt.
 *
 * Ett UID får höra till **ett** kort. Vore det två blir en blippning
 * tvetydig, och kontrollen kan inte svara på sin enda fråga.
 */
export function kopplaNfc({ kod, nfc_id, av }) {
  const k = normaliseraKod(kod);
  const uid = normaliseraNfc(nfc_id);
  if (!k) throw fel(400, 'Inget kortnummer');
  if (!uid) throw fel(400, 'Inget NFC-nummer');
  if (uid.length < 6) throw fel(400, 'NFC-numret ser för kort ut');

  const pass = en('SELECT * FROM skipass WHERE kod=?', k);
  if (!pass) throw fel(404, `Inget kort med numret ${k}. Registrera kortet först.`);

  const upptaget = en('SELECT * FROM skipass WHERE nfc_id=? AND id<>?', uid, pass.id);
  if (upptaget)
    throw fel(409, `Det chippet är redan kopplat till kort ${upptaget.kod}. Lossa det först.`);

  // Att byta chip på ett kort är tillåtet men ska synas: kortet kan ha
  // fått nytt chip, eller så har någon kopplat fel.
  const anteckning = pass.nfc_id && pass.nfc_id !== uid
    ? [pass.anteckning, `NFC bytt från ${pass.nfc_id} ${nu().slice(0, 16)}`].filter(Boolean).join(' · ')
    : pass.anteckning;

  uppdatera('skipass', pass.id, { nfc_id: uid, anteckning });
  return hamtaPass(pass.id);
}

export const KLUBBPREFIX = 'HAK';

/**
 * Kortnumret en gäst skrivit in eller skannat av sitt eget kort.
 *
 * Meningen är att liftkortet ska landa på kortet kunden redan har i
 * fickan – ett Skidata- eller Axess-kort från den här backen eller en
 * annan. Kortet är då bara en hållbar identitet: en plastbit med ett
 * nummer som inte tappas bort lika lätt som en lapp.
 *
 * Två spärrar, båda mot misstag som drabbar någon annan:
 *
 *   Minst sex tecken. Ett kort nummer kolliderar med andras, och en
 *   felskrivning som råkar träffa ett befintligt kort betyder att kunden
 *   betalar och någon annan åker.
 *
 *   Klubbens eget prefix är reserverat. Annars kan den som skriver in
 *   "HAK…" på måfå ladda sitt köp på ett kort klubben delat ut, eller
 *   värre, hamna på ett som redan är sålt.
 */
export function gastkortkod(v) {
  const kod = normaliseraKod(v);
  if (!kod) return null;
  if (kod.length < 6) throw fel(400, 'Kortnumret är för kort. Skriv hela numret som står på kortet.');
  if (kod.startsWith(KLUBBPREFIX))
    throw fel(400, `Koder som börjar med ${KLUBBPREFIX} delas ut av klubben och går inte att skriva in här.`);
  return kod;
}

/**
 * Vad gästen får veta om ett kort innan hen köper.
 *
 * Avsiktligt magert. Numret står tryckt på kortet och kan läsas över en
 * axel, så svaret får inte berätta vems kortet är eller vad som ligger på
 * det. Det räcker att säga om kortet är känt – så att den som skrivit fel
 * ser det – och om det redan har ett giltigt liftkort i dag, så att ingen
 * råkar köpa två.
 */
export function provaKort(v) {
  const kod = gastkortkod(v);
  if (!kod) throw fel(400, 'Inget kortnummer');
  const pass = en('SELECT * FROM skipass WHERE kod=? OR nfc_id=?', kod, kod);
  if (!pass) return { kod, kant: false, gar_att_ladda: true, har_giltigt: false };
  const tid = nu().slice(0, 16);
  const har = liftkortFor(pass.id).some((k) => garAtt(k, tid));
  return {
    kod: pass.kod,
    kant: true,
    // Ett spärrat kort ska inte gå att ladda. Pengarna hade varit borta
    // och kortet hade ändå inte släppt någon förbi kontrollen.
    gar_att_ladda: pass.status === 'aktivt',
    status: pass.status,
    har_giltigt: har,
  };
}

export function gastkop({ artikel_id, mobil, kod: egenKod }) {
  const artikel = en('SELECT * FROM artikel WHERE id=? AND aktiv=1', heltal(artikel_id));
  if (!artikel) throw fel(400, 'Artikeln finns inte');
  if (artikel.kategori !== 'liftkort') throw fel(400, `${artikel.namn} är inte ett liftkort`);
  if (artikel.slut) throw fel(409, `${artikel.namn} är slut i dag`);
  // Gästen köper åt sig själv, i dag. Säsongs- och klippkort är åtaganden
  // över tid och hör till kassan, där någon kan svara på frågor.
  if ((artikel.giltighet_slag || 'dag') !== 'dag')
    throw fel(400, `${artikel.namn} köps i kassan, inte här`);

  // Kundens eget kort om hen har ett, annars ett kort klubben delar ut.
  // Det senare är undantaget och inte regeln: poängen är att slippa dela
  // ut plast till den som redan bär på ett kort som duger.
  const onskad = egenKod ? gastkortkod(egenKod) : null;

  return transaktion(() => {
    let kod = onskad;
    let skipass_id;
    if (onskad) {
      const fanns = en('SELECT * FROM skipass WHERE kod=? OR nfc_id=?', onskad, onskad);
      if (fanns) {
        if (fanns.status !== 'aktivt')
          throw fel(409, 'Kortet är spärrat. Gå till kassan med det.');
        skipass_id = fanns.id;
        kod = fanns.kod;
      } else {
        skipass_id = spara('skipass', { kod: onskad, innehavare: null, anteckning: 'Kundens eget kort' });
      }
    } else {
      kod = nyKortkod();
      skipass_id = spara('skipass', { kod, innehavare: null });
    }
    const { liftkort, order } = saljLiftkort({
      skipass_id,
      artikel_id: artikel.id,
      betalsatt: 'ej_betald',
      mobil,
      betalning: 'uppgiven',
    });
    return { kod, eget_kort: !!onskad, skipass_id, liftkort, order };
  });
}

/**
 * Liftkortens utfall över en period.
 *
 * Frågan rapporten finns för är en enda: **bär gateless?** Alltså vad som
 * sålts, och hur mycket kontrollerna visar att det läcker. Allt annat är
 * trevligt att veta.
 *
 * Läckaget räknas på kontrollerade personer och inte på blippar, och bara
 * på de dagar det faktiskt svepts. Att dela ut andelen över hela säsongen
 * hade gett ett tal som ser lugnt ut för att ingen kontrollerat.
 */
export function liftrapport({ fran, till }) {
  const f = `${fran} 00:00:00`;
  const t = `${till} 23:59:59`;

  const salt = alla(
    `SELECT substr(k.skapad,1,10) AS datum, k.slag,
            count(*) AS antal, sum(k.pris_ore) AS belopp_ore,
            sum(CASE WHEN k.betalning='uppgiven' THEN 1 ELSE 0 END) AS okvitterade
       FROM liftkort k
      WHERE k.skapad BETWEEN ? AND ? AND k.status <> 'aterkopt'
      GROUP BY datum, k.slag ORDER BY datum`,
    f, t
  );

  const svepen = alla(
    `SELECT s.id, s.datum, s.plats, m.namn AS av_namn, s.startat, s.avslutat
       FROM svep s LEFT JOIN medlem m ON m.id=s.av_id
      WHERE s.datum BETWEEN ? AND ? ORDER BY s.datum, s.startat`,
    fran, till
  ).map((s) => {
    const l = svepLage(s.id);
    return { ...s, kontrollerade: l.kontrollerade, utan: l.utan, andel_utan: l.andel_utan, summa: l.summa };
  });

  const kontrollerade = svepen.reduce((a, s) => a + s.kontrollerade, 0);
  const utan = svepen.reduce((a, s) => a + s.utan, 0);

  // Blippar där telefonen sa något annat än servern. Få, och värda att
  // läsa en och en: de är de gånger kontrollen och verkligheten gled isär.
  const avvikande = alla(
    `SELECT b.tid, b.kod, b.resultat, b.lokalt_resultat, s.kod AS passkod
       FROM blipp b LEFT JOIN skipass s ON s.id=b.skipass_id
      WHERE b.lokalt_resultat IS NOT NULL AND b.tid BETWEEN ? AND ?
      ORDER BY b.tid DESC LIMIT 50`,
    f, t
  );

  return {
    fran,
    till,
    salt,
    sammanlagt: {
      antal: salt.reduce((a, r) => a + r.antal, 0),
      belopp_ore: salt.reduce((a, r) => a + r.belopp_ore, 0),
      okvitterade: salt.reduce((a, r) => a + r.okvitterade, 0),
    },
    svepen,
    kontroll: {
      svep: svepen.length,
      dagar: new Set(svepen.map((s) => s.datum)).size,
      kontrollerade,
      utan,
      // Andelen räknas på det som faktiskt kontrollerats. Spätt över hela
      // säsongen hade den sett lugn ut för att ingen svepte.
      andel_utan: kontrollerade ? Math.round((utan / kontrollerade) * 100) : null,
    },
    avvikande,
  };
}

/**
 * Flyttar giltigheterna från ett tappat kort till ett nytt.
 *
 * Ett säsongskort är flera tusen kronor. Att behöva köpa ett nytt för att
 * plastbiten ligger i en snödriva är inte en regel någon klubb vill ha, och
 * utan en väg i systemet blir alternativet att någon ändrar i databasen för
 * hand.
 *
 * Det gamla kortet spärras i samma transaktion. Annars finns giltigheten på
 * två kort under tiden däremellan, och den som hittar det gamla åker gratis.
 *
 * Kräver `kassa`: det är betalt värde som flyttas, och det ska gå att följa
 * i efterhand vem som flyttade det.
 */
export function flyttaKort({ fran_id, till_kod, av }) {
  const fran = en('SELECT * FROM skipass WHERE id=?', heltal(fran_id));
  if (!fran) throw fel(404, 'Kortet finns inte');
  const { id: till_id } = sakerstallKort({ kod: till_kod, av });
  if (till_id === fran.id) throw fel(400, 'Det är samma kort');
  const till = en('SELECT * FROM skipass WHERE id=?', till_id);
  if (till.status !== 'aktivt') throw fel(409, 'Det nya kortet är spärrat');

  const attFlytta = liftkortFor(fran.id).filter((k) => k.status === 'giltigt');
  if (!attFlytta.length) throw fel(400, 'Kortet har inga giltiga liftkort att flytta');

  transaktion(() => {
    for (const k of attFlytta)
      uppdatera('liftkort', k.id, {
        skipass_id: till_id,
        anteckning: [k.anteckning, `Flyttat från ${fran.kod} ${nu().slice(0, 16)}`]
          .filter(Boolean)
          .join(' · '),
      });
    // Innehavaren följer med: det är samma person som tappat kortet.
    uppdatera('skipass', till_id, {
      medlem_id: till.medlem_id ?? fran.medlem_id,
      innehavare: till.innehavare ?? fran.innehavare,
    });
    uppdatera('skipass', fran.id, {
      status: 'forlorat',
      anteckning: [fran.anteckning, `Ersatt av ${till.kod} ${nu().slice(0, 16)}`]
        .filter(Boolean)
        .join(' · '),
    });
  });
  return { fran: hamtaPass(fran.id), till: hamtaPass(till_id), flyttade: attFlytta.length };
}

/**
 * Medlemmens egna kort.
 *
 * Ingen behörighet krävs: att se sitt eget kort är inte en administrativ
 * rättighet utan att se vad man själv betalat för. Därför filtrerat hårt på
 * medlem_id och inget annat – ett misstag här läcker andras kort.
 */
export function mittLiftkort(medlem_id) {
  const kort = alla('SELECT * FROM skipass WHERE medlem_id=? ORDER BY id DESC', medlem_id);
  return kort.map((p) => ({
    id: p.id,
    kod: p.kod,
    status: p.status,
    liftkort: liftkortFor(p.id).map((k) => ({
      id: k.id, namn: k.namn, slag: k.slag, status: k.status, betalning: k.betalning,
      giltig_fran: k.giltig_fran, giltig_till: k.giltig_till, klipp_kvar: k.klipp_kvar,
      pris_ore: k.pris_ore,
    })),
    // Bara de egna blippen, och bara de senaste: sidan ska svara på
    // "gäller mitt kort?" och inte vara ett rörelseregister över en person.
    senaste_blipp: en(
      'SELECT tid, resultat FROM blipp WHERE skipass_id=? ORDER BY tid DESC LIMIT 1',
      p.id
    ),
  }));
}

/**
 * Gästens kvitto, nycklat på ORDERN och inte på kortnumret.
 *
 * Det är skillnaden mellan en kod klubben slumpat fram och ett nummer som
 * står tryckt på kundens eget Skidata-kort. Det senare kan läsas över en
 * axel i liftkön. Vore kvittot nycklat på kortnumret hade vem som helst
 * som sett kortet kunnat läsa vad som ligger på det.
 *
 * Orderns egen slumpade kod är nyckeln, precis som för kioskens ordrar.
 */
export function gastkvitto(nummer, orderkod) {
  const order = en('SELECT * FROM kundorder WHERE nummer=?', txt(nummer, 20));
  if (!order) return null;
  if (order.kod && order.kod !== txt(orderkod, 40)) return null;
  const kort = alla(
    `SELECT k.*, s.kod AS passkod, s.status AS passtatus
       FROM liftkort k JOIN skipass s ON s.id=k.skipass_id
      WHERE k.order_id=? ORDER BY k.id`,
    order.id
  );
  if (!kort.length) return null;
  return {
    kod: kort[0].passkod,
    status: kort[0].passtatus,
    // Utan Swish-nummer finns ingen betalning att visa. En uppmaning att
    // swisha till ingen är värre än ingen uppmaning alls – gästen står och
    // letar efter ett nummer som inte finns medan kontrollen närmar sig.
    swish: swishPa() ? swishnummer() : null,
    liftkort: kort.map((k) => ({
      namn: k.namn, slag: k.slag, giltig_fran: k.giltig_fran, giltig_till: k.giltig_till,
      klipp_kvar: k.klipp_kvar, betalning: k.betalning,
    })),
    order: { nummer: order.nummer, belopp_ore: order.belopp_ore, status: order.status },
  };
}

const namnPa = (pass) =>
  pass.medlem_id ? en('SELECT namn FROM medlem WHERE id=?', pass.medlem_id)?.namn ?? null : pass.innehavare;

/** Svepets utfall: vad kontrollen faktiskt visade. */
export function svepLage(id) {
  const s = en('SELECT * FROM svep WHERE id=?', id);
  if (!s) return null;
  const blippar = alla(
    `SELECT b.*, s.kod AS passkod, m.namn AS medlemsnamn, s.innehavare
       FROM blipp b
       LEFT JOIN skipass s ON s.id=b.skipass_id
       LEFT JOIN medlem m ON m.id=s.medlem_id
      WHERE b.svep_id=? ORDER BY b.tid DESC, b.id DESC`,
    id
  );
  // Unika kort, inte antal blippar: den som blippades två gånger är en
  // person. Okända kort räknas per kod, för de har inget kort att räkna på.
  const unika = new Set();
  const summa = { giltigt: 0, utan_liftkort: 0, utgangen: 0, sparrat: 0, okant: 0 };
  for (const b of blippar) {
    const nyckel = b.skipass_id ? `p${b.skipass_id}` : `k${b.kod}`;
    if (unika.has(nyckel)) continue;
    unika.add(nyckel);
    summa[b.resultat] = (summa[b.resultat] || 0) + 1;
  }
  const utan = summa.utan_liftkort + summa.utgangen + summa.sparrat + summa.okant;
  return {
    ...s,
    blippar,
    summa,
    kontrollerade: unika.size,
    utan,
    andel_utan: unika.size ? Math.round((utan / unika.size) * 100) : 0,
  };
}

/**
 * Kortläget som telefonen tar med sig ned i backen.
 *
 * Svepet görs i liftkön, och där tappar telefonen täckningen. Ett svep som
 * dör med nätet är inget svep: kontrollanten står med kortet i handen och
 * får en snurra. Därför hämtar appen hela det läge den behöver för att
 * döma själv, och dömer med exakt samma regler som servern – se
 * web/delad/liftregler.js.
 *
 * Bara det som behövs följer med, och av två skäl. Det ena är storlek. Det
 * andra är att en telefon i en lift är en telefon som kan tappas: hela
 * medlemsregistret ska inte ligga i den för att någon ska kunna svepa.
 *
 * Med följer: korten som är spärrade eller förlorade – de MÅSTE fångas –
 * och korten som har ett liftkort som gäller i fönstret. Ingenting annat.
 */
export function kortlage({ dagar = 7 } = {}) {
  const fran = `${idag()} 00:00`;
  const till = `${plusDagar(idag(), Math.min(60, Math.max(1, dagar)))} 23:59`;
  const kort = alla(
    `SELECT DISTINCT s.id, s.kod, s.nfc_id, s.status, s.innehavare, m.namn AS medlemsnamn
       FROM skipass s
       LEFT JOIN medlem m ON m.id = s.medlem_id
       LEFT JOIN liftkort k ON k.skipass_id = s.id
      WHERE s.status <> 'aktivt'
         OR (k.status = 'giltigt' AND k.giltig_fran <= ? AND k.giltig_till >= ?)
      ORDER BY s.id`,
    till, fran
  );
  const giltiga = alla(
    `SELECT k.id, k.skipass_id, k.namn, k.slag, k.giltig_fran, k.giltig_till, k.klipp_kvar, k.status, k.betalning
       FROM liftkort k
      WHERE k.status = 'giltigt' AND k.giltig_fran <= ? AND k.giltig_till >= ?`,
    till, fran
  );
  const per = new Map();
  for (const k of giltiga) {
    if (!per.has(k.skipass_id)) per.set(k.skipass_id, []);
    per.get(k.skipass_id).push(k);
  }
  // Enbart koderna på alla övriga aktiva kort. Utan dem kan telefonen inte
  // skilja "finns inte" från "finns men har inget liftkort", och säger till
  // någon som bara glömt köpa dagkort att kortet inte existerar. Det är två
  // olika besked: det ena betyder köp ett, det andra gå till kassan.
  //
  // Bara koder, inga namn. Hela medlemsregistret ska inte ligga i en telefon
  // som kan tappas i en lift för att någon ska kunna svepa.
  const medKort = new Set(kort.map((s) => s.id));
  const kanda = alla("SELECT id, kod, nfc_id FROM skipass WHERE status='aktivt'")
    .filter((s) => !medKort.has(s.id))
    .flatMap((s) => (s.nfc_id ? [s.kod, s.nfc_id] : [s.kod]));

  return {
    hamtad: nu(),
    fonster: { fran, till },
    kort: kort.map((s) => ({
      id: s.id,
      kod: s.kod,
      nfc_id: s.nfc_id,
      status: s.status,
      namn: s.medlemsnamn || s.innehavare || null,
      liftkort: per.get(s.id) || [],
    })),
    kanda,
  };
}

/**
 * Tar emot blippar som gjordes utan täckning.
 *
 * Servern dömer om varje blipp mot sin egen data, men skriver INTE över
 * vad telefonen sa. Skiljer sig domarna sparas båda: vinkade kontrollanten
 * in någon på ett grönt besked är det vad som hände, även om kortet
 * spärrades en timme senare. Ett svep som i efterhand skriver om vad
 * kontrollanten såg är inget protokoll.
 *
 * Telefonens `lokal_id` gör omsändningar ofarliga. Kön skickar om tills
 * den fått kvitto, och utan ett eget id hade varje omsändning blivit en
 * extra person i kontrollen.
 */
export function taEmotKo({ blippar, av }) {
  if (!Array.isArray(blippar)) throw fel(400, 'Inga blippar');
  if (blippar.length > 500) throw fel(400, 'För många blippar i en sändning');
  const kvitton = [];
  for (const b of blippar) {
    const lokal_id = txt(b.lokal_id, 60);
    if (!lokal_id) throw fel(400, 'Blippen saknar lokal_id');
    const fanns = en('SELECT id, resultat FROM blipp WHERE lokal_id=?', lokal_id);
    if (fanns) {
      kvitton.push({ lokal_id, blipp_id: fanns.id, resultat: fanns.resultat, redan_mottagen: true });
      continue;
    }
    const d = blippa({
      kod: b.kod,
      svep_id: b.svep_id,
      metod: b.metod,
      plats: b.plats,
      tid: b.tid,
      kalla: 'offline',
      lokalt_resultat: b.resultat,
      lokal_id,
      av,
    });
    kvitton.push({ lokal_id, blipp_id: d.blipp_id, resultat: d.resultat, redan_mottagen: false });
  }
  return kvitton;
}

/**
 * Gör den tysta giltigheten synlig på liftkortsartiklar som saknar den.
 *
 * Kolumnen `giltighet_slag` kom efter att sortimenten redan fanns. En artikel
 * utan den läses som ett dagkort – se `giltighetFor()` – och för en klubb som
 * bara säljer dagkort stämmer det. Men ett tomt fält som i hemlighet betyder
 * "dag" är precis det som biter den dag någon lägger upp ett säsongskort och
 * undrar varför raden bredvid står tom.
 *
 * Därför skrivs `dag` ut en gång, för de artiklar som redan finns. Inga nya
 * artiklar skapas och inga priser rörs: vad klubben säljer och vad det kostar
 * är klubbens beslut, inte ett uppstartsskript.
 */
export function sakerstallLiftkort() {
  const utan = alla("SELECT id, namn FROM artikel WHERE kategori='liftkort' AND giltighet_slag IS NULL");
  for (const a of utan) uppdatera('artikel', a.id, { giltighet_slag: 'dag' });
  if (utan.length) console.log(`Liftkort: ${utan.length} artiklar märkta som dagkort.`);
}

export const rutter = [
  // --- Korten -------------------------------------------------------------
  rutt('GET', '/api/skipass', '@liftkort', ({ res, fraga }) => {
    // Två stavningar av samma sökning: kortnumret jämförs normaliserat,
    // namnet som det skrevs. Tomhetsprövningen går på fritexten och inte
    // på koden – normaliseringen plockar bort å, ä och ö, så en sökning på
    // "Öhman" hade blivit en tom kod och visat samtliga kort.
    const fritext = txt(fraga.get('q'), 60) || '';
    const q = normaliseraKod(fritext);
    const rader = alla(
      `${PASS_SQL}
        WHERE (?='' OR (?<>'' AND (s.kod LIKE ? OR s.nfc_id LIKE ?)) OR m.namn LIKE ? OR s.innehavare LIKE ?)
        ORDER BY s.id DESC LIMIT 100`,
      fritext, q, `%${q}%`, `%${q}%`, `%${fritext}%`, `%${fritext}%`
    );
    svar(res, 200, rader.map((p) => ({ ...p, namn: p.medlemsnamn || p.innehavare || null })));
  }),

  // Uppslag på kod ligger på en egen stig och inte på /:id, för koden är
  // text och id är ett tal: hade de delat mönster hade ett kortnummer som
  // råkar vara siffror lästs som ett databas-id.
  rutt('GET', '/api/skipass/kod/:kod', '@liftkort', ({ res, param }) => {
    const p = slaUppKort(param.kod);
    if (!p) throw fel(404, 'Okänt kort');
    svar(res, 200, hamtaPass(p.id));
  }),

  rutt('GET', '/api/skipass/:id', '@liftkort', ({ res, param }) => {
    const p = hamtaPass(heltal(param.id));
    if (!p) throw fel(404, 'Kortet finns inte');
    svar(res, 200, p);
  }),

  rutt('POST', '/api/skipass', '@liftkort', ({ res, kropp, medlem }) => {
    const { id, nytt } = sakerstallKort({ ...kropp, av: medlem });
    svar(res, nytt ? 201 : 200, hamtaPass(id));
  }),

  rutt('PATCH', '/api/skipass/:id', '@liftkort', ({ res, param, kropp }) => {
    const id = heltal(param.id);
    if (!en('SELECT id FROM skipass WHERE id=?', id)) throw fel(404, 'Kortet finns inte');
    const data = {};
    if (kropp.status !== undefined) data.status = ettAv(kropp.status, STATUSAR, 'Status');
    if (kropp.innehavare !== undefined) data.innehavare = txt(kropp.innehavare, 120);
    if (kropp.anteckning !== undefined) data.anteckning = txt(kropp.anteckning, 300);
    if (kropp.nfc_id !== undefined) data.nfc_id = kropp.nfc_id ? normaliseraNfc(kropp.nfc_id) : null;
    if (kropp.medlem_id !== undefined) {
      const m = kropp.medlem_id ? heltal(kropp.medlem_id) : null;
      if (m && !en('SELECT id FROM medlem WHERE id=?', m)) throw fel(400, 'Medlemmen finns inte');
      data.medlem_id = m;
    }
    if (!Object.keys(data).length) throw fel(400, 'Inget att ändra');
    uppdatera('skipass', id, data);
    svar(res, 200, hamtaPass(id));
  }),

  // --- Liftkorten ---------------------------------------------------------
  // Försäljning kräver `kassa` och inte `liftkort`: det är pengar, och det
  // hamnar i bokföringen.
  rutt('POST', '/api/skipass/:id/liftkort', '@kassa', ({ res, param, kropp, medlem }) =>
    svar(res, 201, saljLiftkort({
      skipass_id: heltal(param.id),
      artikel_id: kropp.artikel_id,
      fran: kropp.fran,
      betalsatt: kropp.betalsatt,
      mobil: kropp.mobil,
      av: medlem,
    }))
  ),

  // Literal före parameteriserad: annars fångar /:id den här.
  rutt('POST', '/api/skipass/nfc', '@liftkort', ({ res, kropp, medlem }) =>
    svar(res, 200, kopplaNfc({ kod: kropp.kod, nfc_id: kropp.nfc_id, av: medlem }))
  ),

  rutt('POST', '/api/skipass/:id/flytta', '@kassa', ({ res, param, kropp, medlem }) =>
    svar(res, 200, flyttaKort({ fran_id: param.id, till_kod: kropp.till_kod, av: medlem }))
  ),

  // Ett sålt liftkort tas inte bort, det spärras. Raden är underlag till en
  // order som finns i bokföringen, och underlag som försvinner är ingen
  // rättelse utan ett hål.
  rutt('PATCH', '/api/liftkort/:id', '@kassa', ({ res, param, kropp, medlem }) => {
    const id = heltal(param.id);
    const k = en('SELECT * FROM liftkort WHERE id=?', id);
    if (!k) throw fel(404, 'Liftkortet finns inte');
    const data = {};
    if (kropp.status !== undefined) data.status = ettAv(kropp.status, ['giltigt', 'sparrat', 'aterkopt'], 'Status');
    // Kassan kvitterar en gästs uppgivna betalning när pengarna syns.
    if (kropp.betalning !== undefined)
      data.betalning = ettAv(kropp.betalning, ['bekraftad', 'uppgiven'], 'Betalning');
    if (kropp.anteckning !== undefined) data.anteckning = txt(kropp.anteckning, 300);
    if (!Object.keys(data).length) throw fel(400, 'Inget att ändra');

    transaktion(() => {
      uppdatera('liftkort', id, data);

      // Hål 2: kvitteringen ändrade bara liftkortets fält. Gästköpets
      // order står som 'ej_betald' med flit - pengarna är uppgivna, inte
      // sedda. När kassan säger att de syns ÄR de sedda, och då ska
      // ordern bli betald och bokföras. Förut blev kortet bekräftat,
      // ordern förblev obetald och 300 kr saknades i böckerna.
      if (data.betalning === 'bekraftad' && k.betalning === 'uppgiven' && k.order_id) {
        const order = hamtaOrder(k.order_id);
        if (order && !verifikationFor('order', order.id)) {
          // Gästköpet går via Swish; det är det enda betalsätt flödet
          // erbjuder utan kassapersonal.
          uppdatera('kundorder', order.id, { status: 'betald', betalsatt: 'swish', betald_tid: nu() });
          bokforOrder(hamtaOrder(order.id), { betalmedel: 'swish', av: medlem, medlem_id: null });
        }
      }

      // Hål 3: ett återköp var bara en statusändring. Rapporten räknade
      // bort kortet, men intäkten och betalkontot låg kvar bokförda.
      // Ett återköp på 500 kr lämnade 500 kr för hög intäkt. Nu backas
      // affären med en motverifikation, som är det bokföringen har för
      // just det här.
      if (data.status === 'aterkopt' && k.status !== 'aterkopt' && k.order_id) {
        const v = verifikationFor('order', k.order_id);
        if (v) bokforRattelse({ verifikation_id: v.id, anledning: `Återköp av liftkort ${k.namn}`, av: medlem });
      }
    });

    svar(res, 200, en('SELECT * FROM liftkort WHERE id=?', id));
  }),

  rutt('GET', '/api/liftkort/artiklar', '@liftkort', ({ res }) =>
    svar(res, 200, alla("SELECT * FROM artikel WHERE kategori='liftkort' AND aktiv=1 ORDER BY ordning, namn"))
  ),

  // --- Svepet -------------------------------------------------------------
  rutt('GET', '/api/svep', '@liftkort', ({ res, fraga }) =>
    svar(res, 200, alla(
      `SELECT s.*, m.namn AS av_namn,
              (SELECT count(DISTINCT coalesce(b.skipass_id, b.kod)) FROM blipp b WHERE b.svep_id=s.id) AS kontrollerade,
              (SELECT count(DISTINCT coalesce(b.skipass_id, b.kod)) FROM blipp b
                WHERE b.svep_id=s.id AND b.resultat<>'giltigt') AS utan
         FROM svep s LEFT JOIN medlem m ON m.id=s.av_id
        WHERE (?='' OR s.datum=?) ORDER BY s.startat DESC LIMIT 60`,
      txt(fraga.get('datum'), 10) || '', txt(fraga.get('datum'), 10) || ''
    ))
  ),

  rutt('GET', '/api/svep/:id', '@liftkort', ({ res, param }) => {
    const s = svepLage(heltal(param.id));
    if (!s) throw fel(404, 'Svepet finns inte');
    svar(res, 200, s);
  }),

  rutt('POST', '/api/svep', '@liftkort', ({ res, kropp, medlem }) => {
    // Ett pågående svep per person återanvänds i stället för att starta ett
    // nytt. Telefonen tappar nätet mitt i kön, appen laddas om, och utan
    // det här blir kontrollen två halva svep som ingen kan läsa ihop.
    const pagaende = en(
      'SELECT * FROM svep WHERE av_id=? AND avslutat IS NULL AND datum=? ORDER BY id DESC',
      medlem.id, idag()
    );
    if (pagaende) return svar(res, 200, svepLage(pagaende.id));
    const id = spara('svep', {
      namn: txt(kropp.namn, 80),
      plats: txt(kropp.plats, 60),
      av_id: medlem.id,
    });
    svar(res, 201, svepLage(id));
  }),

  rutt('PATCH', '/api/svep/:id', '@liftkort', ({ res, param, kropp }) => {
    const id = heltal(param.id);
    const s = en('SELECT * FROM svep WHERE id=?', id);
    if (!s) throw fel(404, 'Svepet finns inte');
    const data = {};
    if (kropp.namn !== undefined) data.namn = txt(kropp.namn, 80);
    if (kropp.plats !== undefined) data.plats = txt(kropp.plats, 60);
    if (kropp.avsluta) data.avslutat = s.avslutat || nu();
    if (!Object.keys(data).length) throw fel(400, 'Inget att ändra');
    uppdatera('svep', id, data);
    svar(res, 200, svepLage(id));
  }),

  // --- Rapporten ------------------------------------------------------------
  rutt('GET', '/api/liftkort/rapport', '@liftkort', ({ res, fraga }) => {
    const till = txt(fraga.get('till'), 10) || idag();
    const fran = txt(fraga.get('fran'), 10) || plusDagar(till, -30);
    if (fran > till) throw fel(400, 'Från-datumet ligger efter till-datumet');
    svar(res, 200, liftrapport({ fran, till }));
  }),

  // --- Mitt eget kort -------------------------------------------------------
  // Varje medlem, utan behörighet. Att se sitt eget kort är inte en
  // administrativ rättighet: det är att se vad man själv betalat för.
  rutt('GET', '/api/mitt/liftkort', 'medlem', ({ res, medlem }) =>
    svar(res, 200, mittLiftkort(medlem.id))
  ),

  // --- Gästen köper själv ---------------------------------------------------
  // Öppna rutter: en gäst i liftkön har inget konto, och ska inte behöva ett
  // för att köpa ett dagkort. Takfunktionen är detsamma som kioskens, för
  // en öppen rutt som skapar rader behöver ett tak.
  rutt('GET', '/api/liftkort/publik', 'oppen', ({ res }) =>
    svar(res, 200, {
      swish: swishPa() ? swishnummer() : null,
      artiklar: alla(
        `SELECT id, namn, beskrivning, pris_ore FROM artikel
          WHERE kategori='liftkort' AND aktiv=1 AND slut=0
            AND coalesce(giltighet_slag,'dag')='dag'
          ORDER BY ordning, namn`
      ),
    })
  ),

  // --- Kortnumret ur en bild ------------------------------------------------
  // Öppen av samma skäl som köpet: gästen i liftkön har inget konto, och
  // det är hen som har mest nytta av att slippa skriva av sexton tecken
  // med vantar på.
  //
  // Svaret är FÖRSLAG och aldrig en handling. Ingen blipp, ingen laddning,
  // ingen registrering sker här – en OCR-gissning som laddar ett kort av
  // sig själv laddar förr eller senare någon annans.
  rutt('POST', '/api/kortfoto', 'oppen', async ({ res, req, kropp }) => {
    // Snävare tak än de andra öppna rutterna: varje bild startar processer
    // på servern, och det är en helt annan kostnad än en uppslagning.
    tak(`kortfoto:${req.socket.remoteAddress}`, 20);
    svar(res, 200, await tolkaKortfoto(kropp.data));
  }),

  rutt('POST', '/api/liftkort/kop', 'oppen', ({ res, req, kropp }) => {
    // Taket per IP är med flit grovt. I en liftkö sitter alla bakom samma
    // wifi eller samma operatörs NAT – ett snävt tak hade stoppat en
    // skolklass och sett ut som ett trasigt system, inte som ett skydd.
    tak(`liftkop:${req.socket.remoteAddress}`, 60);
    // Det smala taket sitter i stället på kortet. Ett script som maler på
    // ett och samma kortnummer stoppas, och en familj som köper var sitt
    // dagkort märker ingenting.
    if (kropp.kod) tak(`liftkort:${normaliseraKod(kropp.kod)}`, 5);
    const { kod, eget_kort, order } = gastkop({
      artikel_id: kropp.artikel_id,
      mobil: kropp.mobil,
      kod: kropp.kod,
    });
    svar(res, 201, {
      kod,
      eget_kort,
      order: { nummer: order.nummer, belopp_ore: order.belopp_ore, kod: order.kod },
    });
  }),

  // Innan köpet: är kortet känt, går det att ladda, och har det redan ett
  // giltigt liftkort i dag? Avsiktligt magert – numret står tryckt på
  // kortet, så svaret får inte berätta vems det är.
  rutt('GET', '/api/liftkort/prova/:kod', 'oppen', ({ res, req, param }) => {
    tak(`liftprova:${req.socket.remoteAddress}`, 240);
    svar(res, 200, provaKort(param.kod));
  }),

  // Kvittot nycklas på ordern och inte på kortnumret: ett Skidata-nummer
  // står tryckt på kortet och kan läsas över en axel.
  rutt('GET', '/api/liftkort/kvitto/:nummer', 'oppen', ({ res, req, param, fraga }) => {
    tak(`liftkvitto:${req.socket.remoteAddress}`, 120);
    const k = gastkvitto(param.nummer, fraga.get('kod'));
    if (!k) throw fel(404, 'Kvittot finns inte');
    svar(res, 200, k);
  }),

  rutt('GET', '/api/liftkort/kvitto/:nummer/qr', 'oppen', async ({ res, req, param, fraga }) => {
    tak(`liftqr:${req.socket.remoteAddress}`, 60);
    const k = gastkvitto(param.nummer, fraga.get('kod'));
    if (!k) throw fel(404, 'Kvittot finns inte');
    const svg = await qrkod({ belopp_ore: k.order.belopp_ore, meddelande: `HAK ${k.order.nummer}` });
    if (!svg) throw fel(503, 'QR-koden går inte att hämta just nu');
    text(res, 200, svg, 'image/svg+xml', { 'cache-control': 'private, max-age=600' });
  }),

  // --- Offline --------------------------------------------------------------
  // Kortläget som telefonen tar med sig ned i backen, och kön tillbaka.
  rutt('GET', '/api/liftkort/kortlage', '@liftkort', ({ res, fraga }) =>
    svar(res, 200, kortlage({ dagar: heltal(fraga.get('dagar'), 7) }))
  ),

  rutt('POST', '/api/blipp/ko', '@liftkort', ({ res, kropp, medlem }) =>
    svar(res, 200, { kvitton: taEmotKo({ blippar: kropp.blippar, av: medlem }) })
  ),

  // --- Blippet ------------------------------------------------------------
  rutt('POST', '/api/blipp', '@liftkort', ({ res, kropp, medlem }) => {
    if (kropp.svep_id && !en('SELECT id FROM svep WHERE id=?', heltal(kropp.svep_id)))
      throw fel(400, 'Svepet finns inte');
    svar(res, 200, blippa({
      kod: kropp.kod,
      svep_id: kropp.svep_id,
      metod: kropp.metod,
      plats: kropp.plats,
      av: medlem,
    }));
  }),
];
