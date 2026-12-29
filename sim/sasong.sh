#!/usr/bin/env bash
# Spelar in en säsong som HAR hänt, i en förening som redan finns.
#
#   sim/sasong.sh <databas> <startdatum> <antal dygn> [port] [lösenord]
#
# VARFÖR ETT DYGN PER PROCESS. Backis tar sina tidsstämplar både ur
# JavaScript (`nu()`) och ur SQLite (`date('now')`, på hundratalet
# ställen). Backas bara den ena får halva säsongen dagens datum, och då är
# historiken värdelös. `faketime` backar båda – men bara om klockan sätts
# när processen startar: skriver den förvrängda processen om sin egen
# tidsstämpelfil låser sig libfaketime vid nästa klockslag, mitt i ett
# godtyckligt anrop. Det kostade en förmiddags felsökning. Alltså en
# process per dygn, med klockan i miljön.
#
# Den monotona klockan lämnas i fred, annars slutar timers fungera och
# servern startar aldrig.
set -uo pipefail

DB="${1:?databas}"; FRAN="${2:?startdatum (ÅÅÅÅ-MM-DD)}"; DAGAR="${3:?antal dygn}"
PORT="${4:-8482}"; LOSEN="${5:-hak2027}"

LIB=$(ls /usr/lib/*/faketime/libfaketime.so.1 2>/dev/null | head -1)
[ -n "$LIB" ] || { echo "faketime saknas: sudo apt-get install -y faketime" >&2; exit 2; }
[ -f "$DB" ] || { echo "databasen finns inte: $DB" >&2; exit 2; }

cd "$(dirname "$0")/.."
LOGG="${HAK_SASONGSLOGG:-$(mktemp -t hak-sasong-XXXX.log)}"
echo "Säsong: $DAGAR dygn från $FRAN i $(basename "$DB"). Logg: $LOGG"

trubbel=0
# Dygnets tre skeden och klockslaget de börjar på. x2400 – fyrtio simulerade
# minuter per verklig sekund – breder ut varje skede över ett par timmar
# utan att något riskerar att rinna över i nästa.
SKEDEN=("morgon 06:30" "dag 10:30" "kvall 17:30")

for ((i = 0; i < DAGAR; i++)); do
  DATUM=$(date -d "$FRAN +$i day" +%F)
  fel=0
  for rad in "${SKEDEN[@]}"; do
    set -- $rad
    if ! FAKETIME="@$DATUM $2:00 x2400" \
       FAKETIME_DONT_FAKE_MONOTONIC=1 \
       LD_PRELOAD="$LIB" \
       node sim/kor.mjs 1 --db="$DB" --behall --fran="$DATUM" --skede="$1" --dagnr="$i" \
            --port="$PORT" --losen="$LOSEN" >>"$LOGG" 2>&1
    then fel=1; fi
  done
  if (( fel )); then status="!"; trubbel=$((trubbel + 1)); else status="·"; fi
  printf '%s' "$status"
  if (( (i + 1) % 7 == 0 )); then printf ' %s\n' "$DATUM"; fi
done
printf '\n'
echo "Klart. $DAGAR dygn, $trubbel med anmärkning. Hela loggen: $LOGG"
