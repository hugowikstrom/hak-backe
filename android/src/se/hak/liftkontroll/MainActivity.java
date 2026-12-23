package se.hak.liftkontroll;

// HAK Liftkontroll — kontrollantens NFC-läsare.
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
// Vad appen INTE löser: UHF-kort (868 MHz, vanligt hos Axess) kan ingen
// telefon läsa. Där är det kortnumret för hand som gäller, och fältet
// nedtill finns för just det.

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity implements NfcAdapter.ReaderCallback {

  private static final String PREF = "hak";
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

  private TextView rubrik, text, kodvy, lagevy;
  private LinearLayout inlogg, kopplarad;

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

    nfc = NfcAdapter.getDefaultAdapter(this);
    // Lösenordet sparas aldrig. Sessionskakan räcker, och en telefon som
    // tappas i en lift ska inte bära kontrollantens lösenord.
    kaka = prefs.getString("kaka", null);
    bas = prefs.getString("bas", null);
    if (kaka != null && bas != null) { inloggad(); hamtaSvep(); }
  }

  @Override protected void onResume() {
    super.onResume();
    if (nfc == null) {
      lagevy.setText("Telefonen har ingen NFC-läsare. Skriv kortnumret för hand.");
      return;
    }
    // Reader mode med NDEF-kontrollen avstängd. Det är det som gör att ett
    // MIFARE Classic-kort syns alls – och att Android inte spelar sitt eget
    // ljud och öppnar en annan app när kortet dyker upp.
    int flaggor = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
        | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V
        | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;
    nfc.enableReaderMode(this, this, flaggor, null);
  }

  @Override protected void onPause() {
    super.onPause();
    if (nfc != null) nfc.disableReaderMode(this);
  }

  /** Taggen mot telefonen. Vi tar UID och rör ingenting annat. */
  @Override public void onTagDiscovered(Tag tag) {
    String uid = uidFor(tag);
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
      } catch (Exception e) { visaFel("Når inte servern: " + e.getMessage()); }
    });
  }

  private void inloggad() {
    inlogg.setVisibility(View.GONE);
    lagevy.setText("Inloggad mot " + bas);
  }

  /** Det pågående svepet, om det finns ett. En blipp utanför svep räknas ändå. */
  private void hamtaSvep() {
    jobb.execute(() -> {
      try {
        Svar s = anrop(bas, "GET", "/api/svep", null, kaka);
        Integer id = forstaPagaende(s.kropp);
        svepId = id;
        ui.post(() -> lagevy.setText(id == null
            ? "Inget svep pågår – blipparna loggas ändå."
            : "Svep " + id + " pågår."));
      } catch (Exception ignorerad) { /* svepet är en bekvämlighet, inte ett krav */ }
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
      } catch (Exception e) { visaFel("Når inte servern: " + e.getMessage()); }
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
      } catch (Exception e) { visaFel("Når inte servern: " + e.getMessage()); }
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
    text.setText(besked == null ? "" : besked);
    kodvy.setText(kod);
    getWindow().getDecorView().setBackgroundColor(ljus(farg));

    // Ett okänt chip är sällan en smitare – oftast ett kort ingen kopplat
    // än. UID:t står inte tryckt någonstans, så kopplingen måste erbjudas
    // här, med kortet i handen.
    boolean okoppladNfc = "okant".equals(resultat) && "nfc".equals(metod);
    sisteUid = okoppladNfc ? kod : null;
    kopplarad.setVisibility(okoppladNfc ? View.VISIBLE : View.GONE);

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

  private void visaInlogg() { inlogg.setVisibility(View.VISIBLE); kaka = null; prefs.edit().remove("kaka").apply(); }

  private void visaFel(String m) {
    ui.post(() -> {
      rubrik.setTextColor(0xFF8A6100);
      rubrik.setText("FEL");
      text.setText(m == null ? "Något gick fel" : m);
    });
  }

  // --- HTTP ----------------------------------------------------------------
  //
  // Handskrivet och litet med flit: appen gör tre anrop, och ett
  // biblioteksberoende hade kostat mer att hålla vid liv än det sparar.

  private static class Svar { int status; String kropp; String kaka; }

  private Svar anrop(String bas, String metod, String stig, String kropp, String kaka) throws Exception {
    HttpURLConnection c = (HttpURLConnection) new URL(bas + stig).openConnection();
    c.setRequestMethod(metod);
    c.setConnectTimeout(10000);
    c.setReadTimeout(15000);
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
  // Bara det som behövs: tre fält ut, två fält in. org.json finns på
  // Android, men för så här lite är en handplockning tydligare än en
  // parser att läsa fel på.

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
