# HAK Liftkontroll — Android

Kontrollantens NFC-läsare. Bygg med `./bygg.sh`, installera med
`adb install -r bygge/liftkontroll.apk`.

## Varför en native app alls

Det finns redan en NFC-läsning i webbappen (`/mobil/`, vyn Svep). Den
använder Web NFC, och Web NFC läser **bara NFC Forum-taggar** (Type 1–5).

Ett Skidata-kort är i regel **MIFARE Classic**, som inte är NFC
Forum-kompatibelt. Webbläsaren får aldrig ens en händelse — kortet syns
inte alls. Android ger däremot UID:t på vilken 13,56 MHz-tagg som helst
genom *reader mode*, utan nycklar och utan att röra kortets innehåll.

Det är hela skälet. Är klubbens kort DESFire eller Ultralight räcker
webbappen; är de MIFARE Classic är appen enda vägen.

## Vad appen läser, och inte

Appen läser **bara UID** — chippets serienummer. Skidatas egna sektorer är
krypterade med nycklar vi varken har eller ska ha, och behövs inte: kortet
är en identitet, och giltigheten bor i Backis.

**UHF-kort (868 MHz, vanligt hos Axess) kan ingen telefon läsa.** Där
gäller kortnumret för hand, och fältet nedtill i appen finns för just det.

## Kopplingen

Ett chips UID har inget samband med det tryckta kortnumret. Första gången
ett okänt chip blippas erbjuder appen att koppla det till ett kort — med
kortet i handen, den enda plats där båda numren finns samtidigt. Därefter
räcker chippet.

Kopplingen kräver behörigheten `liftkort`, och ett UID kan bara höra till
ett kort: två kort på samma chip gör varje blippning tvetydig.

## Vad som inte är provat

NFC-läsningen är **inte** provad mot en fysisk tagg — det fanns ingen
telefon ansluten när appen byggdes. Det som är provat är parsarna mot
serverns riktiga svar, och hela protokollet appen talar (inloggning,
svep, blipp, koppling) mot en körande server.

Första installationen bör alltså göras med ett kort i handen och en
kontroll av att UID:t dyker upp.

## Signeringen

`bygg.sh` skapar en **felsökningsnyckel** om ingen finns. Den duger för
klubbens egna telefoner. Ska appen någon gång läggas i Play Console behövs
en riktig utgivningsnyckel, och den hör inte hemma i repot.
