# HAK Liftkontroll — Android

Kontrollantens NFC-läsare. Bygg med `./bygg.sh`, installera med
`adb install -r bygge/liftkontroll.apk`.

## Varför en native app alls

Det finns redan en NFC-läsning i webbappen (`/mobil/`, vyn Svep). Den
använder Web NFC, och Web NFC läser **bara NFC Forum-taggar** (Type 1–5).

**Klubbens kort är ISO 15693 (`android.nfc.tech.NfcV`).** Uppmätt
23 december 2026 med ett riktigt kort mot en riktig telefon (OnePlus
DN2103, Android 13): tekniklistan är `[android.nfc.tech.NfcV]` och
ingenting annat. Ett sådant kort bär ingen NDEF-post, och då får
webbläsaren aldrig ens en händelse — kortet syns inte alls i `/mobil/`.

Android ger däremot UID:t på vilken 13,56 MHz-tagg som helst genom
*reader mode*, utan nycklar och utan att röra kortets innehåll.

Det är hela skälet, och det är nu avgjort: **appen är enda vägen** för
klubbens kort. Web NFC i mobilwebben är en bonus för en annan förening
med andra kort, aldrig planen här.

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

## Fota numret

UHF-kort kan ingen telefon läsa, och ett Skidata-kort utan streckkod har
bara det tryckta numret. Sexton tecken avskrivna med vantar i motljus är
ett felskrivningstillfälle per kund.

Knappen **Fota numret** tar en bild, krymper den till 1600 punkter i
telefonen och skickar den till `POST /api/kortfoto`. Servern läser
streckkoden med `zbarimg` och de tryckta siffrorna med `tesseract`, och
svarar med **förslag**:

| säkerhet | betyder |
|---|---|
| `last` | läst ur en streckkod. Exakt. |
| `kand` | avläsningen pekar ut precis ett kort klubben känner. |
| `gissad` | OCR och inget mer. |

Ingenting blippas automatiskt, inte ens när bara ett förslag kommer
tillbaka. En avläsning som gissar fel och släpper förbi är värre än ett
textfält.

Bilden sparas aldrig – varken i telefonens galleri (den går via appens
egen `Bildlada`, inte via MediaStore) eller på servern.

## Sälja i kön

Är inloggningen betrodd med behörigheten `kassa` visas **Sälj liftkort**
när beskedet var "utan kort", "utgånget" eller ett okänt nummer som
skrivits eller fotats. Kortet registreras om det är nytt, liftkortet
säljs som en vanlig order, och ordern bokförs precis som kassans egen.
Ingen genväg förbi böckerna.

Knappen syns inte efter ett **okänt NFC-chip**: där är rätt handling att
koppla chippet till kortet, inte att sälja på ett UID som kanske redan
har ett kort.

## Vad som är provat, och vad som inte är det

Provat 23 december 2026 mot en körande server, på en OnePlus DN2103
(Android 13):

- NFC mot ett **fysiskt kort**: UID `0DD1CD21080104E0` vändes till
  `E004010821CDD10D`, blippet blev grönt.
- Inloggning, utloggning och serverbyte.
- Svep startat och avslutat ur menyn.
- Blipp för hand, och försäljning av ett dagkort på ett okänt kort hela
  vägen till en bokförd verifikation.
- Fotoläsningen hela vägen: kamera → `Bildlada` → nedskalning →
  `/api/kortfoto` → förslagslistan.

Inte provat: ett kort med streckkod mot kameran, och ett UHF-kort.

## Signeringen

`bygg.sh` skapar en **felsökningsnyckel** om ingen finns. Den duger för
klubbens egna telefoner. Ska appen någon gång läggas i Play Console behövs
en riktig utgivningsnyckel, och den hör inte hemma i repot.
