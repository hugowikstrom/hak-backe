#!/usr/bin/env bash
# Bygger HAK Liftkontroll till en installerbar APK.
#
# Utan Gradle, med flit: appen är tre filer, och en Gradle-installation med
# sina nedladdningar hade varit större än det den bygger. aapt2, d8 och
# apksigner finns redan i SDK:n.
set -euo pipefail

SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
API="${API:-35}"
BT="$(ls -1 "$SDK/build-tools" | sort -V | tail -1)"
VERKTYG="$SDK/build-tools/$BT"
PLATTFORM="$SDK/platforms/android-$API/android.jar"
HAR="$(cd "$(dirname "$0")" && pwd)"
UT="${UT:-$HAR/bygge}"

[ -f "$PLATTFORM" ] || { echo "Saknar $PLATTFORM. Sätt API=<version>."; exit 1; }
echo "build-tools $BT, android-$API"

rm -rf "$UT"; mkdir -p "$UT/res" "$UT/klasser" "$UT/gen"

# 1. Resurserna kompileras och länkas. Länkningen genererar R.java.
"$VERKTYG/aapt2" compile --dir "$HAR/res" -o "$UT/res.zip"
"$VERKTYG/aapt2" link -o "$UT/bas.apk" -I "$PLATTFORM" \
  --manifest "$HAR/AndroidManifest.xml" --java "$UT/gen" \
  --min-sdk-version 26 --target-sdk-version "$API" "$UT/res.zip"

# 2. Java kompileras mot plattformen.
javac --release 17 -nowarn -encoding UTF-8 \
  -classpath "$PLATTFORM" \
  -d "$UT/klasser" $(find "$HAR/src" "$UT/gen" -name '*.java')

# 3. Klasserna blir dex.
"$VERKTYG/d8" --release --lib "$PLATTFORM" --min-api 26 \
  --output "$UT" $(find "$UT/klasser" -name '*.class')

# 4. Dexen läggs i apken, som riktas in och signeras.
(cd "$UT" && zip -q "$UT/bas.apk" classes.dex)
"$VERKTYG/zipalign" -f 4 "$UT/bas.apk" "$UT/riktad.apk"

NYCKEL="$HAR/felsok.keystore"
if [ ! -f "$NYCKEL" ]; then
  # En felsökningsnyckel, inte en utgivningsnyckel. Den duger för att
  # installera på klubbens egna telefoner och inget annat.
  keytool -genkeypair -keystore "$NYCKEL" -storepass hakhak -keypass hakhak \
    -alias hak -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=HAK Liftkontroll, O=Harnosands Alpina Klubb, C=SE" 2>/dev/null
fi
"$VERKTYG/apksigner" sign --ks "$NYCKEL" --ks-pass pass:hakhak --key-pass pass:hakhak \
  --out "$UT/liftkontroll.apk" "$UT/riktad.apk"
"$VERKTYG/apksigner" verify "$UT/liftkontroll.apk"

echo
echo "Klar: $UT/liftkontroll.apk ($(du -h "$UT/liftkontroll.apk" | cut -f1))"
echo "Installera med: adb install -r $UT/liftkontroll.apk"
