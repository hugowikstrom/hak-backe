// Tidsstämplarna i databasen.
//
// SQLite har ingen tidszon: `datetime('now')` är alltid UTC. Standardvärdet
// står skrivet i tabellens CREATE TABLE och går inte att ändra utan att bygga
// om tabellen, så kolumnerna fylls i av spara() i stället – i lokal tid.
//
// Testet här finns för att det är lätt att råka ta bort den ifyllningen:
// allt fungerar, raderna får en tid, och ingen märker att den ligger en
// timme fel förrän någon undrar varför ronden kvitterades innan den gicks.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const katalog = mkdtempSync(join(tmpdir(), 'hak-stampel-'));
process.env.HAK_DB = join(katalog, 'stampel.db');
process.env.HAK_PORT = '8479';
process.env.HAK_VARD = '127.0.0.1';
process.env.HAK_EPOST_AV = '0';

const { en, oppna, spara } = await import('../server/db.mjs');
const { idag, nu } = await import('../server/tid.mjs');

before(() => oppna(process.env.HAK_DB));
after(() => rmSync(katalog, { recursive: true, force: true }));

const medlem = () =>
  spara('medlem', { anvandarnamn: `prov${Math.random().toString(36).slice(2, 8)}`, namn: 'Prov Provsson', roll: 'medlem', aktiv: 1, losenordshash: 'x' });

const arende = (extra = {}) =>
  spara('arende', { titel: 'Prov', skapad_av_id: medlem(), typ: 'fel', prioritet: 3, status: 'ny', ...extra });

test('databasens egna tidsstämplar skrivs i lokal tid', () => {
  const rad = en('SELECT * FROM arende WHERE id=?', arende());

  // Samma dygn som idag() tycker att det är – inte UTC:s dygn.
  assert.equal(rad.skapad.slice(0, 10), idag());

  // Och samma timme som väggklockan. UTC hade legat en timme efter i
  // svensk vintertid och två på sommaren.
  assert.equal(rad.skapad.slice(0, 13), nu().slice(0, 13));

  // Formatet ska vara databasens eget, så att textjämförelser håller.
  assert.match(rad.skapad, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test('en uttrycklig tid vinner över ifyllningen', () => {
  // Historik ska gå att skriva in. Fröet lägger en vecka bakåt, och
  // driftjournalen bär tiden något hände, inte tiden det skrevs in.
  const id = arende({ skapad: '2020-01-02 03:04:05' });
  assert.equal(en('SELECT skapad FROM arende WHERE id=?', id).skapad, '2020-01-02 03:04:05');
});

test('alla stämplade kolumner i en rad är överens om dygnet', () => {
  // arende har både skapad och uppdaterad med standardvärde. Står den ena
  // i UTC och den andra i lokal tid ser raden ut att ha ändrats innan den
  // fanns.
  const rad = en('SELECT skapad, uppdaterad FROM arende WHERE id=?', arende());
  assert.equal(rad.skapad.slice(0, 13), rad.uppdaterad.slice(0, 13));
  assert.equal(rad.skapad.slice(0, 10), idag());
});
