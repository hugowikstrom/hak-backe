// Kortnumret ur en bild.
//
// Det som hålls fast här är inte att OCR läser rätt – det gör den inte
// alltid, och kan inte göras till ett löfte. Det som hålls fast är vad
// som får kallas ett förslag:
//
//   En streckkod är läst. En OCR-läsning som pekar ut precis ett känt
//   kort är nästan lika bra. Allt annat är en gissning, och en gissning
//   måste åtminstone se ut som ett kortnummer för att få tryckas på.
//
//   Brus får aldrig bli en knapp. En bild av en mörk vägg gav en gång
//   P5ADSA, S974 och C374 serverade som "tryck på rätt nummer".
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-kortfoto-'));
process.env.HAK_DB = join(katalog, 'foto.db');
process.env.HAK_PORT = '8482';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const { forvaxlingsnyckel, tolkaKortfoto } = await import('../server/kortfoto.mjs');
const { spara } = await import('../server/db.mjs');

after(() => rmSync(katalog, { recursive: true, force: true }));

const harVerktyg = (namn) => {
  try { execFileSync(namn, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
};
const TESSERACT = harVerktyg('tesseract');
const MAGICK = harVerktyg('convert');

/** En bild av ett kort, med ett nummer tryckt på. */
function kortbild(nummer, fil) {
  execFileSync('convert', [
    '-size', '900x400', 'xc:white',
    '-fill', '#111', '-pointsize', '64', '-gravity', 'center',
    '-annotate', '+0+0', nummer,
    fil,
  ]);
  return `data:image/png;base64,${readFileSync(fil).toString('base64')}`;
}

// ---------------------------------------------------------------------------
// Förväxlingsnyckeln
// ---------------------------------------------------------------------------

test('O och 0 är samma tecken för en OCR-motor, och därför för uppslagningen', () => {
  assert.equal(forvaxlingsnyckel('E0O4'), forvaxlingsnyckel('E004'));
  assert.equal(forvaxlingsnyckel('2ICD'), forvaxlingsnyckel('21CD'));
  assert.equal(forvaxlingsnyckel('E0O4O1O82ICDD1OD'), forvaxlingsnyckel('E004010821CDD10D'));
});

test('två olika kortnummer blir inte samma nyckel bara för att de liknar varandra', () => {
  assert.notEqual(forvaxlingsnyckel('900123456789'), forvaxlingsnyckel('900123456780'));
});

test('skiljetecken och gemener spelar ingen roll', () => {
  assert.equal(forvaxlingsnyckel('e004-0108'), forvaxlingsnyckel('E004 0108'));
});

// ---------------------------------------------------------------------------
// Vad som får bli ett förslag
// ---------------------------------------------------------------------------

test('en bild utan något som liknar ett kortnummer ger inga kandidater alls', { skip: !TESSERACT || !MAGICK }, async () => {
  const fil = join(katalog, 'brus.png');
  // Ord, inga nummer. Precis det som står tryckt på ett korts framsida.
  execFileSync('convert', [
    '-size', '900x400', 'xc:white', '-fill', '#111', '-pointsize', '58',
    '-gravity', 'center', '-annotate', '+0+0', 'HARNOSANDS ALPINA KLUBB', fil,
  ]);
  const svar = await tolkaKortfoto(`data:image/png;base64,${readFileSync(fil).toString('base64')}`);
  assert.deepEqual(svar.kandidater, [],
    `inga kandidater väntades, fick ${JSON.stringify(svar.kandidater)}`);
});

test('korta bokstavsklumpar blir inte knappar att trycka på', { skip: !TESSERACT || !MAGICK }, async () => {
  const fil = join(katalog, 'kort.png');
  const svar = await tolkaKortfoto(kortbild('S974 C374 P5ADSA', fil));
  // Inget av dem är sex tecken med minst fyra siffror.
  for (const k of svar.kandidater)
    assert.ok(k.kod.length >= 6, `${k.kod} är för kort för att få föreslås`);
});

test('ett tryckt kortnummer läses och föreslås', { skip: !TESSERACT || !MAGICK }, async () => {
  const fil = join(katalog, 'nummer.png');
  const svar = await tolkaKortfoto(kortbild('9001234567', fil));
  assert.ok(svar.kandidater.some((k) => k.kod === '9001234567'),
    `9001234567 väntades bland ${JSON.stringify(svar.kandidater)}`);
});

test('ett känt kort känns igen trots att avläsningen stavade det fel', { skip: !TESSERACT || !MAGICK }, async () => {
  // Kortet finns i registret med rätt stavning.
  spara('skipass', { kod: 'E004010821CDD10D' });
  const fil = join(katalog, 'hex.png');
  // Bilden visar ett O där kortet har en nolla, och ett I där det har en etta.
  const svar = await tolkaKortfoto(kortbild('E0O4O1O82ICDD1OD', fil));
  const traff = svar.kandidater.find((k) => k.kod === 'E004010821CDD10D');
  assert.ok(traff, `det kända kortet väntades bland ${JSON.stringify(svar.kandidater)}`);
  assert.equal(traff.sakerhet, 'kand');
  assert.equal(traff.kant, true);
});

test('ett förslag som pekar på två kort samtidigt pekar inte ut något av dem', { skip: !TESSERACT || !MAGICK }, async () => {
  // Två kort som bara skiljs åt av tecken OCR förväxlar. Då går det inte
  // att veta vilket som fotograferades, och ingen av dem får kallas känd.
  spara('skipass', { kod: 'AB123456' });
  spara('skipass', { kod: '4B123456' });
  const fil = join(katalog, 'tvetydig.png');
  const svar = await tolkaKortfoto(kortbild('AB123456', fil));
  for (const k of svar.kandidater)
    assert.notEqual(k.sakerhet, 'kand',
      `${k.kod} kallades känd trots att två kort matchar`);
});

// ---------------------------------------------------------------------------
// Vad som vägras
// ---------------------------------------------------------------------------

test('något som inte är en bild vägras med ett begripligt fel', async () => {
  await assert.rejects(() => tolkaKortfoto('inte en data-url'), /data-URL/);
});

test('ett format vi inte läser vägras i stället för att tolkas fel', async () => {
  await assert.rejects(() => tolkaKortfoto('data:application/pdf;base64,AAAA'), /stöds inte/);
});

test('en tom bild vägras', async () => {
  await assert.rejects(() => tolkaKortfoto('data:image/png;base64,'), /data-URL|Tom bild/);
});

test('en bild som är för stor vägras innan den läses', async () => {
  const stor = 'A'.repeat(12_000_000);
  await assert.rejects(() => tolkaKortfoto(`data:image/jpeg;base64,${stor}`), /för stor/);
});

// ---------------------------------------------------------------------------
// Bilden sparas aldrig
// ---------------------------------------------------------------------------

test('fotot lämnar ingen fil efter sig', { skip: !TESSERACT || !MAGICK }, async () => {
  const fore = execFileSync('sh', ['-c', `ls -d ${tmpdir()}/hak-kortfoto-* 2>/dev/null | wc -l`])
    .toString().trim();
  const fil = join(katalog, 'spar.png');
  await tolkaKortfoto(kortbild('9001234567', fil));
  const efter = execFileSync('sh', ['-c', `ls -d ${tmpdir()}/hak-kortfoto-* 2>/dev/null | wc -l`])
    .toString().trim();
  assert.equal(efter, fore, 'tolkningen lämnade en katalog kvar');
  assert.ok(existsSync(katalog), 'provets egen katalog ska finnas kvar');
});
