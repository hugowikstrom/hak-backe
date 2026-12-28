// Inloggning och eget konto.
import { en, kor, uppdatera } from '../db.mjs';
import {
  hasha, inloggningskonton, kontot, loggaIn, loggaUt, publikMedlem, rensaKaka, sattKaka,
  sessionAvKaka, skapaSession, stammer,
} from '../auth.mjs';
import {
  arKand, glomEnhet, godkannEnhet, rensaEnhetskaka, sattEnhetskaka,
} from '../enhet.mjs';
import { fel, kravTxt, rutt, svar, tak, txt } from '../http.mjs';

export const rutter = [
  /**
   * Inloggningen är den enda rutt där en främling får gissa, och den
   * ligger öppet på internet. Därför en spärr – men bara på de
   * misslyckade försöken.
   *
   * Den som kan sitt lösenord ska aldrig kunna låsa ut sig själv genom
   * att logga in på telefonen, surfplattan och kioskens skärm samma
   * morgon. Två räknare: en per avsändare, som stoppar den som provar
   * sig fram, och en lösare per användarnamn, som stoppar samma gissning
   * spridd över flera adresser. Användarnamnsräknaren är med flit den
   * slappare av de två – annars kunde vem som helst stänga ute
   * ordföranden från hens eget konto genom att gissa fel tio gånger.
   */
  rutt('POST', '/api/logga-in', 'oppen', ({ req, res, kropp }) => {
    // Utan lösenord: kontot valdes ur listan på en känd enhet, och valet
    // är inloggningen. Listan visas bara för den enheten, så det är inte
    // två kontroller av samma sak – det är samma kontroll på båda
    // ställena, för att listan och inloggningen ska svara likadant.
    if (!kropp.losenord) {
      if (!arKand(req.headers.cookie))
        throw fel(401, 'Den här enheten är inte känd. Skriv klubbkoden, eller logga in med lösenord.');
      const m = kontot(kropp.anvandarnamn);
      if (!m) throw fel(401, 'Kontot finns inte längre');
      const vald = skapaSession(m);
      return svar(res, 200, { medlem: publikMedlem(m) }, { 'set-cookie': sattKaka(vald.id) });
    }
    const s = loggaIn(kropp.anvandarnamn, kropp.losenord);
    if (!s) {
      const vem = String(kropp.anvandarnamn || '').trim().toLowerCase().slice(0, 80);
      try {
        tak(`inlogg:${req.socket.remoteAddress}`, 9, 600000);
        if (vem) tak(`inlogg-namn:${vem}`, 29, 600000);
      } catch {
        throw fel(429, 'För många misslyckade försök. Vänta tio minuter.');
      }
      throw fel(401, 'Fel användarnamn eller lösenord');
    }
    svar(res, 200, { medlem: publikMedlem(s.medlem) }, { 'set-cookie': sattKaka(s.id) });
  }),

  rutt('POST', '/api/logga-ut', 'oppen', ({ req, res }) => {
    loggaUt(req.headers.cookie);
    svar(res, 200, { ok: true }, { 'set-cookie': rensaKaka() });
  }),

  /**
   * Vem är jag? Appen frågar det vid varje start, och det är därför
   * kakan förnyas just här: sessionen glider framåt på servern, men
   * webbläsarens kopia har ett fast slutdatum från när den sattes. Utan
   * den här raden loggas den som använder appen varje vecka ändå ut
   * exakt ett halvår efter sin första inloggning.
   */
  rutt('GET', '/api/jag', 'oppen', ({ req, res, medlem }) => {
    const s = medlem ? sessionAvKaka(req.headers.cookie) : null;
    svar(res, 200, { medlem: publikMedlem(medlem) }, s ? { 'set-cookie': sattKaka(s.id) } : {});
  }),

  rutt('PUT', '/api/jag', 'medlem', ({ res, medlem, kropp }) => {
    uppdatera('medlem', medlem.id, {
      namn: txt(kropp.namn) ?? medlem.namn,
      epost: txt(kropp.epost),
      telefon: txt(kropp.telefon),
    });
    svar(res, 200, { medlem: publikMedlem(en('SELECT * FROM medlem WHERE id=?', medlem.id)) });
  }),

  rutt('POST', '/api/jag/losenord', 'medlem', ({ res, medlem, kropp }) => {
    if (!stammer(kravTxt(kropp.gammalt, 'Nuvarande lösenord'), medlem.losenordshash))
      throw fel(400, 'Nuvarande lösenord stämmer inte');
    const nytt = kravTxt(kropp.nytt, 'Nytt lösenord');
    // Åtta tecken. Var tre, vilket inte var ett krav utan en formalitet –
    // och klubbens gemensamma lösenord står i ett publikt repo, så den
    // som byter gör det för att få något som är sitt eget.
    if (nytt.length < 8) throw fel(400, 'Lösenordet måste vara minst åtta tecken');
    // Ett byte som inte byter något är inget byte. Gäller särskilt det
    // tvingade bytet: hela poängen är att komma bort från det lösenord
    // någon annan satt.
    if (stammer(nytt, medlem.losenordshash))
      throw fel(400, 'Det nya lösenordet är detsamma som det gamla');
    uppdatera('medlem', medlem.id, { losenordshash: hasha(nytt), byt_losen: 0 });
    kor('DELETE FROM session WHERE medlem_id=?', medlem.id);
    svar(res, 200, { ok: true, utloggad: true });
  }),

  /**
   * Gör enheten känd. Klubbkoden skrivs en gång per enhet.
   *
   * Takad hårdare än inloggningen: koden är densamma för alla och sitter
   * på en lapp i stugan, så den som gissar har bara en sak att gissa på.
   * Fem försök i halvtimmen räcker för den som skriver fel, och räcker
   * inte alls för den som provar sig fram.
   */
  rutt('POST', '/api/enhet', 'oppen', ({ req, res, kropp }) => {
    const id = godkannEnhet(kropp.kod, {
      namn: txt(kropp.namn, 60),
      agent: req.headers['user-agent'],
    });
    if (!id) {
      try {
        tak(`enhet:${req.socket.remoteAddress}`, 4, 1800000);
      } catch {
        throw fel(429, 'För många försök med klubbkoden. Vänta en halvtimme.');
      }
      throw fel(401, 'Fel klubbkod');
    }
    svar(res, 200, { kand: true, konton: inloggningskonton() }, { 'set-cookie': sattEnhetskaka(id) });
  }),

  /** Enheten glömmer. Används på en lånad dator, och av den som städar. */
  rutt('DELETE', '/api/enhet', 'oppen', ({ req, res }) => {
    glomEnhet(req.headers.cookie);
    svar(res, 200, { kand: false }, { 'set-cookie': rensaEnhetskaka() });
  }),
];
