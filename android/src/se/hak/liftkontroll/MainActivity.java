package se.hak.liftkontroll;

// HAK Liftkontroll — kontrollantens NFC-läsare, och kassan som går dit kön är.
//
// Varför en native app alls, när det redan finns en PWA:
//
//   Web NFC (NDEFReader) läser bara NFC Forum-taggar. Ett Skidata-kort är
//   i regel MIFARE Classic, som inte är NFC Forum-kompatibelt – webbläsaren
//   får aldrig ens en händelse. Android ger däremot UID:t på vilken
//   13,56 MHz-tagg som helst via reader mode, utan nycklar och utan att
//   röra kortets innehåll.
//
//   Vi läser bara UID. Skidatas egna sektorer är krypterade med nycklar vi
//   varken har eller ska ha. UID räcker: kortet är en identitet, och
//   giltigheten bor i Backis.
//
// Fyra vägar in för samma kortnummer, för ingen av dem fungerar överallt:
//
//   NFC    – chippet. Snabbast, och den enda som fungerar med vantar.
//   Fotot  – numret tryckt på kortet, läst av servern. UHF-kort (868 MHz,
//            vanligt hos Axess) kan ingen telefon läsa med NFC, och då är
//            det här vägen. Servern lämnar FÖRSLAG; ingenting blippas av
//            sig själv.
//   Handen – textfältet. Fungerar alltid, också utan server att fråga.
//   Kassan – ett kort utan liftkort behöver inte skickas någonstans.
//            Säljs det på plats slutar kön vara en vändpunkt.

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.SSLException;

public class MainActivity extends Activity implements NfcAdapter.ReaderCallback {

  private static final String PREF = "hak";
  private static final int FOTO = 11;
  private final ExecutorService jobb = Executors.newSingleThreadExecutor();
  private final Handler ui = new Handler(Looper.getMainLooper());

  private NfcAdapter nfc;
  private SharedPreferences prefs;
  private String kaka;          // sessionskakan
  private String bas;           // serverns adress
  private Integer svepId;       // det pågående svepet, om något
  private String sisteUid;      // senaste okopplade chippet
  private String sistKod;      // kortet som senast gick fram
  private long sistBlipp;       // och när

  /** Kortet beskedet gällde, och om det saknade liftkort. Styr säljknappen. */
  private String kortetIHanden;
  private boolean farSalja;     // har inloggningen behörigheten `kassa`?
  private String sistaTeknik;   // vilken sorts tagg som senast lästes
  private JSONArray sortiment;  // liftkortsartiklarna, hämtade en gång

  private TextView rubrik, text, kodvy, lagevy;
  private LinearLayout inlogg, kopplarad;
  private Button saljknapp, fotoknapp;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    setContentView(R.layout.main);
    prefs = getSharedPreferences(PREF, Context.MODE_PRIVATE);

    rubrik = findViewById(R.id.rubrik);
    text = findViewById(R.id.text);
    kodvy = findViewById(R.id.kod);
    lagevy = findViewById(R.id.lage);
    inlogg = findViewById(R.id.inlogg);
    kopplarad = findViewById(R.id.kopplarad);
    saljknapp = findViewById(R.id.salj);
    fotoknapp = findViewById(R.id.fota);

    EditText url = findViewById(R.id.url);
    EditText anvandare = findViewById(R.id.anvandare);
    EditText losen = findViewById(R.id.losen);
    url.setText(prefs.getString("bas", "https://hak.nattviken.com"));
    anvandare.setText(prefs.getString("anvandare", ""));

    findViewById(R.id.loggain).setOnClickListener(v ->
        loggaIn(url.getText().toString().trim(),
                anvandare.getText().toString().trim(),
                losen.getText().toString()));

    EditText handkod = findViewById(R.id.handkod);
    findViewById(R.id.blippa).setOnClickListener(v -> {
      String k = handkod.getText().toString().trim();
      if (!k.isEmpty()) { handkod.setText(""); blippa(k, "kod"); }
    });

    EditText kopplakod = findViewById(R.id.kopplakod);
    findViewById(R.id.koppla).setOnClickListener(v -> {
      String k = kopplakod.getText().toString().trim();
      if (!k.isEmpty() && sisteUid != null) { kopplakod.setText(""); koppla(k, sisteUid); }
    });

    fotoknapp.setOnClickListener(v -> fotaNumret());
    saljknapp.setOnClickListener(v -> valjVara());

    nfc = NfcAdapter.getDefaultAdapter(this);
    // Lösenordet sparas aldrig. Sessionskakan räcker, och en telefon som
    // tappas i en lift ska inte bära kontrollantens lösenord.
    kaka = prefs.getString("kaka", null);
    bas = prefs.getString("bas", null);
    if (kaka != null && bas != null) { inloggad(); hamtaSvep(); hamtaJag(); }
  }

  // --- Menyn ---------------------------------------------------------------
  //
  // Den här menyn finns för att appen förut var en återvändsgränd. Var den
  // sparade adressen fel – en provserver som inte längre lyssnade, en
  // felstavad domän – göms inloggningsrutan ändå för alltid, och det enda
  // som stod på skärmen var ett Java-undantag. Enda vägen ut var att rensa
  // appens data, och det går inte ens på alla telefoner.

  @Override public boolean onCreateOptionsMenu(Menu m) {
    m.add(0, 1, 0, "Svep");
    m.add(0, 2, 0, "Logga ut / byt server");
    return true;
  }

  @Override public boolean onPrepareOptionsMenu(Menu m) {
    m.findItem(1).setTitle(svepId == null ? "Starta svep" : "Avsluta svepet");
    m.findItem(1).setVisible(kaka != null);
    return true;
  }

  @Override public boolean onOptionsItemSelected(MenuItem i) {
    if (i.getItemId() == 1) { vandSvep(); return true; }
    if (i.getItemId() == 2) { loggaUt(); return true; }
    return super.onOptionsItemSelected(i);
  }

  private void loggaUt() {
    new AlertDialog.Builder(this)
        .setTitle("Logga ut?")
        .setMessage("Sessionen glöms och inloggningen kommer tillbaka. "
            + "Blippar som redan gått fram står kvar i Backis.")
        .setPositiveButton("Logga ut", (d, v) -> {
          kaka = null;
          svepId = null;
          farSalja = false;
          sortiment = null;
          prefs.edit().remove("kaka").apply();
          inlogg.setVisibility(View.VISIBLE);
          saljknapp.setVisibility(View.GONE);
          kopplarad.setVisibility(View.GONE);
          rubrik.setTextColor(0xFF111111);
          rubrik.setText("Redo");
          text.setText("Logga in för att blippa.");
          kodvy.setText("");
          lagevy.setText("");
          getWindow().getDecorView().setBackgroundColor(Color.WHITE);
          invalidateOptionsMenu();
        })
        .setNegativeButton("Avbryt", null)
        .show();
  }

  @Override protected void onResume() {
    super.onResume();
    if (nfc == null) {
      lagevy.setText("Telefonen har ingen NFC-läsare. Fota numret eller skriv det för hand.");
      return;
    }
    // Reader mode med NDEF-kontrollen avstängd. Det är det som gör att ett
    // MIFARE Classic-kort syns alls – och att Android inte spelar sitt eget
    // ljud och öppnar en annan app när kortet dyker upp.
    int flaggor = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
        | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V
        | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;
    nfc.enableReaderMode(this, this, flaggor, null);
    // NFC kan stängas av i telefonens inställningar utan att appen vet det.
    // Då händer ingenting när kortet hålls fram, och kontrollanten tror att
    // appen är trasig.
    if (!nfc.isEnabled() && kaka != null)
      lagevy.setText("NFC är AVSTÄNGT i telefonen. Slå på det, eller fota numret.");
  }

  @Override protected void onPause() {
    super.onPause();
    if (nfc != null) nfc.disableReaderMode(this);
  }

  /** Taggen mot telefonen. Vi tar UID och rör ingenting annat. */
  @Override public void onTagDiscovered(Tag tag) {
    String uid = uidFor(tag);
    sistaTeknik = teknikFor(tag);
    if (uid.isEmpty()) return;
    long nu = System.currentTimeMillis();
    // Ett kort som ligger kvar mot telefonen läses om och om: sjutton
    // blippar i minuten, uppmätt med ett kort liggande på luren. Men
    // spärren gäller KORTET och inte läsaren. Gällde den läsaren skulle
    // nästa person i kön tyst ignoreras för att telefonen nyss läst någon
    // annans kort – ingen vibration, ingen färg, inget svar alls. Då tror
    // kontrollanten att telefonen inte läste, och det är värre än ett rött
    // besked.
    if (uid.equals(sistKod) && nu - sistBlipp < SAMMA_KORT_PAUS) return;
    sistKod = uid;
    sistBlipp = nu;
    ui.post(() -> blippa(uid, "nfc"));
  }

  /**
   * UID:t åt det håll resten av världen skriver det.
   *
   * ISO 15693-kort (NfcV) — Skidatas, Axess och de flesta hotell- och
   * passerkort — har ett åtta byte långt UID som alltid börjar på E0.
   * Android lämnar det bakvänt, lägsta byten först. Samma kort som en
   * liftlucka kallar E004010821CDD10D blir alltså 0DD1CD21080104E0 här.
   *
   * Lagras telefonens ordning fungerar allt så länge telefonen är enda
   * läsaren. Den dagen kassan får en USB-läsare, eller någon söker på
   * numret ur en Skidata-export, hittas kortet inte — och kopplas en gång
   * till. Då bär ett fysiskt kort två skipass. Servern vänder likadant,
   * men appen gör det också, för numret kontrollanten läser högt i luren
   * måste vara numret som står i Backis.
   */
  /** Hur länge samma kort är tyst efter ett besked. */
  private static final long SAMMA_KORT_PAUS = 10_000;

  private static String uidFor(Tag tag) {
    byte[] id = tag.getId();
    if (id == null || id.length == 0) return "";
    boolean iso15693 = false;
    String[] tekniker = tag.getTechList();
    if (tekniker != null)
      for (String t : tekniker) if ("android.nfc.tech.NfcV".equals(t)) iso15693 = true;
    // Till supportsamtalen: vilket sorts kort klubben faktiskt har.
    Log.i("liftkontroll", "Tagg " + hex(id) + " tekniker=" + java.util.Arrays.toString(tekniker));
    if (!iso15693) return hex(id);
    byte[] vand = new byte[id.length];
    for (int i = 0; i < id.length; i++) vand[i] = id[id.length - 1 - i];
    return hex(vand);
  }

  /**
   * Vilken sorts tagg det var, med ord.
   *
   * Stod förut bara i logcat, och logcat finns inte i en liftkö. Frågan
   * "vad har klubben för kort egentligen" avgör om Web NFC i mobilwebben
   * duger eller om den här appen måste installeras på varje telefon, och
   * den besvaras på en sekund av den som håller ett kort mot luren – om
   * svaret syns på skärmen.
   */
  private static String teknikFor(Tag tag) {
    String[] t = tag.getTechList();
    if (t == null) return null;
    StringBuilder s = new StringBuilder();
    for (String x : t) {
      String kort = x.substring(x.lastIndexOf('.') + 1);
      if (kort.equals("Ndef") || kort.equals("NdefFormatable")) continue;
      if (s.length() > 0) s.append(", ");
      s.append(kort);
    }
    return s.length() == 0 ? null : s.toString();
  }

  private static String hex(byte[] b) {
    StringBuilder s = new StringBuilder();
    for (byte x : b) s.append(String.format("%02X", x));
    return s.toString();
  }

  // --- Servern -------------------------------------------------------------

  private void loggaIn(String url, String anvandare, String losenord) {
    if (url.isEmpty() || anvandare.isEmpty()) { Toast.makeText(this, "Fyll i adress och användarnamn", Toast.LENGTH_SHORT).show(); return; }
    final String adress = url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    jobb.execute(() -> {
      try {
        Svar s = anrop(adress, "POST", "/api/logga-in", json(
            "anvandarnamn", anvandare, "losenord", losenord), null);
        if (s.status >= 400) { visaFel("Inloggningen nekades (" + s.status + ")"); return; }
        if (s.kaka == null) { visaFel("Servern gav ingen session"); return; }
        bas = adress;
        kaka = s.kaka;
        prefs.edit().putString("bas", bas).putString("kaka", kaka)
             .putString("anvandare", anvandare).apply();
        ui.post(this::inloggad);
        hamtaSvep();
        hamtaJag();
      } catch (Exception e) { visaFel(manskligt(e)); }
    });
  }

  private void inloggad() {
    inlogg.setVisibility(View.GONE);
    lagevy.setText("Inloggad mot " + bas);
    invalidateOptionsMenu();
  }

  /**
   * Vem som är inloggad, och om hen får ta betalt.
   *
   * `liftkort` räcker för att blippa; försäljning kräver `kassa`. En
   * säljknapp som alltid syns och ibland svarar 403 är sämre än ingen
   * säljknapp: den lovar kunden något kontrollanten inte kan hålla.
   */
  private void hamtaJag() {
    jobb.execute(() -> {
      try {
        Svar s = anrop(bas, "GET", "/api/jag", null, kaka);
        JSONObject m = new JSONObject(s.kropp).optJSONObject("medlem");
        if (m == null) return;
        JSONArray b = m.optJSONArray("behorigheter");
        boolean kassa = false;
        for (int i = 0; b != null && i < b.length(); i++)
          if ("kassa".equals(b.optString(i))) kassa = true;
        final boolean far = kassa;
        final String namn = m.optString("namn", "");
        ui.post(() -> {
          farSalja = far;
          lagevy.setText(namn.isEmpty() ? ("Inloggad mot " + bas) : (namn + " · " + bas));
        });
      } catch (Exception ignorerad) { /* vem som är inloggad får inte stoppa en blipp */ }
    });
  }

  /** Det pågående svepet, om det finns ett. En blipp utanför svep räknas ändå. */
  private void hamtaSvep() {
    jobb.execute(() -> {
      try {
        Svar s = anrop(bas, "GET", "/api/svep", null, kaka);
        Integer id = forstaPagaende(s.kropp);
        svepId = id;
        ui.post(() -> {
          lagevy.setText(id == null
              ? "Inget svep pågår – blipparna loggas ändå."
              : "Svep " + id + " pågår.");
          invalidateOptionsMenu();
        });
      } catch (Exception ignorerad) { /* svepet är en bekvämlighet, inte ett krav */ }
    });
  }

  /**
   * Startar svepet, eller avslutar det som pågår.
   *
   * Fanns förut bara i mobilwebben. Den som gick ned i backen med appen
   * kunde blippa men inte samla blipparna till en kontroll, och en
   * kontroll som ingen kan avsluta blir aldrig en siffra någon ser.
   */
  private void vandSvep() {
    jobb.execute(() -> {
      try {
        Svar s;
        if (svepId == null) s = anrop(bas, "POST", "/api/svep", json("plats", "Liftkön"), kaka);
        else s = anrop(bas, "PATCH", "/api/svep/" + svepId, "{\"avsluta\":true}", kaka);
        if (s.status == 401) { visaFel("Sessionen har gått ut. Logga in igen."); ui.post(this::visaInlogg); return; }
        if (s.status >= 400) { visaFel(falt(s.kropp, "fel")); return; }
        hamtaSvep();
      } catch (Exception e) { visaFel(manskligt(e)); }
    });
  }

  private void blippa(String kod, String metod) {
    if (kaka == null) { Toast.makeText(this, "Logga in först", Toast.LENGTH_SHORT).show(); return; }
    rubrik.setText("…");
    jobb.execute(() -> {
      try {
        String kropp = svepId == null
            ? json("kod", kod, "metod", metod)
            : "{\"kod\":" + strang(kod) + ",\"metod\":" + strang(metod) + ",\"svep_id\":" + svepId + "}";
        Svar s = anrop(bas, "POST", "/api/blipp", kropp, kaka);
        if (s.status == 401) { visaFel("Sessionen har gått ut. Logga in igen."); ui.post(this::visaInlogg); return; }
        if (s.status >= 400) { visaFel(falt(s.kropp, "fel")); return; }
        String resultat = falt(s.kropp, "resultat");
        String besked = falt(s.kropp, "text");
        ui.post(() -> visaDom(resultat, besked, kod, metod));
      } catch (Exception e) { visaFel(manskligt(e)); }
    });
  }

  private void koppla(String kortkod, String uid) {
    jobb.execute(() -> {
      try {
        Svar s = anrop(bas, "POST", "/api/skipass/nfc", json("kod", kortkod, "nfc_id", uid), kaka);
        if (s.status >= 400) { visaFel(falt(s.kropp, "fel")); return; }
        ui.post(() -> {
          kopplarad.setVisibility(View.GONE);
          sisteUid = null;
          Toast.makeText(this, "Chippet sitter nu på kortet", Toast.LENGTH_SHORT).show();
        });
        blippa(kortkod, "kod");
      } catch (Exception e) { visaFel(manskligt(e)); }
    });
  }

  // --- Fotot ---------------------------------------------------------------
  //
  // UHF-kort kan ingen telefon läsa, och ett Skidata-kort utan streckkod
  // har bara det tryckta numret. Sexton tecken avskrivna med vantar i
  // motljus är ett felskrivningstillfälle per kund, och ett felskrivet
  // nummer laddar NÅGON ANNANS kort.
  //
  // Servern läser bilden (streckkod först, tryckta siffror sedan) och
  // svarar med förslag. Förslaget blippar aldrig av sig själv – inte ens
  // när det bara finns ett. Den som håller kortet ska se numret innan det
  // går i loggen.

  private void fotaNumret() {
    if (kaka == null) { Toast.makeText(this, "Logga in först", Toast.LENGTH_SHORT).show(); return; }
    try {
      File f = new File(Bildlada.katalog(this), "kort.jpg");
      if (f.exists() && !f.delete()) Log.w("liftkontroll", "Gammalt foto gick inte att ta bort");
      Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
      i.putExtra(MediaStore.EXTRA_OUTPUT, Bildlada.uriFor("kort.jpg"));
      i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      if (i.resolveActivity(getPackageManager()) == null) {
        Toast.makeText(this, "Ingen kameraapp på telefonen", Toast.LENGTH_LONG).show();
        return;
      }
      startActivityForResult(i, FOTO);
    } catch (Exception e) {
      visaFel(manskligt(e));
    }
  }

  @Override protected void onActivityResult(int kod, int utfall, Intent data) {
    super.onActivityResult(kod, utfall, data);
    if (kod != FOTO) return;
    final File f = new File(Bildlada.katalog(this), "kort.jpg");
    if (utfall != RESULT_OK) { f.delete(); return; }
    rubrik.setText("…");
    text.setText("Läser bilden …");
    jobb.execute(() -> {
      try {
        String bild = krympt(f);
        Svar s = anrop(bas, "POST", "/api/kortfoto", "{\"data\":" + strang(bild) + "}", kaka);
        if (s.status >= 400) { visaFel(falt(s.kropp, "fel")); return; }
        final JSONObject o = new JSONObject(s.kropp);
        ui.post(() -> visaKandidater(o));
      } catch (Exception e) {
        visaFel(manskligt(e));
      } finally {
        // Fotot raderas oavsett utfall. Det är en bild av någons kort, och
        // den har gjort sitt i samma sekund numret är läst.
        if (!f.delete()) Log.w("liftkontroll", "Fotot gick inte att ta bort");
      }
    });
  }

  /**
   * Bilden, nedskalad och vänd rätt.
   *
   * Nedskalningen är inte en finess: ett tolv megapixels foto är fem
   * megabyte över ett 4G i en liftkö, och tesseract läser ett tryckt
   * nummer precis lika bra på sextonhundra punkter.
   *
   * Vändningen behövs för att omkodningen tappar EXIF. Utan den skickas
   * ett liggande foto av en stående bild, och OCR läser inte text på
   * högkant.
   */
  private static String krympt(File f) throws Exception {
    BitmapFactory.Options matt = new BitmapFactory.Options();
    matt.inJustDecodeBounds = true;
    BitmapFactory.decodeFile(f.getPath(), matt);
    int storst = Math.max(matt.outWidth, matt.outHeight);
    int prov = 1;
    while (storst / (prov * 2) >= 1600) prov *= 2;   // inSampleSize är potenser av två
    BitmapFactory.Options las = new BitmapFactory.Options();
    las.inSampleSize = prov;
    Bitmap b = BitmapFactory.decodeFile(f.getPath(), las);
    if (b == null) throw new Exception("Bilden gick inte att läsa");

    float skala = Math.min(1f, 1600f / Math.max(b.getWidth(), b.getHeight()));
    if (skala < 1f)
      b = Bitmap.createScaledBitmap(b,
          Math.max(1, Math.round(b.getWidth() * skala)),
          Math.max(1, Math.round(b.getHeight() * skala)), true);

    int grader = 0;
    try {
      int o = new ExifInterface(f.getPath())
          .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
      if (o == ExifInterface.ORIENTATION_ROTATE_90) grader = 90;
      else if (o == ExifInterface.ORIENTATION_ROTATE_180) grader = 180;
      else if (o == ExifInterface.ORIENTATION_ROTATE_270) grader = 270;
    } catch (Exception ignorerad) { /* saknad EXIF är inget fel */ }
    if (grader != 0) {
      Matrix m = new Matrix();
      m.postRotate(grader);
      b = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
    }

    ByteArrayOutputStream ut = new ByteArrayOutputStream();
    b.compress(Bitmap.CompressFormat.JPEG, 85, ut);
    return "data:image/jpeg;base64," + Base64.encodeToString(ut.toByteArray(), Base64.NO_WRAP);
  }

  private void visaKandidater(JSONObject o) {
    JSONArray k = o.optJSONArray("kandidater");
    if (k == null || k.length() == 0) {
      JSONArray rader = o.optJSONArray("rader");
      StringBuilder sa = new StringBuilder();
      for (int i = 0; rader != null && i < rader.length(); i++) {
        if (sa.length() > 0) sa.append('\n');
        sa.append(rader.optString(i));
      }
      new AlertDialog.Builder(this)
          .setTitle("Inget kortnummer i bilden")
          .setMessage(sa.length() == 0
              ? "Bilden gav ingen text alls. Prova närmare, rakt framifrån, utan blänk."
              : "Det här såg servern:\n\n" + sa + "\n\nStämmer inget av det, skriv numret för hand.")
          .setPositiveButton("Stäng", null)
          .show();
      rubrik.setText("Redo");
      text.setText("Håll kortet mot telefonens baksida.");
      return;
    }
    final String[] koder = new String[k.length()];
    final String[] rader = new String[k.length()];
    for (int i = 0; i < k.length(); i++) {
      JSONObject x = k.optJSONObject(i);
      koder[i] = x == null ? "" : x.optString("kod");
      String sakerhet = x == null ? "" : x.optString("sakerhet");
      String ord = x != null && x.optBoolean("kant") ? "känt kort"
          : "last".equals(sakerhet) ? "läst ur streckkoden"
          : "kand".equals(sakerhet) ? "känt kort"
          : "avläst – kontrollera";
      rader[i] = koder[i] + "\n" + ord;
    }
    new AlertDialog.Builder(this)
        .setTitle("Tryck på rätt nummer")
        .setItems(rader, (d, i) -> blippa(koder[i], "kamera"))
        .setNegativeButton("Avbryt", null)
        .show();
  }

  // --- Kassan i kön --------------------------------------------------------
  //
  // Ett kort utan liftkort betyder i dag "gå till kassan". Kassan ligger
  // uppe vid stugan, kön står kvar, och familjen som åkte hit för en
  // söndag står utan sin förmiddag. Är kontrollanten betrodd med `kassa`
  // finns ingen anledning att skicka någon någonstans.
  //
  // Försäljningen går precis samma väg som kassans egen: kortet
  // registreras om det är nytt, och liftkortet säljs som en vanlig order
  // med en vanlig orderrad. Ingen genväg förbi bokföringen.

  private void valjVara() {
    if (kortetIHanden == null) return;
    jobb.execute(() -> {
      try {
        if (sortiment == null) {
          Svar s = anrop(bas, "GET", "/api/liftkort/artiklar", null, kaka);
          if (s.status >= 400) { visaFel(falt(s.kropp, "fel")); return; }
          sortiment = new JSONArray(s.kropp);
        }
        final JSONArray a = sortiment;
        ui.post(() -> {
          String[] rader = new String[a.length()];
          for (int i = 0; i < a.length(); i++) {
            JSONObject x = a.optJSONObject(i);
            rader[i] = (x == null ? "?" : x.optString("namn")) + "\n" + kronor(x);
          }
          if (rader.length == 0) {
            Toast.makeText(this, "Inga liftkort i sortimentet", Toast.LENGTH_LONG).show();
            return;
          }
          new AlertDialog.Builder(this)
              .setTitle("Sälj på " + kortetIHanden)
              .setItems(rader, (d, i) -> valjBetalsatt(a.optJSONObject(i)))
              .setNegativeButton("Avbryt", null)
              .show();
        });
      } catch (Exception e) { visaFel(manskligt(e)); }
    });
  }

  private static String kronor(JSONObject artikel) {
    if (artikel == null) return "";
    long ore = artikel.optLong("pris_ore", 0);
    return (ore % 100 == 0 ? String.valueOf(ore / 100) : String.format("%.2f", ore / 100.0)) + " kr";
  }

  /**
   * Betalsättet, med två val.
   *
   * Swish och kontant, för det är vad som finns i en liftkö. Kort kräver
   * en terminal och faktura kräver en mottagare; båda hör hemma i kassan
   * och inte i snön.
   */
  private void valjBetalsatt(JSONObject artikel) {
    if (artikel == null) return;
    final String kod = kortetIHanden;
    new AlertDialog.Builder(this)
        .setTitle(artikel.optString("namn") + " · " + kronor(artikel))
        .setItems(new String[]{ "Swish", "Kontant" }, (d, i) ->
            salj(kod, artikel, i == 0 ? "swish" : "kontant"))
        .setNegativeButton("Avbryt", null)
        .show();
  }

  private void salj(String kod, JSONObject artikel, String betalsatt) {
    jobb.execute(() -> {
      try {
        // Kortet först. Ett nytt kort måste finnas innan något kan säljas
        // på det, och rutten lämnar tillbaka det som redan finns när det
        // gör det.
        Svar p = anrop(bas, "POST", "/api/skipass", json("kod", kod), kaka);
        if (p.status >= 400) { visaFel(falt(p.kropp, "fel")); return; }
        int id = new JSONObject(p.kropp).optInt("id", 0);
        if (id == 0) { visaFel("Kortet gick inte att registrera"); return; }

        String kropp = "{\"artikel_id\":" + artikel.optInt("id")
            + ",\"betalsatt\":" + strang(betalsatt) + "}";
        Svar s = anrop(bas, "POST", "/api/skipass/" + id + "/liftkort", kropp, kaka);
        if (s.status == 403) { visaFel("Du får blippa men inte ta betalt. Hänvisa till kassan."); return; }
        if (s.status >= 400) { visaFel(falt(s.kropp, "fel")); return; }
        ui.post(() -> Toast.makeText(this,
            artikel.optString("namn") + " såld på " + kod, Toast.LENGTH_LONG).show());
        // Blippet direkt efter är inte en formalitet: det är beviset för
        // att kortet nu släpper personen förbi, visat för den som betalade.
        blippa(kod, "kod");
      } catch (Exception e) { visaFel(manskligt(e)); }
    });
  }

  // --- Beskedet ------------------------------------------------------------

  private void visaDom(String resultat, String besked, String kod, String metod) {
    int farg; String ord;
    switch (resultat == null ? "" : resultat) {
      case "giltigt":       farg = 0xFF1B7F3B; ord = "GILTIGT"; break;
      case "utan_liftkort": farg = 0xFFB3261E; ord = "UTAN KORT"; break;
      case "utgangen":      farg = 0xFFB3261E; ord = "UTGÅNGET"; break;
      case "sparrat":       farg = 0xFFB3261E; ord = "SPÄRRAT"; break;
      default:              farg = 0xFF8A6100; ord = "OKÄNT"; break;
    }
    rubrik.setTextColor(farg);
    rubrik.setText(ord);
    // Vilken sorts tagg kortet var syns bara när NFC läste det, och bara
    // tills nästa besked. Det är en upplysning, inte en del av domen.
    kodvy.setText("nfc".equals(metod) && sistaTeknik != null ? kod + "  ·  " + sistaTeknik : kod);
    getWindow().getDecorView().setBackgroundColor(ljus(farg));

    // Ett okänt chip är sällan en smitare – oftast ett kort ingen kopplat
    // än. UID:t står inte tryckt någonstans, så kopplingen måste erbjudas
    // här, med kortet i handen.
    boolean okoppladNfc = "okant".equals(resultat) && "nfc".equals(metod);
    sisteUid = okoppladNfc ? kod : null;
    kopplarad.setVisibility(okoppladNfc ? View.VISIBLE : View.GONE);

    // Säljknappen hör till de två svar som betyder "har inte betalat än".
    // Ett giltigt kort ska inte kunna säljas på av ett felaktigt tryck, och
    // ett spärrat kort är ett ärende för någon ansvarig och inte för kassan.
    boolean gårAttSälja = "utan_liftkort".equals(resultat)
        || "utgangen".equals(resultat)
        || ("okant".equals(resultat) && !"nfc".equals(metod));
    kortetIHanden = gårAttSälja ? kod : null;
    boolean saljs = gårAttSälja && farSalja;
    saljknapp.setVisibility(saljs ? View.VISIBLE : View.GONE);

    // Servern säger "skicka till kassan", för den vet inte vem som läser.
    // Står kassan i kön är den meningen fel och dyr: den vänder en kund som
    // hade kunnat betala på fem sekunder. Texten ersätts därför när
    // säljknappen finns – men bara då.
    text.setText(saljs ? "Går att köpa här. Tryck på Sälj liftkort."
        : besked == null ? "" : besked);

    // Telefonen i fickan, vanten på handen: utfallet ska kännas utan att
    // skärmen läses.
    // Vibrationen är en bekvämlighet; beskedet är poängen. hasVibrator()
    // räcker inte som vakt - telefonen HAR en vibrator, det är
    // behörigheten som kan saknas, och då kastas SecurityException.
    // Ett uteblivet knyck får aldrig ta beskedet med sig: kontrollanten
    // står i kön med en kund framför sig.
    try {
      Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
      if (v != null && v.hasVibrator()) {
        v.vibrate("giltigt".equals(resultat)
            ? VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE)
            : VibrationEffect.createWaveform(new long[]{0, 80, 60, 80}, -1));
      }
    } catch (Exception e) {
      Log.w("liftkontroll", "Kunde inte vibrera: " + e.getMessage());
    }
  }

  /**
   * En blek men OGENOMSKINLIG ton av utfallsfärgen.
   *
   * Förut: Color.argb(28, ...). Färgen sätts på dekorvyn, och bakom
   * dekorvyn finns ingenting utom svart - en genomskinlig färg över
   * svart blir mörk, inte blek. Skärmen blev nästan helt svart och
   * raderna under utfallet (kortets namn och nummer) försvann i
   * mörkret.
   *
   * Det syntes aldrig i en emulator eller på en skrivbordsskärm. Det
   * syns när appen körs på en telefon, och det hade synts värst där den
   * ska användas: ute i solsken med snö runt sig, där mörkt mot mörkt är
   * oläsligt oavsett hur man vrider luren.
   *
   * Nu blandas färgen med vitt i stället för att lita på alfa.
   */
  private static int ljus(int farg) {
    final float del = 28f / 255f;
    return Color.rgb(
        Math.round(255 * (1 - del) + Color.red(farg) * del),
        Math.round(255 * (1 - del) + Color.green(farg) * del),
        Math.round(255 * (1 - del) + Color.blue(farg) * del));
  }

  private void visaInlogg() {
    inlogg.setVisibility(View.VISIBLE);
    saljknapp.setVisibility(View.GONE);
    kaka = null;
    farSalja = false;
    prefs.edit().remove("kaka").apply();
    invalidateOptionsMenu();
  }

  private void visaFel(String m) {
    ui.post(() -> {
      rubrik.setTextColor(0xFF8A6100);
      rubrik.setText("FEL");
      text.setText(m == null ? "Något gick fel" : m);
      saljknapp.setVisibility(View.GONE);
    });
  }

  /**
   * Felet med ord någon i en liftkö kan använda.
   *
   * Det som stod förut var Javas egen text: "unexpected end of stream on
   * com.android.okhttp.Address@48bf670". Den säger ingenting till den som
   * håller i telefonen, och värre än så – den säger inte heller det enda
   * som är användbart, nämligen att adressen eller täckningen är fel och
   * att det går att byta server i menyn.
   */
  private static String manskligt(Exception e) {
    String m = e.getMessage() == null ? "" : e.getMessage();
    if (e instanceof UnknownHostException)
      return "Hittar inte servern. Kolla adressen under menyn uppe till höger.";
    if (e instanceof SocketTimeoutException)
      return "Servern svarar inte. Dålig täckning?";
    if (e instanceof ConnectException)
      return "Servern tar inte emot. Kolla adressen under menyn uppe till höger.";
    if (e instanceof SSLException)
      return "Förbindelsen gick inte att säkra. Kolla adressen.";
    if (m.contains("end of stream") || m.contains("Connection reset") || m.contains("ECONNRESET"))
      return "Ingen kontakt med servern. Kolla adressen under menyn uppe till höger.";
    return m.isEmpty() ? "Något gick fel" : m;
  }

  // --- HTTP ----------------------------------------------------------------
  //
  // Handskrivet och litet med flit: appen gör en handfull anrop, och ett
  // biblioteksberoende hade kostat mer att hålla vid liv än det sparar.

  private static class Svar { int status; String kropp; String kaka; }

  private Svar anrop(String bas, String metod, String stig, String kropp, String kaka) throws Exception {
    HttpURLConnection c = (HttpURLConnection) new URL(bas + stig).openConnection();
    // PATCH finns inte i HttpURLConnection. Rätt väg är X-HTTP-Method-
    // Override, som Backis router förstår – att byta ut rutten i stället
    // hade gjort appen till ett specialfall i serverns API.
    if ("PATCH".equals(metod)) {
      c.setRequestMethod("POST");
      c.setRequestProperty("x-http-method-override", "PATCH");
    } else {
      c.setRequestMethod(metod);
    }
    c.setConnectTimeout(10000);
    c.setReadTimeout(30000);
    c.setRequestProperty("accept", "application/json");
    // Backis kräver huvudet på allt som inte är GET: det är spärren mot att
    // en annan webbplats kan få din webbläsare att skriva i systemet.
    if (!"GET".equals(metod)) c.setRequestProperty("x-hak", "1");
    if (kaka != null) c.setRequestProperty("cookie", kaka);
    if (kropp != null) {
      c.setDoOutput(true);
      c.setRequestProperty("content-type", "application/json");
      try (OutputStream o = c.getOutputStream()) { o.write(kropp.getBytes(StandardCharsets.UTF_8)); }
    }
    Svar s = new Svar();
    s.status = c.getResponseCode();
    InputStream i = s.status >= 400 ? c.getErrorStream() : c.getInputStream();
    s.kropp = i == null ? "" : las(i);
    List<String> kakor = c.getHeaderFields().get("set-cookie");
    if (kakor == null) kakor = c.getHeaderFields().get("Set-Cookie");
    if (kakor != null && !kakor.isEmpty()) s.kaka = kakor.get(0).split(";")[0];
    c.disconnect();
    return s;
  }

  private static String las(InputStream i) throws Exception {
    ByteArrayOutputStream ut = new ByteArrayOutputStream();
    byte[] buf = new byte[4096];
    int n;
    while ((n = i.read(buf)) > 0) ut.write(buf, 0, n);
    return ut.toString("UTF-8");
  }

  // --- JSON ----------------------------------------------------------------
  //
  // Skrivningen är handplockad: tre fält ut är tydligare så än genom en
  // byggare. Läsningen av listor går via org.json, som finns i Android
  // sedan alltid – en handskriven listparser som läser fel på ett
  // sortiment säljer fel vara.

  private static String strang(String v) {
    StringBuilder s = new StringBuilder("\"");
    for (char c : v.toCharArray()) {
      if (c == '"' || c == '\\') s.append('\\').append(c);
      else if (c < 0x20) s.append(String.format("\\u%04x", (int) c));
      else s.append(c);
    }
    return s.append('"').toString();
  }

  private static String json(String... par) {
    StringBuilder s = new StringBuilder("{");
    for (int i = 0; i + 1 < par.length; i += 2) {
      if (i > 0) s.append(',');
      s.append(strang(par[i])).append(':').append(strang(par[i + 1]));
    }
    return s.append('}').toString();
  }

  /** Värdet på ett strängfält, första förekomsten. */
  static String falt(String json, String namn) {
    if (json == null) return null;
    String nyckel = "\"" + namn + "\":";
    int i = json.indexOf(nyckel);
    if (i < 0) return null;
    i += nyckel.length();
    while (i < json.length() && json.charAt(i) == ' ') i++;
    if (i >= json.length() || json.charAt(i) != '"') return null;
    StringBuilder s = new StringBuilder();
    for (i++; i < json.length(); i++) {
      char c = json.charAt(i);
      if (c == '\\' && i + 1 < json.length()) { s.append(json.charAt(++i)); continue; }
      if (c == '"') break;
      s.append(c);
    }
    return s.toString();
  }

  /** Första svepet utan "avslutat". Listan kommer nyast först. */
  static Integer forstaPagaende(String json) {
    if (json == null) return null;
    int i = 0;
    while (true) {
      int start = json.indexOf("{", i);
      if (start < 0) return null;
      int slut = json.indexOf("}", start);
      if (slut < 0) return null;
      String bit = json.substring(start, slut + 1);
      if (bit.contains("\"avslutat\":null")) {
        int j = bit.indexOf("\"id\":");
        if (j >= 0) {
          StringBuilder n = new StringBuilder();
          for (int k = j + 5; k < bit.length() && Character.isDigit(bit.charAt(k)); k++) n.append(bit.charAt(k));
          if (n.length() > 0) return Integer.valueOf(n.toString());
        }
      }
      i = slut + 1;
    }
  }
}
