#!/usr/bin/env bash
# Spelar DAGENS dygn i den skarpa föreningen, ett dygn i taget.
#
#   sim/dagen.sh [datum]        # utan datum: i dag
#
# Tänkt att köras en gång per dygn medan klubben ännu inte använder Backis
# på riktigt. Den dagen den gör det ska det här skriptet stängas av – det
# står i sin systemd-enhet, och i docs/ARKITEKTUR.md.
#
# VARFÖR TJÄNSTEN STOPPAS. Simuleringen talar med en server den startar
# själv, och den servern måste äga databasfilen. Två servrar på samma
# SQLite-fil fungerar i WAL-läge men låser varandra i skrivögonblicket,
# och ett låst skrivfel mitt i ett dygn ger halva händelser. Tio sekunders
# avbrott i en förening som ännu inte används är billigare än det.
set -uo pipefail
cd "$(dirname "$0")/.."

DATUM="${1:-$(date +%F)}"
DB="${HAK_DB:-$PWD/data/hak.db}"
PORT="${HAK_SIMPORT:-8491}"
LOGG="${HAK_DAGSLOGG:-$PWD/data/sim-dagen.log}"

LOSEN=$(grep -h '^HAK_GRUNDLOSEN=' drift/hak.env 2>/dev/null | cut -d= -f2-)
[ -n "$LOSEN" ] || { echo "HAK_GRUNDLOSEN saknas i drift/hak.env" >&2; exit 2; }

# Dygnets nummer räknat från säsongens början. Rytmen i simuleringen –
# styrelsemöte var trettionde dag, budget dag fem – hänger på numret, och
# utan det blir varje dygn dag noll och föreningen gör samma sak jämt.
START="${HAK_SASONGSSTART:-2026-10-01}"
DAGNR=$(( ( $(date -d "$DATUM" +%s) - $(date -d "$START" +%s) ) / 86400 ))

say() { printf '%s  %s\n' "$(date +%F\ %T)" "$*" >> "$LOGG"; }
say "— $DATUM (dag $DAGNR i säsongen)"

systemctl is-active --quiet hak.service && VAR_IGANG=1 || VAR_IGANG=0
(( VAR_IGANG )) && { sudo systemctl stop hak.service; sleep 2; }

# Återställs alltid, också om något går fel under dygnet: ett konto som
# blir kvar olåst är ett lösenord någon annan satt som ingen längre tvingas
# byta.
LASTA=$(node -e '
const {DatabaseSync}=require("node:sqlite");
const d=new DatabaseSync(process.argv[1]);
const r=d.prepare("SELECT anvandarnamn FROM medlem WHERE byt_losen=1").all().map(x=>x.anvandarnamn);
d.prepare("UPDATE medlem SET byt_losen=0").run();
console.log(r.join(","));
' "$DB")
aterstall() {
  [ -n "$LASTA" ] && node -e '
const {DatabaseSync}=require("node:sqlite");
const d=new DatabaseSync(process.argv[1]);
for (const n of process.argv[2].split(",").filter(Boolean))
  d.prepare("UPDATE medlem SET byt_losen=1 WHERE anvandarnamn=?").run(n);
' "$DB" "$LASTA"
  (( VAR_IGANG )) && sudo systemctl start hak.service
}
trap aterstall EXIT

LIB=$(ls /usr/lib/*/faketime/libfaketime.so.1 2>/dev/null | head -1)
for rad in "morgon 06:30" "dag 10:30" "kvall 17:30"; do
  set -- $rad
  if [ -n "$LIB" ] && [ "$DATUM" != "$(date +%F)" ]; then
    FAKETIME="@$DATUM $2:00 x2400" FAKETIME_DONT_FAKE_MONOTONIC=1 LD_PRELOAD="$LIB" \
      node sim/kor.mjs 1 --db="$DB" --behall --fran="$DATUM" --skede="$1" --dagnr="$DAGNR" \
           --port="$PORT" --losen="$LOSEN" >>"$LOGG" 2>&1
  else
    node sim/kor.mjs 1 --db="$DB" --behall --skede="$1" --dagnr="$DAGNR" \
         --port="$PORT" --losen="$LOSEN" >>"$LOGG" 2>&1
  fi
  say "  $1: utgång $?"
done
say "klart"
