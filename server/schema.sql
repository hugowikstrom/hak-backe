-- HAK Backe: hela databasen. Körs idempotent vid varje start.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------- Personer och behörighet ----------
CREATE TABLE IF NOT EXISTS medlem (
  id             INTEGER PRIMARY KEY,
  anvandarnamn   TEXT NOT NULL UNIQUE,
  namn           TEXT NOT NULL,
  epost          TEXT,
  telefon        TEXT,
  losenordshash  TEXT NOT NULL,
  roll           TEXT NOT NULL DEFAULT 'medlem',   -- medlem | backansvarig | anlaggningsansvarig | admin
  aktiv          INTEGER NOT NULL DEFAULT 1,
  -- Tvingat lösenordsbyte vid nästa inloggning. Sätts när ett konto fått
  -- ett lösenord någon annan känner till; nollas när medlemmen bytt själv.
  byt_losen      INTEGER NOT NULL DEFAULT 0,
  kvot_timmar    REAL,                             -- åsidosätter säsongens kvot
  kompetens      TEXT NOT NULL DEFAULT '[]',       -- JSON-lista med positionsnycklar
  anteckning     TEXT,
  -- Matrikeln. Läses bara av den som har behörigheten medlemsregister.
  medlemsnummer  TEXT,
  fornamn        TEXT,
  efternamn      TEXT,
  fodelsedatum   TEXT,
  adress         TEXT,
  postnummer     TEXT,
  ort            TEXT,
  kategori       TEXT NOT NULL DEFAULT 'aktiv',    -- aktiv | stod | familj | heders | ledare | provapa
  intradesdatum  TEXT,
  utradesdatum   TEXT,
  malsman_namn   TEXT,
  malsman_telefon TEXT,
  malsman_epost  TEXT,
  nodkontakt_namn TEXT,
  nodkontakt_telefon TEXT,
  licens         TEXT,
  licens_till    TEXT,
  samtycke_bild  INTEGER,
  samtycke_tid   TEXT,
  belastningsregister_visat TEXT,
  skapad         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS session (
  id        TEXT PRIMARY KEY,
  medlem_id INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  skapad    TEXT NOT NULL DEFAULT (datetime('now')),
  giltig_t  TEXT NOT NULL
);

-- Kända enheter: telefonen i fickan, surfplattan i stugan, datorn på
-- kansliet. En enhet blir känd genom att någon skriver klubbkoden en
-- gång, och först då visas kontolistan på inloggningssidan. Raden går
-- att ta bort, och då är enheten främmande igen.
CREATE TABLE IF NOT EXISTS enhet (
  id        TEXT PRIMARY KEY,
  namn      TEXT,
  agent     TEXT,
  skapad    TEXT NOT NULL DEFAULT (datetime('now')),
  senast    TEXT,
  giltig_t  TEXT NOT NULL
);

-- ---------- Anläggningen ----------
CREATE TABLE IF NOT EXISTS omrade (
  id      INTEGER PRIMARY KEY,
  namn    TEXT NOT NULL UNIQUE,
  slag    TEXT NOT NULL DEFAULT 'backe',          -- backe | lift | byggnad | ovrigt
  ordning INTEGER NOT NULL DEFAULT 0,
  aktiv   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS utrustning (
  id         INTEGER PRIMARY KEY,
  namn       TEXT NOT NULL,
  typ        TEXT NOT NULL,                       -- lans | flakt | pumpstation | kompressor | lift | band | pistmaskin | ovrigt
  omrade_id  INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  placering  TEXT,
  status     TEXT NOT NULL DEFAULT 'drift',       -- drift | service | ur_drift
  munstycken INTEGER,
  anteckning TEXT,
  ordning    INTEGER NOT NULL DEFAULT 0,
  aktiv      INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_utrustning_omrade ON utrustning(omrade_id);

-- ---------- Snöläggning ----------
CREATE TABLE IF NOT EXISTS snopass (
  id         INTEGER PRIMARY KEY,
  start      TEXT NOT NULL,
  slut       TEXT,
  ansvarig_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  status     TEXT NOT NULL DEFAULT 'pagar',       -- pagar | avslutat
  anteckning TEXT,
  skapad     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS matning (
  id            INTEGER PRIMARY KEY,
  tid           TEXT NOT NULL DEFAULT (datetime('now')),
  snopass_id    INTEGER REFERENCES snopass(id) ON DELETE SET NULL,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE SET NULL,
  omrade_id     INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  lufttemp      REAL,     -- °C
  luftfukt      REAL,     -- % RH
  wetbulb       REAL,     -- °C, räknas fram om den lämnas tom
  snodjup       REAL,     -- cm, mätt på marken; kopieras aldrig från förra ronden
  vattenflode   REAL,     -- l/s
  vattentryck   REAL,     -- bar
  lufttryck     REAL,     -- bar (tryckluft till lansen)
  barometer     REAL,     -- hPa
  vind_styrka   REAL,     -- m/s
  vind_riktning TEXT,
  snokvalitet   TEXT,     -- torr | normal | blot
  anteckning    TEXT,
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_matning_tid ON matning(tid);
CREATE INDEX IF NOT EXISTS idx_matning_utr ON matning(utrustning_id);

-- ---------- Checklistor ----------
CREATE TABLE IF NOT EXISTS checklistmall (
  id          INTEGER PRIMARY KEY,
  namn        TEXT NOT NULL,
  omfattning  TEXT NOT NULL DEFAULT 'allmant',    -- utrustningstyp | omrade | allmant
  utrustningstyp TEXT,
  omrade_id   INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  intervall   TEXT NOT NULL DEFAULT 'per_pass',   -- vid_start | per_pass | dagligen | veckovis | sasong
  -- Schema vid sidan av rytmen, för det tillverkaren skriver i manualen.
  intervalltyp TEXT NOT NULL DEFAULT 'handelse',   -- handelse | dagar | drifttimmar
  intervall_dagar INTEGER,
  intervall_timmar REAL,
  fonster_dagar INTEGER,                           -- hur länge efter förfall den ändå får göras
  position_nyckel TEXT,                            -- vems rond: backansvarig, fik, uthyrning …
  beskrivning TEXT,
  aktiv       INTEGER NOT NULL DEFAULT 1,
  ordning     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS checklistpunkt (
  id         INTEGER PRIMARY KEY,
  mall_id    INTEGER NOT NULL REFERENCES checklistmall(id) ON DELETE CASCADE,
  ordning    INTEGER NOT NULL DEFAULT 0,
  text       TEXT NOT NULL,
  hjalptext  TEXT,
  svarstyp   TEXT NOT NULL DEFAULT 'bock',        -- bock | varde | text
  enhet      TEXT,
  obligatorisk INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_punkt_mall ON checklistpunkt(mall_id);

CREATE TABLE IF NOT EXISTS checklistkorning (
  id            INTEGER PRIMARY KEY,
  mall_id       INTEGER NOT NULL REFERENCES checklistmall(id) ON DELETE CASCADE,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE SET NULL,
  omrade_id     INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  snopass_id    INTEGER REFERENCES snopass(id) ON DELETE SET NULL,
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  startad       TEXT NOT NULL DEFAULT (datetime('now')),
  avslutad      TEXT,
  status        TEXT NOT NULL DEFAULT 'pagar',    -- pagar | klar
  kalla         TEXT NOT NULL DEFAULT 'webb',     -- webb | mobil
  anteckning    TEXT
);
CREATE INDEX IF NOT EXISTS idx_korning_mall ON checklistkorning(mall_id);

CREATE TABLE IF NOT EXISTS checklistsvar (
  id         INTEGER PRIMARY KEY,
  korning_id INTEGER NOT NULL REFERENCES checklistkorning(id) ON DELETE CASCADE,
  punkt_id   INTEGER NOT NULL REFERENCES checklistpunkt(id) ON DELETE CASCADE,
  bockad     INTEGER NOT NULL DEFAULT 0,
  varde      REAL,
  text       TEXT,
  avvikelse  INTEGER NOT NULL DEFAULT 0,
  kommentar  TEXT,
  bild       TEXT,                                -- filnamn under data/bilder
  tid        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(korning_id, punkt_id)
);

-- ---------- Ärenden ----------
CREATE TABLE IF NOT EXISTS arende (
  id            INTEGER PRIMARY KEY,
  titel         TEXT NOT NULL,
  beskrivning   TEXT,
  typ           TEXT NOT NULL DEFAULT 'fel',      -- fel | brist | forbattring | risk
  prioritet     INTEGER NOT NULL DEFAULT 3,       -- 1 akut, 2 hog, 3 normal, 4 lag
  allvarlighet  TEXT NOT NULL DEFAULT 'begransar',-- sakerhetsrisk | driftstopp | begransar | kosmetisk
  status        TEXT NOT NULL DEFAULT 'ny',       -- ny | bekraftad | pagar | vantar | atgardad | stangd
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE SET NULL,
  omrade_id     INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  skapad_av_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  tilldelad_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  korning_id    INTEGER REFERENCES checklistkorning(id) ON DELETE SET NULL,
  deadline      TEXT,
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),
  uppdaterad    TEXT NOT NULL DEFAULT (datetime('now')),
  stangd        TEXT
);
CREATE INDEX IF NOT EXISTS idx_arende_status ON arende(status, prioritet);

CREATE TABLE IF NOT EXISTS arendehandelse (
  id        INTEGER PRIMARY KEY,
  arende_id INTEGER NOT NULL REFERENCES arende(id) ON DELETE CASCADE,
  tid       TEXT NOT NULL DEFAULT (datetime('now')),
  av_id     INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  slag      TEXT NOT NULL DEFAULT 'kommentar',    -- kommentar | status | tilldelning | atgard
  text      TEXT
);
CREATE INDEX IF NOT EXISTS idx_handelse_arende ON arendehandelse(arende_id);

-- ---------- Bemanning ----------
CREATE TABLE IF NOT EXISTS sasong (
  id            INTEGER PRIMARY KEY,
  namn          TEXT NOT NULL UNIQUE,
  start         TEXT NOT NULL,
  slut          TEXT NOT NULL,
  kvot_timmar   REAL NOT NULL DEFAULT 20,
  kvot_nattpass REAL NOT NULL DEFAULT 2,
  aktiv         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS position (
  id        INTEGER PRIMARY KEY,
  nyckel    TEXT NOT NULL UNIQUE,
  namn      TEXT NOT NULL,
  kortnamn  TEXT,
  farg      TEXT NOT NULL DEFAULT '#7aa2d0',
  ordning   INTEGER NOT NULL DEFAULT 0,
  kravs_roll TEXT,                                -- lägsta roll som får bokas
  aktiv     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS pass (
  id          INTEGER PRIMARY KEY,
  datum       TEXT NOT NULL,                      -- YYYY-MM-DD
  start       TEXT NOT NULL,                      -- HH:MM
  slut        TEXT NOT NULL,
  position_id INTEGER NOT NULL REFERENCES position(id) ON DELETE CASCADE,
  behov       INTEGER NOT NULL DEFAULT 1,
  slag        TEXT NOT NULL DEFAULT 'dag',        -- dag | kvall | natt
  vikt        REAL NOT NULL DEFAULT 1,            -- rättviseviktning
  publicerad  INTEGER NOT NULL DEFAULT 1,
  anteckning  TEXT,
  UNIQUE(datum, start, position_id)
);
CREATE INDEX IF NOT EXISTS idx_pass_datum ON pass(datum);

CREATE TABLE IF NOT EXISTS bokning (
  id        INTEGER PRIMARY KEY,
  pass_id   INTEGER NOT NULL REFERENCES pass(id) ON DELETE CASCADE,
  medlem_id INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  status    TEXT NOT NULL DEFAULT 'bokad',        -- bokad | tilldelad | narvarande | uteblev | avbokad
  kalla     TEXT NOT NULL DEFAULT 'sjalv',        -- sjalv | admin | auto
  tid       TEXT NOT NULL DEFAULT (datetime('now')),
  kommentar TEXT,
  UNIQUE(pass_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_bokning_medlem ON bokning(medlem_id);

CREATE TABLE IF NOT EXISTS otillganglighet (
  id        INTEGER PRIMARY KEY,
  medlem_id INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  fran      TEXT NOT NULL,
  till      TEXT NOT NULL,
  orsak     TEXT
);

CREATE TABLE IF NOT EXISTS insats (
  id          INTEGER PRIMARY KEY,
  medlem_id   INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  datum       TEXT NOT NULL,
  timmar      REAL NOT NULL,
  slag        TEXT NOT NULL DEFAULT 'pass',       -- pass | snolaggning | arbetsdag | ovrigt
  pass_id     INTEGER REFERENCES pass(id) ON DELETE SET NULL,
  beskrivning TEXT,
  registrerad TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(pass_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_insats_medlem ON insats(medlem_id, datum);

-- ---------- E-post ----------
CREATE TABLE IF NOT EXISTS epostlogg (
  id        INTEGER PRIMARY KEY,
  till      TEXT NOT NULL,
  amne      TEXT NOT NULL,
  text      TEXT NOT NULL,
  slag      TEXT NOT NULL DEFAULT 'ovrigt',
  skickad   TEXT,
  fel       TEXT,
  skapad    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Kiosken ----------
CREATE TABLE IF NOT EXISTS artikel (
  id          INTEGER PRIMARY KEY,
  namn        TEXT NOT NULL,
  beskrivning TEXT,
  kategori    TEXT NOT NULL DEFAULT 'ovrigt',  -- mat | dryck | godis | glass | liftkort | ovrigt
  pris_ore    INTEGER NOT NULL,
  emoji       TEXT,
  ordning     INTEGER NOT NULL DEFAULT 0,
  aktiv       INTEGER NOT NULL DEFAULT 1,
  slut        INTEGER NOT NULL DEFAULT 0,      -- tillfälligt slut i dag
  anteckning  TEXT,
  -- Liftkortsartiklar bär sin egen giltighet. Utan den vet kassan priset
  -- men inte vad kunden köpte: ett dagkort och ett säsongskort är samma
  -- rad i en order och helt olika saker i backen.
  giltighet_slag  TEXT,        -- dag | period | sasong | klipp
  giltighet_dagar INTEGER,     -- antal dagar för period
  klipp           INTEGER      -- antal klipp för klippkort
);

CREATE TABLE IF NOT EXISTS kundorder (
  id          INTEGER PRIMARY KEY,
  nummer      TEXT NOT NULL UNIQUE,            -- kort kod som ropas ut, t.ex. K42
  kod         TEXT,                            -- kundens nyckel till sin egen order
  kanal       TEXT NOT NULL DEFAULT 'qr',      -- qr | terminal | kassa
  status      TEXT NOT NULL DEFAULT 'ny',      -- ny | betald | tillagas | klar | hamtad | avbruten
  mobil       TEXT,
  belopp_ore  INTEGER NOT NULL DEFAULT 0,
  betalsatt   TEXT,                            -- swish | kort | kontant | ej_betald
  betald_tid  TEXT,
  plats       TEXT,                            -- var kunden sitter, om hen sagt det
  anteckning  TEXT,
  skapad      TEXT NOT NULL DEFAULT (datetime('now')),
  uppdaterad  TEXT NOT NULL DEFAULT (datetime('now')),
  hamtad_tid  TEXT,
  av_id       INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_order_status ON kundorder(status, skapad);

CREATE TABLE IF NOT EXISTS orderrad (
  id            INTEGER PRIMARY KEY,
  order_id      INTEGER NOT NULL REFERENCES kundorder(id) ON DELETE CASCADE,
  artikel_id    INTEGER REFERENCES artikel(id) ON DELETE SET NULL,
  namn          TEXT NOT NULL,
  styckpris_ore INTEGER NOT NULL,
  antal         INTEGER NOT NULL DEFAULT 1,
  anteckning    TEXT
);
CREATE INDEX IF NOT EXISTS idx_orderrad_order ON orderrad(order_id);

-- ---------- Skiduthyrningen ----------
CREATE TABLE IF NOT EXISTS hyrespris (
  id          INTEGER PRIMARY KEY,
  grupp       TEXT NOT NULL,                   -- paket | utrustning | tillbehor
  namn        TEXT NOT NULL,
  aldersgrupp TEXT NOT NULL DEFAULT 'alla',    -- vuxen | ungdom | barn | alla
  tid         TEXT NOT NULL,                   -- halvdag | heldag | tvadagar | tredagar | vecka
  pris_ore    INTEGER NOT NULL,
  ordning     INTEGER NOT NULL DEFAULT 0,
  aktiv       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS hyresavtal (
  id            INTEGER PRIMARY KEY,
  nummer        TEXT NOT NULL UNIQUE,          -- t.ex. U17
  mobil         TEXT,
  namn          TEXT,
  status        TEXT NOT NULL DEFAULT 'bokad', -- bokad | ute | aterlamnad | forsenad | avbruten
  belopp_ore    INTEGER NOT NULL DEFAULT 0,
  betalsatt     TEXT,
  betald_tid    TEXT,
  utlamnad_tid  TEXT,
  retur_senast  TEXT,
  retur_tid     TEXT,
  returkod      TEXT,                          -- kundens länk för att anmäla återlämning
  anteckning    TEXT,
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_hyresavtal_status ON hyresavtal(status, skapad);

CREATE TABLE IF NOT EXISTS hyresrad (
  id           INTEGER PRIMARY KEY,
  avtal_id     INTEGER NOT NULL REFERENCES hyresavtal(id) ON DELETE CASCADE,
  hyrespris_id INTEGER REFERENCES hyrespris(id) ON DELETE SET NULL,
  namn         TEXT NOT NULL,
  pris_ore     INTEGER NOT NULL,
  antal        INTEGER NOT NULL DEFAULT 1,
  markning     TEXT,                           -- utrustningens märkning, blippad vid utlämning
  aterlamnad   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_hyresrad_avtal ON hyresrad(avtal_id);

CREATE TABLE IF NOT EXISTS smslogg (
  id      INTEGER PRIMARY KEY,
  till    TEXT NOT NULL,
  text    TEXT NOT NULL,
  slag    TEXT NOT NULL DEFAULT 'ovrigt',
  skickat TEXT,
  fel     TEXT,
  skapad  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Bokföring ----------
-- Verifikationer får aldrig ändras eller tas bort. Fel rättas med en ny
-- verifikation som pekar på den felaktiga (se triggarna nedan).
CREATE TABLE IF NOT EXISTS konto (
  nummer      TEXT PRIMARY KEY,                -- BAS-konto, t.ex. 1910
  namn        TEXT NOT NULL,
  slag        TEXT NOT NULL,                   -- tillgang | skuld | intakt | kostnad
  momssats    REAL NOT NULL DEFAULT 0,
  aktiv       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS verifikation (
  id           INTEGER PRIMARY KEY,
  serie        TEXT NOT NULL,                  -- K kiosk, U uthyrning, M medlem, D diverse
  nummer       INTEGER NOT NULL,               -- obruten följd per serie och år
  ar           INTEGER NOT NULL,
  datum        TEXT NOT NULL,                  -- affärshändelsens dag
  bokford      TEXT NOT NULL DEFAULT (datetime('now')),  -- när den registrerades
  beskrivning  TEXT NOT NULL,
  motpart      TEXT,                           -- vem affären gjordes med
  belopp_ore   INTEGER NOT NULL,               -- bruttobelopp, för snabb läsning
  referens_slag TEXT,                          -- order | hyresavtal | medlemsavgift | manuell | rattelse
  referens_id  INTEGER,
  rattar_id    INTEGER REFERENCES verifikation(id),  -- den verifikation som rättas
  skapad_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  skapad_av    TEXT,                           -- namnet sparas, även om medlemmen tas bort
  underlag     TEXT,                           -- json: ordern som den såg ut
  UNIQUE(serie, ar, nummer)
);
CREATE INDEX IF NOT EXISTS idx_verifikation_datum ON verifikation(datum);
-- verifikationFor() slås upp per rad i utläggslistan och i affärerna; utan
-- index blir det en genomsökning av hela boken för varje rad.
CREATE INDEX IF NOT EXISTS idx_verifikation_referens ON verifikation(referens_slag, referens_id);

CREATE TABLE IF NOT EXISTS verifikationsrad (
  id              INTEGER PRIMARY KEY,
  verifikation_id INTEGER NOT NULL REFERENCES verifikation(id),
  konto           TEXT NOT NULL,
  beskrivning     TEXT,
  debet_ore       INTEGER NOT NULL DEFAULT 0,
  kredit_ore      INTEGER NOT NULL DEFAULT 0,
  momssats        REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_verrad_ver ON verifikationsrad(verifikation_id);

-- Behandlingshistorik: vem gjorde vad. Läggs till, ändras aldrig.
CREATE TABLE IF NOT EXISTS revision (
  id        INTEGER PRIMARY KEY,
  tid       TEXT NOT NULL DEFAULT (datetime('now')),
  medlem_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  namn      TEXT,
  handelse  TEXT NOT NULL,
  objekt    TEXT,
  detalj    TEXT
);
CREATE INDEX IF NOT EXISTS idx_revision_tid ON revision(tid);

CREATE TRIGGER IF NOT EXISTS verifikation_far_inte_andras
BEFORE UPDATE ON verifikation
BEGIN SELECT RAISE(ABORT, 'En bokförd verifikation får inte ändras. Bokför en rättelse i stället.'); END;

CREATE TRIGGER IF NOT EXISTS verifikation_far_inte_raderas
BEFORE DELETE ON verifikation
BEGIN SELECT RAISE(ABORT, 'En bokförd verifikation får inte tas bort. Bokför en rättelse i stället.'); END;

CREATE TRIGGER IF NOT EXISTS verrad_far_inte_andras
BEFORE UPDATE ON verifikationsrad
BEGIN SELECT RAISE(ABORT, 'En bokförd rad får inte ändras.'); END;

CREATE TRIGGER IF NOT EXISTS verrad_far_inte_raderas
BEFORE DELETE ON verifikationsrad
BEGIN SELECT RAISE(ABORT, 'En bokförd rad får inte tas bort.'); END;

CREATE TRIGGER IF NOT EXISTS revision_far_inte_andras
BEFORE UPDATE ON revision
BEGIN SELECT RAISE(ABORT, 'Behandlingshistoriken får inte ändras.'); END;

CREATE TRIGGER IF NOT EXISTS revision_far_inte_raderas
BEFORE DELETE ON revision
BEGIN SELECT RAISE(ABORT, 'Behandlingshistoriken får inte tas bort.'); END;

-- ---------- Föreningen: sektioner, grupper och uppdrag ----------
CREATE TABLE IF NOT EXISTS sektion (
  id      INTEGER PRIMARY KEY,
  nyckel  TEXT NOT NULL UNIQUE,
  namn    TEXT NOT NULL,
  beskrivning TEXT,
  ordning INTEGER NOT NULL DEFAULT 0,
  aktiv   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS traningsgrupp (
  id         INTEGER PRIMARY KEY,
  sektion_id INTEGER REFERENCES sektion(id) ON DELETE SET NULL,
  namn       TEXT NOT NULL,
  aldersspann TEXT,
  beskrivning TEXT,
  dag        TEXT,                              -- när gruppen tränar, fritext
  tid        TEXT,
  ordning    INTEGER NOT NULL DEFAULT 0,
  aktiv      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS gruppmedlem (
  id        INTEGER PRIMARY KEY,
  grupp_id  INTEGER NOT NULL REFERENCES traningsgrupp(id) ON DELETE CASCADE,
  medlem_id INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  roll      TEXT NOT NULL DEFAULT 'aktiv',      -- aktiv | tranare | hjalptranare | foralder
  fran      TEXT,
  till      TEXT,
  UNIQUE(grupp_id, medlem_id, roll)
);

-- Förtroendeposter och uppdrag. Styr behörigheter vid sidan av rollen.
CREATE TABLE IF NOT EXISTS uppdrag (
  id         INTEGER PRIMARY KEY,
  medlem_id  INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  slag       TEXT NOT NULL,                     -- ordforande | kassor | sekreterare | ledamot |
                                                -- suppleant | valberedning | tranare | volontar |
                                                -- sektionsansvarig | backansvarig | anlaggningsansvarig
  sektion_id INTEGER REFERENCES sektion(id) ON DELETE SET NULL,
  grupp_id   INTEGER REFERENCES traningsgrupp(id) ON DELETE SET NULL,
  fran       TEXT,
  till       TEXT,                              -- tomt = pågående
  anteckning TEXT,
  UNIQUE(medlem_id, slag, sektion_id, grupp_id)
);
CREATE INDEX IF NOT EXISTS idx_uppdrag_medlem ON uppdrag(medlem_id);

-- ---------- Medlemsavgifter ----------
CREATE TABLE IF NOT EXISTS medlemsavgift (
  id              INTEGER PRIMARY KEY,
  medlem_id       INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  sasong          TEXT NOT NULL,                -- t.ex. 2026/27
  belopp_ore      INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'obetald',  -- obetald | betald | eftergiven
  betald_tid      TEXT,
  betalsatt       TEXT,
  verifikation_id INTEGER REFERENCES verifikation(id),
  anteckning      TEXT,
  -- Förfallodagen kopieras från taxan när avgiften skapas. Att läsa den
  -- ur taxan vid varje visning hade betytt att en ändrad taxa i mars
  -- gjorde januariavgifter försenade i efterhand.
  forfallodag     TEXT,
  -- Påminnelserna räknas, för två skäl. Den som fått tre brev ska inte
  -- få ett fjärde i samma veva, och "vi har påmint" är det första
  -- styrelsen frågar innan någon stryks ur matrikeln.
  paminnelser     INTEGER NOT NULL DEFAULT 0,
  paminnelse_tid  TEXT,
  skapad          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(medlem_id, sasong)
);
CREATE INDEX IF NOT EXISTS idx_avgift_sasong ON medlemsavgift(sasong, status);

-- ---------- Träningstillfällen och närvaro ----------
-- Underlaget för LOK-stöd, kommunalt aktivitetsstöd och förbundsrapporter.
CREATE TABLE IF NOT EXISTS traningstillfalle (
  id         INTEGER PRIMARY KEY,
  grupp_id   INTEGER REFERENCES traningsgrupp(id) ON DELETE SET NULL,
  sektion_id INTEGER REFERENCES sektion(id) ON DELETE SET NULL,
  datum      TEXT NOT NULL,
  start      TEXT,
  slut       TEXT,
  plats      TEXT,
  slag       TEXT NOT NULL DEFAULT 'traning',   -- traning | tavling | lager | mote | arbetsdag
  rubrik     TEXT,
  anteckning TEXT,
  installt   INTEGER NOT NULL DEFAULT 0,
  skapad     TEXT NOT NULL DEFAULT (datetime('now')),
  av_id      INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_tillfalle_datum ON traningstillfalle(datum);

CREATE TABLE IF NOT EXISTS narvaro (
  id           INTEGER PRIMARY KEY,
  tillfalle_id INTEGER NOT NULL REFERENCES traningstillfalle(id) ON DELETE CASCADE,
  medlem_id    INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  roll         TEXT NOT NULL DEFAULT 'deltagare',  -- deltagare | ledare
  narvarande   INTEGER NOT NULL DEFAULT 1,
  anteckning   TEXT,
  UNIQUE(tillfalle_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_narvaro_tillfalle ON narvaro(tillfalle_id);

-- ---------- Idélådan ----------
-- Råinspelning, ordagrant transkript och den text människan godkänt hålls
-- isär. En uppgift i Backlog skapas aldrig utan att någon läst igenom.
CREATE TABLE IF NOT EXISTS ide (
  id              INTEGER PRIMARY KEY,
  rubrik          TEXT,
  text            TEXT,                          -- det inlämnaren står för
  transkript      TEXT,                          -- ordagrant från tal-till-text
  ljudfil         TEXT,                          -- filnamn under data/ljud
  sekunder        REAL,
  -- ny → granskad → skickad (arbetet beställt) → levererad (rapport finns)
  -- → godkand | gor_om. En idé som ska göras om går tillbaka till skickad.
  status          TEXT NOT NULL DEFAULT 'ny',
  kategori        TEXT,                          -- backen | fiket | traning | ekonomi | ovrigt
  skapad_av_id    INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  skapad_av       TEXT,
  skapad          TEXT NOT NULL DEFAULT (datetime('now')),
  anteckning      TEXT,
  backlog_projekt TEXT,
  backlog_ref     TEXT,
  skickad_tid     TEXT,
  skickad_av      TEXT,
  -- Vem som bygger: claude | codex | manuell. Står på idén och inte bara i
  -- Backlog, för att rapporten ska kunna hitta tillbaka hit.
  utforare        TEXT,
  -- Rapporten: vad som faktiskt gjordes. Skrivs av den som byggt, och är
  -- frågan till inlämnaren – blev det det du menade?
  rapport         TEXT,
  rapport_tid     TEXT,
  rapport_av      TEXT,
  -- Inlämnarens svar. Tomt vid godkänt, motiveringen vid gör om.
  svar            TEXT,
  svar_tid        TEXT,
  svar_av         TEXT,
  -- Hur många gånger idén gjorts om. En idé som gått tre varv är en idé
  -- som inte var förstådd, och det ska synas.
  rundor          INTEGER NOT NULL DEFAULT 0,
  -- Var i appen den lämnades. "Det funkar inte" är obrukbart;
  -- "det funkar inte på Bemanning" går att göra något åt.
  sida            TEXT
);
CREATE INDEX IF NOT EXISTS idx_ide_status ON ide(status, skapad);

-- ---------- Medlemmarnas plånbok ----------
-- Pengar som klubben håller åt medlemmen. En skuld i bokföringen, och
-- transaktionerna är lika orörbara som verifikationerna.
CREATE TABLE IF NOT EXISTS planbokstransaktion (
  id              INTEGER PRIMARY KEY,
  medlem_id       INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  slag            TEXT NOT NULL,                 -- insattning | kop | aterbetalning | justering
  belopp_ore      INTEGER NOT NULL,              -- plus in, minus ut
  saldo_efter_ore INTEGER NOT NULL,
  referens_slag   TEXT,
  referens_id     INTEGER,
  verifikation_id INTEGER REFERENCES verifikation(id),
  beskrivning     TEXT,
  skapad          TEXT NOT NULL DEFAULT (datetime('now')),
  av_id           INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  av              TEXT
);
CREATE INDEX IF NOT EXISTS idx_planbok_medlem ON planbokstransaktion(medlem_id, id);

CREATE TRIGGER IF NOT EXISTS planbok_far_inte_andras
BEFORE UPDATE ON planbokstransaktion
BEGIN SELECT RAISE(ABORT, 'En plånbokstransaktion får inte ändras. Bokför en justering i stället.'); END;

CREATE TRIGGER IF NOT EXISTS planbok_far_inte_raderas
BEFORE DELETE ON planbokstransaktion
BEGIN SELECT RAISE(ABORT, 'En plånbokstransaktion får inte tas bort.'); END;

-- Klubbens inställningar: rabattsats och annat som ska gå att ändra utan kod.
CREATE TABLE IF NOT EXISTS installning (
  nyckel      TEXT PRIMARY KEY,
  varde       TEXT NOT NULL,
  beskrivning TEXT
);

-- ---------------------------------------------------------------------------
-- Drift: komponenter, driftjournal och incidenter
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS leverantor (
  id        INTEGER PRIMARY KEY,
  namn      TEXT NOT NULL,
  kontakt   TEXT,
  telefon   TEXT,
  epost     TEXT,
  anteckning TEXT,
  aktiv     INTEGER NOT NULL DEFAULT 1
);

-- En utrustning består av delar. Fel sätts på delen, så att statistiken kan
-- svara på vilken backventil som krånglar – inte bara vilken kanon.
CREATE TABLE IF NOT EXISTS komponent (
  id            INTEGER PRIMARY KEY,
  utrustning_id INTEGER NOT NULL REFERENCES utrustning(id) ON DELETE CASCADE,
  namn          TEXT NOT NULL,
  slag          TEXT,                              -- ventil | filter | slang | el | motor | ovrigt
  artikelnummer TEXT,
  leverantor_id INTEGER REFERENCES leverantor(id) ON DELETE SET NULL,
  anteckning    TEXT,
  ordning       INTEGER NOT NULL DEFAULT 0,
  aktiv         INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_komponent_utr ON komponent(utrustning_id);

-- Olyckor och tillbud. Bär personuppgifter: egen behörighet, egen gallring.
CREATE TABLE IF NOT EXISTS incident (
  id            INTEGER PRIMARY KEY,
  tid           TEXT NOT NULL,
  slag          TEXT NOT NULL DEFAULT 'gastincident', -- arbetsskada | gastincident | tillbud | driftavvikelse
  plats         TEXT,
  omrade_id     INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  beskrivning   TEXT NOT NULL,
  uppgiven_orsak TEXT,
  forhallanden  TEXT,                              -- väder och pist vid tillfället
  insatser      TEXT,                              -- vad som gjordes
  vittnen       TEXT,
  -- Personuppgifter hålls i egna fält så de kan gallras utan att
  -- händelsebeskrivningen förstörs.
  person_namn   TEXT,
  person_kontakt TEXT,
  person_alder  INTEGER,
  skada         TEXT,
  rapporterad_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  personal      TEXT,                              -- inblandad personal, fritext
  uppfoljning_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'rapporterad', -- rapporterad | granskad | uppfoljd | avslutad
  arende_id     INTEGER REFERENCES arende(id) ON DELETE SET NULL,
  gallras       TEXT,                              -- datum då personuppgifterna ska bort
  gallrad       TEXT,
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),
  uppdaterad    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_incident_tid ON incident(tid DESC);

-- Driftjournalen: en rad per sak som hänt i anläggningen, oavsett om den
-- kom från en rond, en mätning, ett tal eller en knapptryckning.
CREATE TABLE IF NOT EXISTS driftpost (
  id            INTEGER PRIMARY KEY,
  tid           TEXT NOT NULL DEFAULT (datetime('now')),  -- när det hände
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),  -- när det skrevs in
  slag          TEXT NOT NULL DEFAULT 'observation',      -- observation | atgard | rond | matning | incident | larm
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE SET NULL,
  komponent_id  INTEGER REFERENCES komponent(id) ON DELETE SET NULL,
  omrade_id     INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  korning_id    INTEGER REFERENCES checklistkorning(id) ON DELETE SET NULL,
  matning_id    INTEGER REFERENCES matning(id) ON DELETE SET NULL,
  arende_id     INTEGER REFERENCES arende(id) ON DELETE SET NULL,
  incident_id   INTEGER REFERENCES incident(id) ON DELETE SET NULL,
  pass_id       INTEGER REFERENCES pass(id) ON DELETE SET NULL,
  text          TEXT,                              -- det människan står för
  transkript    TEXT,                              -- ordagrant tal, skrivs aldrig över
  ljudfil       TEXT,                              -- filnamn under data/ljud
  forslag       TEXT,                              -- AI:ns tolkning som JSON, oförändrad
  ai_modell     TEXT,                              -- vilken modell som tolkade
  bekraftad     TEXT,                              -- när en människa godkände
  bekraftad_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  kalla         TEXT NOT NULL DEFAULT 'webb'       -- webb | mobil | sensor | system
);
CREATE INDEX IF NOT EXISTS idx_driftpost_tid ON driftpost(tid DESC);
CREATE INDEX IF NOT EXISTS idx_driftpost_utr ON driftpost(utrustning_id, tid DESC);

-- Vem som läst en incident. Spårbar åtkomst är ett krav, inte en finess.
CREATE TABLE IF NOT EXISTS incidentatkomst (
  id          INTEGER PRIMARY KEY,
  incident_id INTEGER NOT NULL REFERENCES incident(id) ON DELETE CASCADE,
  medlem_id   INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  tid         TEXT NOT NULL DEFAULT (datetime('now')),
  slag        TEXT NOT NULL DEFAULT 'las'          -- las | andra | gallra
);
CREATE INDEX IF NOT EXISTS idx_incidentatkomst ON incidentatkomst(incident_id, tid DESC);

-- ---------------------------------------------------------------------------
-- Underhåll: dokument, serviceplaner, åtgärder och reservdelar
-- ---------------------------------------------------------------------------

-- Manualer och ritningar. Originalet sparas alltid; texten dras ut för att
-- kunna läsas av både människa och modell.
CREATE TABLE IF NOT EXISTS dokument (
  id            INTEGER PRIMARY KEY,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE SET NULL,
  namn          TEXT NOT NULL,
  slag          TEXT NOT NULL DEFAULT 'manual',   -- manual | ritning | protokoll | intyg | ovrigt
  filnamn       TEXT NOT NULL,                     -- under data/dokument
  mediatyp      TEXT,
  storlek       INTEGER,
  sidor         INTEGER,
  text          TEXT,                              -- uttagen text, för sökning och tolkning
  version       INTEGER NOT NULL DEFAULT 1,
  ersatter_id   INTEGER REFERENCES dokument(id) ON DELETE SET NULL,
  aktuell       INTEGER NOT NULL DEFAULT 1,
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  uppladdad     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dokument_utr ON dokument(utrustning_id, aktuell);

-- Återkommande underhåll. En plan är ett förslag tills någon godkänt den:
-- en modell får läsa manualen, men inte bestämma anläggningens serviceplan.
CREATE TABLE IF NOT EXISTS serviceplan (
  id            INTEGER PRIMARY KEY,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE CASCADE,
  komponent_id  INTEGER REFERENCES komponent(id) ON DELETE SET NULL,
  namn          TEXT NOT NULL,
  instruktion   TEXT,
  intervalltyp  TEXT NOT NULL DEFAULT 'dagar',     -- dagar | veckor | manader | sasong | drifttimmar | handelse
  intervall     REAL,                              -- antal dagar/veckor/månader/timmar
  manad         INTEGER,                           -- för sasong: månadsnummer 1–12
  kompetens     TEXT,                              -- t.ex. "behörig lifttekniker"
  kritisk       INTEGER NOT NULL DEFAULT 0,        -- får aldrig skjutas för belastning
  dokument_id   INTEGER REFERENCES dokument(id) ON DELETE SET NULL,
  kallsida      TEXT,                              -- var i manualen det står
  kallcitat     TEXT,                              -- det stycke tolkningen byggde på
  osaker        INTEGER NOT NULL DEFAULT 0,        -- tolkningen kunde inte läsa ut intervallet
  status        TEXT NOT NULL DEFAULT 'forslag',   -- forslag | godkand | vilande | avfard
  godkand_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  godkand_tid   TEXT,
  senast_utford TEXT,
  senast_timmar REAL,                              -- drifttimmar vid senaste service
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_serviceplan_utr ON serviceplan(utrustning_id, status);

-- Ett konkret arbete: planerat, utfört eller inställt.
CREATE TABLE IF NOT EXISTS serviceatgard (
  id            INTEGER PRIMARY KEY,
  serviceplan_id INTEGER REFERENCES serviceplan(id) ON DELETE SET NULL,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE SET NULL,
  komponent_id  INTEGER REFERENCES komponent(id) ON DELETE SET NULL,
  namn          TEXT NOT NULL,
  planerad      TEXT,                              -- datum
  utford        TEXT,
  status        TEXT NOT NULL DEFAULT 'planerad',  -- planerad | pagar | utford | installd
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  utford_av_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  arbetstimmar  REAL,
  kostnad_ore   INTEGER NOT NULL DEFAULT 0,        -- arbete och köpt tjänst
  anteckning    TEXT,
  arende_id     INTEGER REFERENCES arende(id) ON DELETE SET NULL,
  skapad        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_serviceatgard_tid ON serviceatgard(planerad, status);

-- Reservdelar: vad som finns, vad det kostade och vad som går åt.
CREATE TABLE IF NOT EXISTS reservdel (
  id            INTEGER PRIMARY KEY,
  namn          TEXT NOT NULL,
  artikelnummer TEXT,
  leverantor_id INTEGER REFERENCES leverantor(id) ON DELETE SET NULL,
  enhet         TEXT NOT NULL DEFAULT 'st',
  pris_ore      INTEGER,                           -- senast kända pris
  pris_datum    TEXT,
  lager         REAL NOT NULL DEFAULT 0,
  minlager      REAL NOT NULL DEFAULT 0,
  placering     TEXT,
  anteckning    TEXT,
  aktiv         INTEGER NOT NULL DEFAULT 1
);

-- Vilka delar som passar vad, så att rätt artikelnummer finns till hands.
CREATE TABLE IF NOT EXISTS reservdelspassning (
  id           INTEGER PRIMARY KEY,
  reservdel_id INTEGER NOT NULL REFERENCES reservdel(id) ON DELETE CASCADE,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE CASCADE,
  komponent_id INTEGER REFERENCES komponent(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reservdelsuttag (
  id             INTEGER PRIMARY KEY,
  reservdel_id   INTEGER NOT NULL REFERENCES reservdel(id) ON DELETE CASCADE,
  antal          REAL NOT NULL DEFAULT 1,          -- negativt antal = inleverans
  pris_ore       INTEGER,                          -- styckpris vid tillfället
  tid            TEXT NOT NULL DEFAULT (datetime('now')),
  av_id          INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  serviceatgard_id INTEGER REFERENCES serviceatgard(id) ON DELETE SET NULL,
  arende_id      INTEGER REFERENCES arende(id) ON DELETE SET NULL,
  anteckning     TEXT
);
CREATE INDEX IF NOT EXISTS idx_uttag_del ON reservdelsuttag(reservdel_id, tid DESC);

-- Perioder då planerat underhåll helst undviks. Obligatoriskt underhåll
-- flyttas aldrig hit – verksamhetens belastning är inte ett skäl.
CREATE TABLE IF NOT EXISTS hogbelastning (
  id      INTEGER PRIMARY KEY,
  namn    TEXT NOT NULL,
  fran    TEXT NOT NULL,
  till    TEXT NOT NULL,
  anteckning TEXT
);

-- ---------------------------------------------------------------------------
-- Snöläggningsbemanning: tillgänglighet, fönster och förfrågningar
-- ---------------------------------------------------------------------------

-- Vad man själv säger om säsongen. Nivån är ett önskemål, inte ett löfte –
-- och den ersätter varken kompetenskrav eller rättvis fördelning.
CREATE TABLE IF NOT EXISTS tillganglighet (
  id         INTEGER PRIMARY KEY,
  medlem_id  INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  sasong_id  INTEGER REFERENCES sasong(id) ON DELETE CASCADE,
  niva       TEXT NOT NULL DEFAULT 'kanske',      -- garna | kanske | vid_brist | nej
  nattpass   INTEGER NOT NULL DEFAULT 1,          -- kan ta nattpass
  helger     INTEGER NOT NULL DEFAULT 1,
  max_pass   INTEGER,                             -- tak per vecka, om man satt ett
  kommentar  TEXT,
  uppdaterad TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(medlem_id, sasong_id)
);

-- Ett prognostiserat produktionsfönster som någon tagit ställning till.
CREATE TABLE IF NOT EXISTS snofonster (
  id            INTEGER PRIMARY KEY,
  fran          TEXT NOT NULL,                    -- YYYY-MM-DD HH:MM
  till          TEXT NOT NULL,
  lagsta_wetbulb REAL,
  timmar        REAL,
  kalla         TEXT NOT NULL DEFAULT 'prognos',  -- prognos | manuell
  status        TEXT NOT NULL DEFAULT 'forslag',  -- forslag | planerat | avfardat | genomfort
  anteckning    TEXT,
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  skapad        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- En fråga till en medlem om ett pass. Skild från bokning med flit: en
-- skickad förfråga är inte en bemannad position.
CREATE TABLE IF NOT EXISTS forfragan (
  id         INTEGER PRIMARY KEY,
  pass_id    INTEGER NOT NULL REFERENCES pass(id) ON DELETE CASCADE,
  medlem_id  INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'skickad',     -- skickad | accepterad | avbojd | aterkallad
  omgang     INTEGER NOT NULL DEFAULT 1,          -- 1 = tillfrågade först, 2 = reserver
  skickad    TEXT NOT NULL DEFAULT (datetime('now')),
  svarad     TEXT,
  kanal      TEXT NOT NULL DEFAULT 'epost',
  kommentar  TEXT,
  UNIQUE(pass_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_forfragan_medlem ON forfragan(medlem_id, status);

-- Förhandsanmälda uppgifter inför ett hyresbesök. Uppgifterna är ett
-- underlag för att plocka fram rätt storlekar i förväg – utprovning och
-- inställning av bindningar görs av personal på plats, alltid.
CREATE TABLE IF NOT EXISTS hyresgast (
  id          INTEGER PRIMARY KEY,
  avtal_id    INTEGER NOT NULL REFERENCES hyresavtal(id) ON DELETE CASCADE,
  namn        TEXT,
  alder       INTEGER,
  langd_cm    INTEGER,
  vikt_kg     INTEGER,
  skostorlek  TEXT,
  niva        TEXT,                             -- nyborjare | van | erfaren
  onskemal    TEXT,                             -- slalom | carving | twintip | snowboard | pulka
  hjalm       INTEGER NOT NULL DEFAULT 0,
  anteckning  TEXT,
  framplockat INTEGER NOT NULL DEFAULT 0,
  framplockat_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_hyresgast ON hyresgast(avtal_id);

-- ---------------------------------------------------------------------------
-- Positioner i backen, och vilken maskin som står där
-- ---------------------------------------------------------------------------

-- En plats i backen där snö läggs. Platsen är fast: vattenuttaget, elen och
-- slangdragningen hör till den. Maskinen som står där byts.
--
-- Tabellen heter snoplats och inte position, för `position` är redan
-- bemanningens positioner. I gränssnittet heter den "position", som i backen.
CREATE TABLE IF NOT EXISTS snoplats (
  id           INTEGER PRIMARY KEY,
  nummer       INTEGER,                          -- 1–12, som folk säger
  namn         TEXT NOT NULL,                    -- "Lans 4", "Fläktplats 2"
  slag         TEXT NOT NULL DEFAULT 'lans',     -- lans | flakt | annat
  omrade_id    INTEGER REFERENCES omrade(id) ON DELETE SET NULL,
  placering    TEXT,
  meter_fran_topp REAL,
  vattenuttag  TEXT,                             -- märkning på uttaget
  elanslutning TEXT,
  anteckning   TEXT,
  ordning      INTEGER NOT NULL DEFAULT 0,
  aktiv        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_snoplats ON snoplats(slag, ordning);

-- Vilken maskin som stått på vilken plats, och när. Historiken är poängen:
-- ett fel på en kanon ska följa kanonen när den flyttas, och ett fel på ett
-- vattenuttag ska stanna på platsen.
CREATE TABLE IF NOT EXISTS uppstallning (
  id            INTEGER PRIMARY KEY,
  snoplats_id   INTEGER NOT NULL REFERENCES snoplats(id) ON DELETE CASCADE,
  utrustning_id INTEGER NOT NULL REFERENCES utrustning(id) ON DELETE CASCADE,
  fran          TEXT NOT NULL DEFAULT (datetime('now')),
  till          TEXT,
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  anteckning    TEXT
);
CREATE INDEX IF NOT EXISTS idx_uppstallning_plats ON uppstallning(snoplats_id, till);
CREATE INDEX IF NOT EXISTS idx_uppstallning_utr ON uppstallning(utrustning_id, till);

-- ---------------------------------------------------------------------------
-- Behörighetsgrupper
-- ---------------------------------------------------------------------------

-- En medlem kan tillhöra flera grupper, och gruppen ger tillträde till delar
-- av systemet. Rollen räcker inte: den är en enda nivå, och verkligheten är
-- att samma person är kassör, står i kiosken och kör pistmaskin.
--
-- Namnet är inte godtyckligt. `traningsgrupp` och dess `gruppmedlem` är
-- redan upptagna av träningsverksamheten – Freeski, U12, och så vidare. De
-- grupperna handlar om vem som tränar med vem, inte om vem som får se vad.
-- Blandar man ihop dem får en tolvåring kassabehörighet för att hen råkar
-- träna i en grupp som har en tränare.
--
-- Gruppen *lägger till*. Den tar aldrig bort något en medlem redan har via
-- sin roll eller sitt uppdrag, och den kan inte sänka någon.
CREATE TABLE IF NOT EXISTS behorighetsgrupp (
  id          INTEGER PRIMARY KEY,
  nyckel      TEXT NOT NULL UNIQUE,              -- 'snoganget', 'kioskvardar'
  namn        TEXT NOT NULL,
  beskrivning TEXT,
  -- Lägsta roll gruppen ger. Null betyder att gruppen bara ger behörigheter.
  -- Höjer aldrig någon som redan står högre.
  roll_golv   TEXT,
  inbyggd     INTEGER NOT NULL DEFAULT 0,        -- grundgrupper: går inte att ta bort
  ordning     INTEGER NOT NULL DEFAULT 0,
  aktiv       INTEGER NOT NULL DEFAULT 1
);

-- Behörigheterna gruppen ger, med namnen ur BEHORIGHETER i behorighet.mjs.
CREATE TABLE IF NOT EXISTS gruppbehorighet (
  grupp_id   INTEGER NOT NULL REFERENCES behorighetsgrupp(id) ON DELETE CASCADE,
  behorighet TEXT NOT NULL,
  PRIMARY KEY (grupp_id, behorighet)
);

-- Arbetsytorna gruppen öppnar. Den som går med i kioskvärdarna ska få
-- kioskens vy i ytväljaren, inte bara rätten att slå på kassan.
CREATE TABLE IF NOT EXISTS gruppyta (
  grupp_id INTEGER NOT NULL REFERENCES behorighetsgrupp(id) ON DELETE CASCADE,
  yta      TEXT NOT NULL,
  PRIMARY KEY (grupp_id, yta)
);

-- Vem som tillhör vilken grupp. `till` i förfluten tid betyder att
-- tillhörigheten upphört, men raden ligger kvar: att någon haft
-- kassabehörighet en säsong är en uppgift värd att kunna svara på.
CREATE TABLE IF NOT EXISTS grupptillhorighet (
  id        INTEGER PRIMARY KEY,
  grupp_id  INTEGER NOT NULL REFERENCES behorighetsgrupp(id) ON DELETE CASCADE,
  medlem_id INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  fran      TEXT NOT NULL DEFAULT (date('now')),
  -- Sista dagen tillhörigheten gäller, till och med. Ett planerat slut:
  -- "volontär till och med 30 april".
  till      TEXT,
  -- Återkallad här och nu. Skild från `till` med flit: ett planerat slut
  -- gäller dagen ut, men den som tas ur en grupp ska tappa tillträdet
  -- direkt – inte vid midnatt. Datumet i `till` får stå kvar och berätta
  -- vilken dag det hände.
  aterkallad TEXT,
  av_id     INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  UNIQUE(grupp_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_grupptillhorighet_medlem ON grupptillhorighet(medlem_id, till);
CREATE INDEX IF NOT EXISTS idx_grupptillhorighet_grupp ON grupptillhorighet(grupp_id, till);

-- ---------------------------------------------------------------------------
-- Utlägg
-- ---------------------------------------------------------------------------

-- En medlem som lagt ut egna pengar för klubben. Hela poängen är att den
-- som handlat ska slippa maila ett kvitto till kassören och sedan vänta på
-- att någon kommer ihåg det: hen fotar kvittot i mobilen och ser själv var
-- ärendet ligger.
--
-- Tre statusar och inte fler: ny, godkänd, utbetald. Avslag är en egen
-- status eftersom ett avslag måste bära ett skäl – ett utlägg som bara
-- försvinner är värre än ett som nekas.
CREATE TABLE IF NOT EXISTS utlagg (
  id            INTEGER PRIMARY KEY,
  medlem_id     INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  datum         TEXT NOT NULL,                    -- inköpsdatum, inte inlämningsdatum
  belopp_ore    INTEGER NOT NULL,
  moms_ore      INTEGER,                          -- om kvittot visar den
  syfte         TEXT NOT NULL,
  kategori      TEXT NOT NULL DEFAULT 'ovrigt',   -- backen | fiket | traning | tavling | kontor | resa | ovrigt
  kvitto        TEXT,                             -- bildfil i data/bilder
  status        TEXT NOT NULL DEFAULT 'ny',       -- ny | godkand | utbetald | avslagen
  utbetalning   TEXT NOT NULL DEFAULT 'bank',     -- bank | planbok
  granskad_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  granskad_tid  TEXT,
  betald_tid    TEXT,
  avslagsskal   TEXT,
  anteckning    TEXT,
  skapad        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_utlagg_status ON utlagg(status, skapad);
CREATE INDEX IF NOT EXISTS idx_utlagg_medlem ON utlagg(medlem_id, skapad);

-- ---------------------------------------------------------------------------
-- Evenemang: läger, tävlingar, aktiviteter
-- ---------------------------------------------------------------------------

-- Skilt från `traningstillfalle` med flit. Ett träningstillfälle är en
-- återkommande kvällsträning för en grupp; ett evenemang är en resa till
-- Kläppen med anmälan, avgift, platsbegränsning och sista anmälningsdag.
-- Att trycka in båda i samma tabell gör att det ena alltid får fält det
-- inte behöver.
CREATE TABLE IF NOT EXISTS evenemang (
  id            INTEGER PRIMARY KEY,
  slag          TEXT NOT NULL DEFAULT 'aktivitet', -- lager | tavling | aktivitet | mote
  namn          TEXT NOT NULL,
  plats         TEXT,
  start         TEXT NOT NULL,                     -- datum eller datum+tid
  slut          TEXT,
  sista_anmalan TEXT,
  avgift_ore    INTEGER NOT NULL DEFAULT 0,
  platser       INTEGER,                           -- null = obegränsat
  beskrivning   TEXT,
  sektion_id    INTEGER REFERENCES sektion(id) ON DELETE SET NULL,
  grupp_id      INTEGER REFERENCES traningsgrupp(id) ON DELETE SET NULL,
  ansvarig_id   INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'oppet',     -- planerat | oppet | genomfort | installt
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_evenemang_start ON evenemang(start, status);

-- Anmälan. Är evenemanget fullt hamnar nästa i reservkön, och reserverna
-- behåller sin ordning – den som anmälde sig först står först även när
-- någon hoppar av.
CREATE TABLE IF NOT EXISTS evenemangsanmalan (
  id            INTEGER PRIMARY KEY,
  evenemang_id  INTEGER NOT NULL REFERENCES evenemang(id) ON DELETE CASCADE,
  medlem_id     INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'anmald',    -- anmald | reserv | avbokad
  anmald_tid    TEXT NOT NULL DEFAULT (datetime('now')),
  betald_tid    TEXT,
  betalsatt     TEXT,                              -- planbok | swish | kort | kontant | faktura
  behov         TEXT,                              -- specialkost, allergier, annat
  anteckning    TEXT,
  UNIQUE(evenemang_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_anmalan_evenemang ON evenemangsanmalan(evenemang_id, status, anmald_tid);

-- ---------------------------------------------------------------------------
-- Samåkning
-- ---------------------------------------------------------------------------

-- Vem som kör och vem som åker med. Hör oftast till ett evenemang, men
-- behöver inte: en samåkning till lördagsträningen är lika användbar.
CREATE TABLE IF NOT EXISTS samakning (
  id            INTEGER PRIMARY KEY,
  evenemang_id  INTEGER REFERENCES evenemang(id) ON DELETE CASCADE,
  forare_id     INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  fran          TEXT NOT NULL,                     -- "Härnösand, Coop Maxi"
  avresa        TEXT NOT NULL,                     -- datum och tid
  platser       INTEGER NOT NULL DEFAULT 3,
  bil           TEXT,
  anteckning    TEXT,
  status        TEXT NOT NULL DEFAULT 'oppen',     -- oppen | installd
  skapad        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_samakning_avresa ON samakning(avresa, status);

CREATE TABLE IF NOT EXISTS samakningsplats (
  id            INTEGER PRIMARY KEY,
  samakning_id  INTEGER NOT NULL REFERENCES samakning(id) ON DELETE CASCADE,
  medlem_id     INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  pastigning    TEXT,                              -- om hen kliver på någon annanstans
  status        TEXT NOT NULL DEFAULT 'bokad',     -- bokad | avbokad
  skapad        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(samakning_id, medlem_id)
);

-- ---------------------------------------------------------------------------
-- Räkenskapsår, kassaavstämning och räkenskapsunderlag
--
-- Bokföringslagen (1999:1078) gäller för föreningen oavsett skattestatus.
-- Det tre tabellerna här bär de krav som inte går att uppfylla med bara en
-- verifikationstabell: att året tar slut och låses, att kontanterna i lådan
-- stäms av mot böckerna, och att underlagen finns kvar i sju år.
-- ---------------------------------------------------------------------------

-- BFL 1 kap 4 §, 3 kap. Verifikationsnumren löper obrutet inom ett
-- räkenskapsår, och när året är låst går ingenting mer att bokföra på det.
-- `gallras` räknas ut vid skapandet enligt BFL 7 kap 2 §: till och med
-- sjunde året efter utgången av det kalenderår då räkenskapsåret avslutades.
CREATE TABLE IF NOT EXISTS rakenskapsar (
  id          INTEGER PRIMARY KEY,
  beteckning  TEXT NOT NULL UNIQUE,            -- "2026" eller "2026/27"
  fran        TEXT NOT NULL,
  till        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'oppet',   -- oppet | last
  last_tid    TEXT,
  last_av_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  last_av     TEXT,
  arkiv_tid   TEXT,                            -- när arkivet senast togs fram
  gallras     TEXT NOT NULL,                   -- BFL 7:2, arkiveringstidens slut
  automatiskt INTEGER NOT NULL DEFAULT 0,      -- skapat av systemet, inte valt
  skapad      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rakenskapsar_period ON rakenskapsar(fran, till);

-- Dagsavslut: kontanterna i lådan mot kontanterna i boken.
--
-- Ingen lag kräver avstämningen i sig, men BFL 5 kap 2 § kräver att
-- kontanta in- och utbetalningar bokförs senast påföljande arbetsdag, och
-- utan en räkning vet man inte om boken stämmer. En differens är i sig
-- ingen oegentlighet – men en obokförd differens är det.
CREATE TABLE IF NOT EXISTS kassaavstamning (
  id              INTEGER PRIMARY KEY,
  datum           TEXT NOT NULL,
  kassa           TEXT NOT NULL DEFAULT 'fiket',  -- fiket | uthyrningen | ovrigt
  vaxelkassa_ore  INTEGER NOT NULL DEFAULT 0,     -- det som låg i lådan vid start
  raknat_ore      INTEGER NOT NULL,               -- räknat vid dagens slut
  bokfort_ore     INTEGER NOT NULL,               -- kontant enligt böckerna
  differens_ore   INTEGER NOT NULL,
  kommentar       TEXT,
  verifikation_id INTEGER REFERENCES verifikation(id),  -- differensen, om den bokförts
  av_id           INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  av              TEXT,
  skapad          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(datum, kassa)
);

-- Underlagen till en verifikation: kvittofoton, kontoutdrag, avtal.
--
-- BFL 5 kap 7 § kräver upplysning om vilka handlingar som ligger till grund
-- för affärshändelsen och var de finns. BFL 7 kap 1–2 §§ kräver att de
-- bevaras i varaktig form i sju år. Därför pekar raden ut filen med namn
-- och storlek, så att en saknad fil går att upptäcka – en trasig länk till
-- ett kvitto är en lucka i räkenskapsinformationen, inte ett skönhetsfel.
CREATE TABLE IF NOT EXISTS rakenskapsunderlag (
  id              INTEGER PRIMARY KEY,
  verifikation_id INTEGER NOT NULL REFERENCES verifikation(id),
  slag            TEXT NOT NULL,                  -- kvitto | avtal | kontoutdrag | rapport | ovrigt
  beskrivning     TEXT NOT NULL,
  katalog         TEXT,                           -- bilder | dokument
  filnamn         TEXT,
  mediatyp        TEXT,
  storlek         INTEGER,
  skapad          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_underlag_ver ON rakenskapsunderlag(verifikation_id);

-- Underlaget är räkenskapsinformation och lyder under samma orörbarhet som
-- verifikationen det hör till.
CREATE TRIGGER IF NOT EXISTS underlag_far_inte_andras
BEFORE UPDATE ON rakenskapsunderlag
BEGIN SELECT RAISE(ABORT, 'Ett underlag till en bokförd verifikation får inte ändras.'); END;

CREATE TRIGGER IF NOT EXISTS underlag_far_inte_raderas
BEFORE DELETE ON rakenskapsunderlag
BEGIN SELECT RAISE(ABORT, 'Ett underlag till en bokförd verifikation får inte tas bort.'); END;

-- Ett låst räkenskapsår får öppnas igen bara genom att raden skrivs om med
-- avsikt; däremot får det aldrig raderas, för då försvinner spåret av att
-- året någonsin varit stängt.
CREATE TRIGGER IF NOT EXISTS rakenskapsar_far_inte_raderas
BEFORE DELETE ON rakenskapsar
BEGIN SELECT RAISE(ABORT, 'Ett räkenskapsår får inte tas bort.'); END;

-- ---------------------------------------------------------------------------
-- Projektsidan
--
-- En levande beskrivning av vad som byggs, varför, och när det ska vara i
-- drift. Den finns för att styrelsen och medlemmarna ska kunna följa
-- arbetet utan att fråga, och för att idéer ska kunna lämnas där de hör
-- hemma – vid den del de gäller.
--
-- Sidan går att läsa utan inloggning. Att lämna något kräver konto: en
-- idé utan avsändare går inte att följa upp.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS projektdel (
  id             INTEGER PRIMARY KEY,
  nyckel         TEXT NOT NULL UNIQUE,
  rubrik         TEXT NOT NULL,
  sammanfattning TEXT,                            -- en mening, den som syns i listan
  text           TEXT,                            -- vad delen gör
  varfor         TEXT,                            -- varför den finns
  film           TEXT,                            -- nyckel i filmkatalogen
  modul          TEXT,                            -- modulen den beskriver
  status         TEXT NOT NULL DEFAULT 'planerad', -- ide | planerad | byggs | provas | i_drift
  -- Datumen är förslag tills styrelsen beslutat. Därför `beslutad`: utan
  -- den läses en plan som ett löfte.
  planerad_start TEXT,
  planerad_klar  TEXT,
  provas_fran    TEXT,
  driftsatt      TEXT,
  beslutad       INTEGER NOT NULL DEFAULT 0,
  ordning        INTEGER NOT NULL DEFAULT 0,
  aktiv          INTEGER NOT NULL DEFAULT 1,
  uppdaterad     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_projektdel_ordning ON projektdel(ordning);

-- Projektets egna texter: syfte, bakgrund, avgränsning. En rad per stycke
-- så att de går att ändra var för sig medan arbetet pågår.
CREATE TABLE IF NOT EXISTS projekttext (
  nyckel     TEXT PRIMARY KEY,                    -- syfte | bakgrund | avgransning | ...
  rubrik     TEXT NOT NULL,
  text       TEXT NOT NULL,
  ordning    INTEGER NOT NULL DEFAULT 0,
  uppdaterad TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------------
-- Arbetsställen, påfyllningar och besiktningar
--
-- Modellen är hämtad från det klubben redan arbetar efter: allt hänger på
-- ett arbetsställe, och på ett objekt registreras händelser av några få
-- slag. Volontärerna känner igen den, och det är värt mer än en modell som
-- är snyggare på pappret.
-- ---------------------------------------------------------------------------

-- Lift & Pist, Fordon, Snöläggning. En gruppering ovanför områden och
-- utrustning – den som ska göra något väljer arbetsställe först.
CREATE TABLE IF NOT EXISTS arbetsstalle (
  id          INTEGER PRIMARY KEY,
  nyckel      TEXT NOT NULL UNIQUE,
  namn        TEXT NOT NULL,
  beskrivning TEXT,
  ikon        TEXT,                              -- lift | fordon | sno | ovrigt
  ordning     INTEGER NOT NULL DEFAULT 0,
  aktiv       INTEGER NOT NULL DEFAULT 1
);

-- Vad som hör till vilket arbetsställe. En maskin kan höra till flera –
-- pistmaskinen är både fordon och pist.
CREATE TABLE IF NOT EXISTS arbetsstalleobjekt (
  arbetsstalle_id INTEGER NOT NULL REFERENCES arbetsstalle(id) ON DELETE CASCADE,
  slag            TEXT NOT NULL,                 -- utrustning | omrade | snoplats
  objekt_id       INTEGER NOT NULL,
  PRIMARY KEY (arbetsstalle_id, slag, objekt_id)
);

-- Påfyllningar: diesel i pistmaskinen, olja i kompressorn.
--
-- Mätarställningen är med för att den är det enda som gör förbrukningen
-- beräkningsbar – liter i sig säger ingenting utan timmarna emellan. Den
-- uppdaterar också maskinens drifttimmar, som underhållsplanerna räknar på.
CREATE TABLE IF NOT EXISTS pafyllning (
  id             INTEGER PRIMARY KEY,
  utrustning_id  INTEGER NOT NULL REFERENCES utrustning(id) ON DELETE CASCADE,
  datum          TEXT NOT NULL DEFAULT (date('now')),
  slag           TEXT NOT NULL DEFAULT 'bransle', -- bransle | vatska
  vatsketyp      TEXT,                            -- diesel | hydraulolja | ...
  mangd          REAL NOT NULL,
  matenhet       TEXT NOT NULL DEFAULT 'liter',
  matarstallning REAL,                            -- drifttimmar vid påfyllning
  kostnad_ore    INTEGER,
  anteckning     TEXT,
  av_id          INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  av             TEXT,
  skapad         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pafyllning_utr ON pafyllning(utrustning_id, datum);

-- Besiktningar och certifikat: det som har ett giltighetsdatum och gör en
-- maskin olaglig att köra när det gått ut. Liftbesiktning, tryckkärl,
-- lyftanordningar.
CREATE TABLE IF NOT EXISTS besiktning (
  id            INTEGER PRIMARY KEY,
  utrustning_id INTEGER REFERENCES utrustning(id) ON DELETE CASCADE,
  arbetsstalle_id INTEGER REFERENCES arbetsstalle(id) ON DELETE SET NULL,
  slag          TEXT NOT NULL,                   -- besiktning | certifikat | tillstand
  namn          TEXT NOT NULL,
  utfard_av     TEXT,                            -- organet som utfört den
  utfardad      TEXT,
  giltig_till   TEXT,
  anmarkning    TEXT,
  dokument      TEXT,                            -- filnamn under data/dokument
  av_id         INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  skapad        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_besiktning_giltig ON besiktning(giltig_till);

-- Genvägar: namngivna länkar till det klubben använder vid sidan av
-- systemet – väderstationen på toppen, fläktarnas styrpanel, en
-- bemanningslista i ett kalkylblad.
--
-- De pekar oftast på något Backis också kan, och det är meningen: en
-- genväg som leder till en egen sida i Backis är en genväg som kan tas
-- bort den dagen alla vant sig. Tills dess ska den finnas kvar.
CREATE TABLE IF NOT EXISTS genvag (
  id       INTEGER PRIMARY KEY,
  namn     TEXT NOT NULL,
  url      TEXT NOT NULL,
  -- Pekar genvägen in i Backis självt skrivs den sidans stig här i
  -- stället, så att den öppnas utan att lämna appen.
  intern   INTEGER NOT NULL DEFAULT 0,
  beskrivning TEXT,
  ordning  INTEGER NOT NULL DEFAULT 0,
  aktiv    INTEGER NOT NULL DEFAULT 1,
  skapad   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Givare: kopplingen mellan en extern IoT-enhet och en punkt i backen.
--
-- Mätvärdena bor INTE här. De ligger kvar hos källan (feeder- och
-- vader-servern) och läses live med kort cache — en kopia i Backis
-- hade blivit en andra sanning som genast börjar glida ifrån den
-- första. Det som bor här är det källan inte kan veta: VAR givaren
-- står och om den får räknas som backens temperatur.
--
-- Rollen är avsiktligt restriktiv. `referens` visas men används
-- aldrig till snöläggningens klartecken; `backen` gör det. En nyss
-- upptäckt enhet får alltid `referens`, för annars hade givaren i
-- grisstallet 16 km bort kunnat bli backens gällande temperatur bara
-- genom att råka finnas i feeder. Den skillnaden är inte kosmetisk:
-- 2,3 °C fel i det kalla bandet avgör om vattnet ska öppnas eller inte.
CREATE TABLE IF NOT EXISTS givare (
  id          INTEGER PRIMARY KEY,
  kalla       TEXT NOT NULL,                      -- feeder | vader
  extern_id   TEXT NOT NULL,                      -- device_id hos källan
  namn        TEXT NOT NULL,
  roll        TEXT NOT NULL DEFAULT 'referens',   -- backen | referens
  -- Meter över havet. Höjden är det som gör flera givare värda mer än
  -- en: utan den går ingen gradient att räkna och inversionen syns inte.
  hojd        REAL,
  snoplats_id INTEGER REFERENCES snoplats(id) ON DELETE SET NULL,
  -- Manuell position för givare utan GNSS. Enhetens egen position
  -- vinner när den finns — den är mätt, den här är skriven.
  lat         REAL,
  lon         REAL,
  anteckning  TEXT,
  aktiv       INTEGER NOT NULL DEFAULT 1,
  skapad      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(kalla, extern_id)
);
CREATE INDEX IF NOT EXISTS idx_givare_roll ON givare(roll, aktiv);

-- ---------------------------------------------------------------------------
-- Jour
-- ---------------------------------------------------------------------------

-- Vem man ringer när något går sönder, och när.
--
-- Egen tabell och inte ett `pass`: bemanningspassen är positioner i backen
-- med kvoter och rättviseviktning, och de handlar om vem som *arbetar*.
-- Jouren handlar om vem som svarar i telefon, löper över dygn, och kan vara
-- någon som inte är medlem – liftleverantörens egen jour är inte en volontär.
--
-- Tiderna är lokal tid som text, "YYYY-MM-DD HH:MM". De jämförs som text,
-- och då kan ingen tidszonsmatematik flytta ett nattpass till fel dygn.
CREATE TABLE IF NOT EXISTS jourpass (
  id           INTEGER PRIMARY KEY,
  fran         TEXT NOT NULL,
  till         TEXT NOT NULL,
  medlem_id    INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  namn         TEXT,                              -- när jouren inte är en medlem
  telefon      TEXT,                              -- åsidosätter medlemmens nummer
  slag         TEXT NOT NULL DEFAULT 'ordinarie', -- ordinarie | reserv
  anteckning   TEXT,
  skapad       TEXT NOT NULL DEFAULT (datetime('now')),
  skapad_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_jourpass_tid ON jourpass(fran, till);

-- Skipass och liftkort.
--
-- Kortet är sakens identitet, inte personen. Ett skipass går från hand till
-- hand: det lånas ut, tappas bort, pantas in och säljs vidare inom familjen.
-- Därför bär `skipass` koden och `liftkort` giltigheten, och den som råkar
-- hålla i kortet är en uppgift om kortet och inte tvärtom.
--
-- `kod` är det som står tryckt på kortet, normaliserat till versaler utan
-- skiljetecken. Den är sanningen. `nfc_id` är kortets serienummer när
-- telefonen råkar kunna läsa det – ett vanligt Skidata- eller Axess-kort är
-- MIFARE Classic eller UHF, och inget av dem går att blippa med Web NFC.
-- Kameran och den tryckta koden fungerar alltid, NFC ibland, och därför får
-- NFC aldrig vara den enda vägen in.
CREATE TABLE IF NOT EXISTS skipass (
  id         INTEGER PRIMARY KEY,
  kod        TEXT NOT NULL UNIQUE,
  nfc_id     TEXT UNIQUE,
  innehavare TEXT,                            -- namn, när kortet inte hör till en medlem
  medlem_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  status     TEXT NOT NULL DEFAULT 'aktivt',  -- aktivt | sparrat | forlorat
  anteckning TEXT,
  skapad     TEXT NOT NULL DEFAULT (datetime('now')),
  av_id      INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_skipass_medlem ON skipass(medlem_id);

-- Ett liftkort ligger *på* ett skipass och är en giltighet, inte en
-- orderrad. Orderraden säger vad som såldes och hamnar i bokföringen;
-- liftkortet säger vad som gäller i backen. Att låta orderraden vara både
-- och hade gjort en rättelse i kassan till en ändring av vem som får åka.
--
-- Tiderna är lokal tid som text, "YYYY-MM-DD HH:MM", och jämförs som text.
CREATE TABLE IF NOT EXISTS liftkort (
  id          INTEGER PRIMARY KEY,
  skipass_id  INTEGER NOT NULL REFERENCES skipass(id) ON DELETE CASCADE,
  artikel_id  INTEGER REFERENCES artikel(id) ON DELETE SET NULL,
  namn        TEXT NOT NULL,
  slag        TEXT NOT NULL DEFAULT 'dag',      -- dag | period | sasong | klipp
  giltig_fran TEXT NOT NULL,
  giltig_till TEXT NOT NULL,
  klipp_kvar  INTEGER,                          -- bara klippkort
  status      TEXT NOT NULL DEFAULT 'giltigt',  -- giltigt | sparrat | aterkopt
  pris_ore    INTEGER NOT NULL DEFAULT 0,
  -- Såld i kassan, eller köpt av gästen själv i mobilen?
  --
  -- Swish-betalningen är SJÄLVRAPPORTERAD: kunden säger att hen swishat,
  -- och utan handelsavtal kan servern inte veta något annat. För en korv
  -- ser någon i luckan att pengarna kom. För ett liftkort i en obemannad
  -- lift ser ingen något alls.
  --
  -- Därför gäller ett gästköpt kort, men märkt. Kontrollanten ser det i
  -- svepet och kan be att få se kvittot. Att låta det se ut som ett betalt
  -- kort hade gjort kontrollen till teater; att neka det hade straffat de
  -- allra flesta som faktiskt betalat.
  betalning   TEXT NOT NULL DEFAULT 'bekraftad',  -- bekraftad | uppgiven
  order_id    INTEGER REFERENCES kundorder(id) ON DELETE SET NULL,
  anteckning  TEXT,
  skapad      TEXT NOT NULL DEFAULT (datetime('now')),
  av_id       INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_liftkort_pass ON liftkort(skipass_id, giltig_till);

-- Ett svep: kontrollrundan när backen körs utan spärrar. Någon går genom
-- liftkön med telefonen och alla blippar. Svepet finns som egen rad för att
-- en kontroll ska gå att läsa i efterhand – vem som gick, när, och vad som
-- kom fram – och inte bara som en hög lösa blippar.
CREATE TABLE IF NOT EXISTS svep (
  id       INTEGER PRIMARY KEY,
  datum    TEXT NOT NULL DEFAULT (date('now')),
  namn     TEXT,
  plats    TEXT,
  startat  TEXT NOT NULL DEFAULT (datetime('now')),
  avslutat TEXT,
  av_id    INTEGER REFERENCES medlem(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_svep_datum ON svep(datum);

-- Varje blipp, också de som inte gick igenom.
--
-- Särskilt de. En kontroll som bara sparar de godkända svarar inte på den
-- enda fråga den ställdes för: hur många åkte utan liftkort? Därför loggas
-- okända kort och saknade liftkort med, och `kod` står kvar i klartext även
-- när inget skipass hittades – annars går blippen inte att följa upp.
CREATE TABLE IF NOT EXISTS blipp (
  id          INTEGER PRIMARY KEY,
  svep_id     INTEGER REFERENCES svep(id) ON DELETE SET NULL,
  skipass_id  INTEGER REFERENCES skipass(id) ON DELETE SET NULL,
  liftkort_id INTEGER REFERENCES liftkort(id) ON DELETE SET NULL,
  kod         TEXT NOT NULL,
  resultat    TEXT NOT NULL,                  -- giltigt | utan_liftkort | sparrat | okant | utgangen
  metod       TEXT NOT NULL DEFAULT 'kod',    -- nfc | kamera | kod
  plats       TEXT,
  tid         TEXT NOT NULL DEFAULT (datetime('now')),
  av_id       INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  -- Blippar som gjordes utan täckning. `kalla` säger hur blippen kom in,
  -- `lokalt_resultat` vad telefonen sa i kön när det INTE är det servern
  -- säger nu. Båda sparas med flit: vände kontrollanten bort någon på ett
  -- rött besked, eller vinkade in någon på ett grönt, så är det vad som
  -- hände – även om kortet spärrades en timme senare. Ett svep som i
  -- efterhand skriver om vad kontrollanten såg är inget protokoll.
  kalla          TEXT NOT NULL DEFAULT 'direkt',  -- direkt | offline
  lokalt_resultat TEXT,
  -- Telefonens eget id för blippen, så att en omsändning inte blir en
  -- andra person i statistiken.
  -- Indexet på lokal_id skapas i migrera() och inte här. Schemat körs
  -- FÖRE kolumnmigreringarna, så ett index på en kolumn som tillkommit
  -- efteråt kraschar varje databas som fanns innan den.
  lokal_id       TEXT
);
CREATE INDEX IF NOT EXISTS idx_blipp_svep ON blipp(svep_id, tid);
CREATE INDEX IF NOT EXISTS idx_blipp_pass ON blipp(skipass_id, tid);
-- Klippet räknas per liftkort och dag, en gång per blipp.
CREATE INDEX IF NOT EXISTS idx_blipp_kort ON blipp(liftkort_id, tid);

-- ---------- Möten, dagordning, protokoll och beslut ----------
--
-- En styrelse möts åtta gånger om året. Varje gång: en kallelse, en
-- dagordning, ett protokoll, två justerare, och en rad beslut som ingen
-- följer upp förrän någon frågar efter dem i mars. Det var det enda
-- stället där föreningens mikroadministration inte hade något hem alls –
-- sekreterarens arbetsyta lovade "möten, kallelser" och ledde till
-- matrikeln.
--
-- Fyra tabeller, och gränsen mellan dem är avsiktlig:
--
--   mote          — tillfället. Vem som leder, vem som skriver, vem som
--                   justerar, och hur långt det har kommit.
--   motespunkt    — dagordningen. En rad per punkt, i ordning. Samma rad
--                   bär både vad som skulle tas upp och vad som sades, för
--                   det är så ett protokoll faktiskt skrivs: man fyller i
--                   dagordningen under mötets gång.
--   motesnarvaro  — röstlängden. Vem som var där. Heter inte `narvaro`,
--                   för den tabellen är träningens.
--   beslut        — det som ska hända sedan. Lever vidare efter mötet med
--                   en ansvarig och ett datum, och är det enda i
--                   protokollet som har ett liv utanför dokumentet.
--
-- Protokollet är alltså inte en fil som laddas upp. Det är tabellerna, och
-- filen faller ut ur dem. Ett uppladdat protokoll går inte att fråga
-- "vilka beslut är inte gjorda" – och det är den frågan som avgör om
-- styrelsearbetet fungerar.
CREATE TABLE IF NOT EXISTS mote (
  id             INTEGER PRIMARY KEY,
  slag           TEXT NOT NULL DEFAULT 'styrelse',  -- styrelse | arsmote | extra_arsmote | sektion | arbetsgrupp
  titel          TEXT,                              -- "Styrelsemöte 3/2027"; byggs om det saknas
  datum          TEXT NOT NULL,
  start          TEXT,                              -- HH:MM
  slut           TEXT,
  plats          TEXT,
  lank           TEXT,                              -- för mötet som hålls på distans
  -- planerat: datum satt, inget utskickat. kallat: kallelsen har gått ut.
  -- genomfort: mötet är hållet och protokollet skrivs. justerat: klart.
  -- installt: blev inget möte, men raden står kvar så att historiken stämmer.
  status         TEXT NOT NULL DEFAULT 'planerat',
  kallelse_tid   TEXT,                              -- när kallelsen gick ut
  ordforande_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  sekreterare_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  justerare_id   INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  justerare2_id  INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  -- Justeringen är det som gör protokollet giltigt. Tidpunkten och vem som
  -- tryckte sparas, för "är protokollet justerat" är en revisionsfråga.
  justerat_tid   TEXT,
  justerat_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  sammanfattning TEXT,                              -- ingressen i protokollet
  anteckning     TEXT,                              -- internt, följer inte med i protokollet
  skapad_av_id   INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  skapad         TEXT NOT NULL DEFAULT (datetime('now')),
  uppdaterad     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mote_datum ON mote(datum DESC);

CREATE TABLE IF NOT EXISTS motespunkt (
  id            INTEGER PRIMARY KEY,
  mote_id       INTEGER NOT NULL REFERENCES mote(id) ON DELETE CASCADE,
  ordning       INTEGER NOT NULL DEFAULT 0,
  rubrik        TEXT NOT NULL,
  -- beslutspunkt: ska mynna i ett beslut. Rapport och information gör det
  -- inte, och ska inte larma för att de saknar beslut.
  slag          TEXT NOT NULL DEFAULT 'punkt',      -- punkt | beslut | rapport | information
  underlag      TEXT,                               -- vad som skickades med kallelsen
  anteckning    TEXT,                               -- vad som sades; blir protokollets brödtext
  foredragande_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  -- Punkten kan komma ur ett ärende eller en idé. Då pekar den dit, och
  -- ärendet slipper tas upp två gånger för att ingen kom ihåg att det var
  -- uppe i november.
  arende_id     INTEGER REFERENCES arende(id) ON DELETE SET NULL,
  ide_id        INTEGER REFERENCES ide(id) ON DELETE SET NULL,
  skapad        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_motespunkt_mote ON motespunkt(mote_id, ordning);

CREATE TABLE IF NOT EXISTS motesnarvaro (
  id        INTEGER PRIMARY KEY,
  mote_id   INTEGER NOT NULL REFERENCES mote(id) ON DELETE CASCADE,
  medlem_id INTEGER NOT NULL REFERENCES medlem(id) ON DELETE CASCADE,
  -- anmalt_forhinder skiljs från franvarande med flit: den som hört av sig
  -- har gjort vad man ska, och en styrelse som läser "frånvarande" om den
  -- personen får fel bild av vem som sköter sitt uppdrag.
  lage      TEXT NOT NULL DEFAULT 'narvarande',  -- narvarande | anmalt_forhinder | franvarande
  -- Rösträtt finns för årsmötet: en adjungerad eller en suppleant som inte
  -- tjänstgör sitter med men röstar inte.
  rostratt  INTEGER NOT NULL DEFAULT 1,
  roll      TEXT,                                -- "adjungerad", "revisor", "gäst"
  UNIQUE(mote_id, medlem_id)
);
CREATE INDEX IF NOT EXISTS idx_motesnarvaro_mote ON motesnarvaro(mote_id);

CREATE TABLE IF NOT EXISTS beslut (
  id          INTEGER PRIMARY KEY,
  mote_id     INTEGER REFERENCES mote(id) ON DELETE SET NULL,
  punkt_id    INTEGER REFERENCES motespunkt(id) ON DELETE SET NULL,
  -- Paragrafen i protokollet. Text och inte tal: "§ 12 b" förekommer.
  paragraf    TEXT,
  rubrik      TEXT NOT NULL,
  text        TEXT,                               -- beslutets lydelse, ordagrant
  utfall      TEXT NOT NULL DEFAULT 'bifall',     -- bifall | avslag | bordlagt | aterremiss
  rostning    TEXT,                               -- "enhälligt", "5-2", "ordförandens utslagsröst"
  -- Det som skiljer ett beslut från en anteckning: någon ska göra något,
  -- och någon dag ska det vara gjort.
  ansvarig_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  deadline    TEXT,
  status      TEXT NOT NULL DEFAULT 'oppet',      -- oppet | pagar | klart | avskrivet
  klart_tid   TEXT,
  uppfoljning TEXT,                               -- vad som faktiskt gjordes
  -- Beslutet kan verkställas som ett ärende. Då syns det i backens lista
  -- och behöver inte bevakas två gånger.
  arende_id   INTEGER REFERENCES arende(id) ON DELETE SET NULL,
  belopp_ore  INTEGER,                            -- beslut som kostar pengar
  skapad      TEXT NOT NULL DEFAULT (datetime('now')),
  uppdaterad  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_beslut_mote ON beslut(mote_id);
CREATE INDEX IF NOT EXISTS idx_beslut_status ON beslut(status, deadline);

-- ---------- Budget och utfall ----------
--
-- Den fråga en kassör får på varje styrelsemöte, och som ingen kunde
-- svara på: ligger vi i fas? Bokföringen visste vad som hänt, men inte
-- vad som var tänkt. Utan det är "vi har 180 000 kr på kontot" en siffra
-- utan innebörd — den kan betyda att året går strålande eller att
-- liftbesiktningen inte är betald ännu.
--
-- Budgeten bär sin egen period och inte bara ett räkenskapsår. En
-- förening som lägger budget på verksamhetsår (maj–april) och bokför på
-- kalenderår ska inte behöva välja, och kopplingen till `rakenskapsar`
-- får vara frivillig.
--
-- `status` är samma uppdelning som protokollets: ett utkast är styrelsens
-- arbetsmaterial, en FASTSTÄLLD budget är årsmötets beslut och skrivs
-- inte om. Vill man ändra lägger man en reviderad budget — då syns båda,
-- och frågan "vad lovade vi medlemmarna i mars" går att svara på.
CREATE TABLE IF NOT EXISTS budget (
  id              INTEGER PRIMARY KEY,
  beteckning      TEXT NOT NULL,                  -- "2027" eller "2026/27"
  fran            TEXT NOT NULL,
  till            TEXT NOT NULL,
  rakenskapsar_id INTEGER REFERENCES rakenskapsar(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'utkast', -- utkast | faststalld | ersatt
  -- Vem som fastställde, och var. Beslutet pekar tillbaka till
  -- protokollet, så att "årsmötet fastställde budgeten" är en länk och
  -- inte en vana.
  faststalld_tid  TEXT,
  faststalld_av_id INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  beslut_id       INTEGER REFERENCES beslut(id) ON DELETE SET NULL,
  -- En reviderad budget pekar på den den ersätter.
  ersatter_id     INTEGER REFERENCES budget(id) ON DELETE SET NULL,
  anteckning      TEXT,
  skapad_av_id    INTEGER REFERENCES medlem(id) ON DELETE SET NULL,
  skapad          TEXT NOT NULL DEFAULT (datetime('now')),
  uppdaterad      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_budget_period ON budget(fran, till);

CREATE TABLE IF NOT EXISTS budgetpost (
  id         INTEGER PRIMARY KEY,
  budget_id  INTEGER NOT NULL REFERENCES budget(id) ON DELETE CASCADE,
  -- Posten hänger på ett BAS-konto. Det är vad som gör utfallet
  -- jämförbart utan att någon matchar texter för hand: samma konto i
  -- budgeten och i verifikationsraden, och differensen räknar sig själv.
  konto      TEXT NOT NULL REFERENCES konto(nummer) ON DELETE CASCADE,
  -- Egen rubrik när kontots namn inte säger nog: "Liftkort" är tydligare
  -- för en styrelse än "3001 Försäljning varor".
  benamning  TEXT,
  -- Alltid positivt. Om posten är en intäkt eller en kostnad avgörs av
  -- kontots slag, inte av tecknet — ett minustecken i en budget är den
  -- vanligaste orsaken till att summan inte stämmer med protokollet.
  belopp_ore INTEGER NOT NULL DEFAULT 0,
  anteckning TEXT,
  ordning    INTEGER NOT NULL DEFAULT 0,
  UNIQUE(budget_id, konto)
);
CREATE INDEX IF NOT EXISTS idx_budgetpost_budget ON budgetpost(budget_id, ordning);

-- ---------- Avgiftstaxa ----------
--
-- Vad en medlem ska betala, per säsong och kategori. Tabellen
-- `medlemsavgift` fanns sedan länge men fylldes aldrig: ingen visste vem
-- som inte hade betalat, och kassören satt med ett kalkylark och bockade
-- av femtionio namn mot kontoutdraget varje vinter.
--
-- Taxan är skild från avgiften med flit. Taxan är beslutet ("aktiv
-- medlem 400 kr"), avgiften är fordran på en bestämd person. Att räkna om
-- beloppet ur taxan varje gång hade betytt att en höjning i mars ändrade
-- vad någon redan betalat i januari.
CREATE TABLE IF NOT EXISTS avgiftstaxa (
  id          INTEGER PRIMARY KEY,
  sasong      TEXT NOT NULL,                     -- "2026/27"
  kategori    TEXT NOT NULL,                     -- aktiv | stod | familj | heders | ledare | provapa
  benamning   TEXT,
  belopp_ore  INTEGER NOT NULL DEFAULT 0,
  -- Ungdomsrabatten: taxan gäller bara den som är under åldern på
  -- säsongens första dag. Tom = gäller alla i kategorin.
  max_alder   INTEGER,
  forfallodag TEXT,                              -- när avgiften ska vara betald
  -- En fastställd taxa är årsmötets beslut, som budgeten. Pekar dit när
  -- beslutet finns.
  beslut_id   INTEGER REFERENCES beslut(id) ON DELETE SET NULL,
  skapad      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(sasong, kategori, max_alder)
);
CREATE INDEX IF NOT EXISTS idx_avgiftstaxa_sasong ON avgiftstaxa(sasong);

-- ---------- Årshjulet ----------
--
-- Föreningsåret är detsamma varje år, och ändå upptäcks hälften av det
-- för sent: kallelsen till årsmötet som skulle ut tre veckor i förväg,
-- liftbesiktningen före första driftdagen, avgiftsdebiteringen i
-- september. Det står i stadgarna och i huvudet på den som suttit längst,
-- och försvinner den dagen hen slutar.
--
-- Punkterna är mallen – vad som ska hända och när. Åtgärderna är ett
-- bestämt år: den här punkten, det här året, klar eller inte.
CREATE TABLE IF NOT EXISTS arshjulspunkt (
  id               INTEGER PRIMARY KEY,
  nyckel           TEXT NOT NULL UNIQUE,
  rubrik           TEXT NOT NULL,
  beskrivning      TEXT,
  -- Månaden punkten ska vara klar. Dag är valfri: "under mars" är ofta
  -- sannare än ett påhittat datum, och ett påhittat datum som passeras
  -- varje år lär folk att strunta i varningarna.
  manad            INTEGER NOT NULL,
  dag              INTEGER,
  -- Vem som äger den: ett uppdrag (ordforande, kassor …) eller en
  -- behörighet. Används för att visa punkten för rätt person.
  ansvar           TEXT,
  behorighet       TEXT,
  -- Vart man går för att faktiskt göra den. En påminnelse utan väg vidare
  -- är bara en anklagelse.
  sida             TEXT,
  forvarning_dagar INTEGER NOT NULL DEFAULT 30,
  -- Punkter klubben inte har (tävlingslicens, snökanoner) stängs av i
  -- stället för att tas bort, så att de går att slå på igen.
  aktiv            INTEGER NOT NULL DEFAULT 1,
  ordning          INTEGER NOT NULL DEFAULT 0,
  -- Egna punkter som klubben lagt till, till skillnad från mallen.
  egen             INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_arshjul_manad ON arshjulspunkt(manad, ordning);

CREATE TABLE IF NOT EXISTS arshjulsatgard (
  id          INTEGER PRIMARY KEY,
  punkt_id    INTEGER NOT NULL REFERENCES arshjulspunkt(id) ON DELETE CASCADE,
  ar          INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'vantar',   -- vantar | pagar | klar | hoppad
  klar_tid    TEXT,
  klar_av_id  INTEGER REFERENCES medlem(id),
  anteckning  TEXT,
  skapad      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(punkt_id, ar)
);
CREATE INDEX IF NOT EXISTS idx_arshjulsatgard_ar ON arshjulsatgard(ar, status);
