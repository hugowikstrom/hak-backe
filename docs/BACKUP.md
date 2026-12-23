# Säkerhetskopiering

Föreningens data är medlemsregister, bokföring, ärenden, ronder och fyra
gigabyte dokument och bilder. Det mesta går inte att skriva om: en bokförd
verifikation som försvinner är borta, och en bild från en rond är ett
ögonblick ingen kan ta om.

Rutinen består av två lager, och de skyddar mot olika saker.

| Lager | Vad | När | Skyddar mot |
|---|---|---|---|
| **Lokal ögonblicksbild** | `backis-backup.service` → `~/backup/backis` | 02:30 varje natt | fel `UPDATE`, raderad fil, "det fungerade i tisdags" |
| **Krypterad kopia utanför huset** | `restic-backup.service` (`--user`) → gdrive | 03:21 varje natt | att maskinen dör, brand, stöld |

Det lokala lagret körs först med flit. Restic tar hela `/home/hugo`, och
därmed också `~/backup/backis`, så nattens ögonblicksbild följer med ut
samma natt.

## Varför en filkopia av databasen inte duger

Backis kör SQLite i **WAL-läge**. Allt sedan förra checkpointen ligger i
`data/hak.db-wal`, inte i `data/hak.db`. En `cp data/hak.db` ger därför en
fil som ser fullständig ut och saknar veckor av arbete — den öppnas utan
fel, den har alla tabeller, och den har inte dina data.

Det här är ingen teori. Den 23 december 2026 togs en kopia med `cp` före en
omstart. `data/hak.db` var från 5 december, `-wal` från samma dag: kopian
hade saknat arton dagar. Felet märks inte förrän någon behöver den.

`scripts/backup.mjs` använder i stället `VACUUM INTO` från en
**läskoppling**:

- Läsningen sker i en transaktion, så resultatet är konsekvent vid en
  tidpunkt — inte tre filer lästa vid tre tillfällen.
- Resultatet är **en** fil utan `-wal`-beroende.
- Läskopplingen gör att backupen aldrig kan skriva i driftdatabasen.
  `ProtectHome=read-only` i enheten spärrar samma sak en gång till.

Servern behöver inte stoppas.

## Vad som kommer med

```
~/backup/backis/
  kopior/2026-12-23_0230/
    hak.db              ögonblicksbild, en fil
    foreningar-*.db      en per extra förening, om registret finns
    drift-hak.env       hemligheterna (0600) – utan dem startar inte en återläsning
    hak.service         enheten som gällde när kopian togs
    manifest.json       tid, commit, radantal per tabell, kontrollsummor
    filer/bilder/ dokument/ film/ ljud/ kartbrickor/
  senaste -> kopior/2026-12-23_0230
  logg.tsv
```

Filerna **hårdlänkas** från föregående kopia och synkas sedan med rsync.
Varje kopia ser komplett ut men kostar bara dagens tillägg: fjorton dygn av
4,4 GB tar 4,4 GB, inte 62 GB. rsync ersätter ändrade filer i stället för
att skriva i dem, så hårdlänken bryts och gårdagens kopia behåller sitt
innehåll.

**Gallringen** behåller 14 dygn bakåt plus första kopian varje månad i ett
år. Det senare är det som räddar en skada som upptäcks först efter en
säsong — en felaktig artikelprislista i november hittas i mars.

## Provläsningen

Varje körning läser tillbaka kopian den just tagit. Faller kontrollen
avslutas skriptet med fel, enheten blir `failed`, och
`aiserver-backup-larm.service` mejlar och aviserar på skärmen. **En backup
som tystnar är värre än ingen backup.**

Kontrollerna:

- `PRAGMA integrity_check` och `foreign_key_check` på varje databasfil.
- Kontrollsumman i manifestet mot filen på disk.
- Att kopian innehåller minst en medlem. En hel och tom databas är hel.
- Att `verifikation`, `kundorder`, `blipp` och de andra tabeller som bara
  växer inte har färre rader än i går. Bokföring rättas med en motpost,
  aldrig genom att en rad stryks — krymper den tabellen är något fel.
- Att `medlem`, `artikel`, `position` och `checklista` inte tappat mer än
  en tiondel sedan i går.
- Tre filer per katalog jämförs byte för byte mot originalet.

Det sista är ett stickprov: det fångar det systematiska, en disk på väg
bort eller en rsync som ljuger, men inte en enskild fil som ruttnat. Kör

```bash
npm run backup:prova -- --allt
```

någon gång per säsong — då läses varje fil.

## Kommandon

```bash
npm run backup              # ta en kopia nu
npm run backup:lista        # vilka kopior finns, hur stora, vilken commit
npm run backup:prova        # provläs senaste kopian igen
npm run backup:prova -- --allt            # läs varje fil, inte stickprov
npm run backup:prova -- 2026-12-01_0230   # provläs en bestämd kopia
```

Inställningar via miljön (enheten sätter dem):
`HAK_BACKUP` (målkatalog), `HAK_BACKUP_BEHALL_DYGN`,
`HAK_BACKUP_BEHALL_MANADER`, `HAK_BACKUP_FILER` (vilka kataloger under
`data/`), `HAK_BACKUP_EXTRA` (extern disk att spegla till; hoppas över utan
att larma om den inte är monterad).

## Läsa tillbaka

Återläsningen är provad, inte påhittad — den här ordningen kördes mot
kopian från 23 december och gav en fungerande förening med inloggning,
jourschema och medlemsregister.

**Pröva alltid först i en provserver.** Driftdatabasen skrivs aldrig över
förrän du sett kopian fungera.

```bash
# 1. Vilken kopia?
npm run backup:lista

# 2. Starta en provserver på kopian, utan att röra driften
mkdir -p /tmp/aterlas && cp ~/backup/backis/senaste/hak.db /tmp/aterlas/
HAK_DB=/tmp/aterlas/hak.db HAK_PORT=8478 HAK_PROVINLOGG=1 node server/index.mjs

# 3. Titta efter: http://127.0.0.1:8478 — rätt medlemmar, rätt bokföring,
#    rätt datum på det sista som hände?
```

Stämmer det, byt driftdatabasen:

```bash
sudo systemctl stop hak.service
cd /home/hugo/hak/backe
mv data/hak.db data/hak.db.fore-aterlasning-$(date +%Y%m%d-%H%M%S)
rm -f data/hak.db-wal data/hak.db-shm     # hör till den gamla filen
cp ~/backup/backis/senaste/hak.db data/hak.db
rsync -a ~/backup/backis/senaste/filer/bilder/ data/bilder/      # vid behov
cp ~/backup/backis/senaste/drift-hak.env drift/hak.env           # vid behov
sudo systemctl start hak.service
journalctl -u hak.service -n 20 --no-pager
```

`-wal` och `-shm` **måste** bort: de hör till den gamla databasfilen, och
blir de kvar bredvid en återläst fil tolkar SQLite dem som om de hörde dit.

Behöver bara en enstaka fil tillbaka — ett dokument någon råkat ta bort —
leta i kopiorna direkt, ingen omstart behövs:

```bash
ls ~/backup/backis/kopior/*/filer/dokument/ | grep 15f45c2f
cp ~/backup/backis/kopior/2026-12-01_0230/filer/dokument/15f45c2f*.pdf data/dokument/
```

## Vad rutinen inte skyddar mot

- **Samma disk.** `~/backup/backis` ligger på samma NVMe som driften. Dör
  den är det restic-kopian i gdrive som gäller, inte den här. Sätt
  `HAK_BACKUP_EXTRA` till en monterad extern disk om ett mellanlager
  behövs.
- **Hemligheterna.** `drift-hak.env` ligger i klartext i kopian, med 0600
  och på samma maskin. Restic krypterar sin kopia; den lokala gör det inte.
- **Sessionstabellen.** Den backas med, men en omstart tömmer den ändå –
  alla loggas ut vid en återläsning. Det är förväntat.
