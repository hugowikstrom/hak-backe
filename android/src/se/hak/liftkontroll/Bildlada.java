package se.hak.liftkontroll;

// Lådan kameran lägger fotot i.
//
// Android låter inte en app skicka en `file://`-sökväg till en annan app
// sedan Nougat; det kastar FileUriExposedException. Den vanliga lösningen
// heter FileProvider och bor i AndroidX, och AndroidX kostar Gradle och ett
// halvt gigabyte beroenden för en app som är fyra filer.
//
// Det här är samma sak, med bara det som behövs: en lucka in i appens egen
// cachekatalog, som kameran får skriva i under den sekund bilden tas.
//
// Fotot lämnar aldrig cachen och raderas när numret är läst. Ett foto av
// någons liftkort hör inte hemma i telefonens galleri, och hade det gått
// via MediaStore hade det hamnat just där.
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

public class Bildlada extends ContentProvider {

  public static final String MYNDIGHET = "se.hak.liftkontroll.bilder";

  /** Katalogen fotot skrivs i. Appens egen cache, ingen annans. */
  public static File katalog(Context c) {
    File d = new File(c.getCacheDir(), "foto");
    d.mkdirs();
    return d;
  }

  public static Uri uriFor(String namn) {
    return new Uri.Builder().scheme("content").authority(MYNDIGHET).path(namn).build();
  }

  private File fil(Uri uri) {
    String namn = new File(uri.getPath()).getName();
    return new File(katalog(getContext()), namn);
  }

  @Override public boolean onCreate() { return true; }

  @Override public ParcelFileDescriptor openFile(Uri uri, String lage) throws FileNotFoundException {
    int flaggor = lage.contains("w")
        ? ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE
            | ParcelFileDescriptor.MODE_TRUNCATE
        : ParcelFileDescriptor.MODE_READ_ONLY;
    return ParcelFileDescriptor.open(fil(uri), flaggor);
  }

  /**
   * Namn och storlek.
   *
   * Flera kameraappar frågar efter just de två kolumnerna innan de skriver,
   * och en provider som svarar null på query() får en kamera att backa ur
   * utan att säga varför.
   */
  @Override public Cursor query(Uri uri, String[] kolumner, String urval, String[] argument, String ordning) {
    String[] k = kolumner == null
        ? new String[]{ OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }
        : kolumner;
    File f = fil(uri);
    MatrixCursor c = new MatrixCursor(k, 1);
    Object[] rad = new Object[k.length];
    for (int i = 0; i < k.length; i++) {
      if (OpenableColumns.DISPLAY_NAME.equals(k[i])) rad[i] = f.getName();
      else if (OpenableColumns.SIZE.equals(k[i])) rad[i] = f.length();
      else rad[i] = null;
    }
    c.addRow(rad);
    return c;
  }

  @Override public String getType(Uri uri) { return "image/jpeg"; }
  @Override public Uri insert(Uri uri, ContentValues v) { return null; }
  @Override public int delete(Uri uri, String urval, String[] argument) {
    return fil(uri).delete() ? 1 : 0;
  }
  @Override public int update(Uri uri, ContentValues v, String urval, String[] argument) { return 0; }
}
