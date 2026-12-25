// Avskriften som kom hem i två delar.
//
// whisper.cpp lämnar segmenten limmade med radbrytning, och brytningen
// faller inte alltid mellan två ord. Ett uppmätt röstprov (scripts/
// rostprov.mjs) gav "luftfuktigh\net" och "Driv\nstationen": ord klippta
// mitt itu, sparade så i driftposten, och sedan omöjliga att läsa, söka
// eller tolka. Testerna här håller fast att ett delat ord limmas ihop och
// att en riktig segmentgräns blir ett mellanslag – inte tvärtom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laga } from '../server/tal.mjs';
import { jourfraga } from '../server/jour.mjs';

test('ett ord som delats av radbrytningen limmas ihop', () => {
  assert.equal(laga('Plus en grad och 90% luftfuktigh\net.'), 'Plus en grad och 90% luftfuktighet.');
  assert.equal(laga('Driv\nstationen låter illa.'), 'Drivstationen låter illa.');
  assert.equal(laga('isflä\ncken'), 'isfläcken', 'även över å, ä och ö');
});

test('en riktig segmentgräns blir ett mellanslag', () => {
  // Whisper ger varje nytt ord ett eget inledande mellanslag. Står det
  // mellanslag vid brytningen är den alltså äkta.
  assert.equal(laga('låter de två\n översta stå kvar.'), 'låter de två översta stå kvar.');
  assert.equal(laga(' Ring jouren!\n Tack!\n'), 'Ring jouren! Tack!');
  assert.equal(laga('första\n\nandra'), 'första andra');
});

test('transkriptet kommer trimmat och utan dubbla mellanrum', () => {
  assert.equal(laga('  Allt lugnt.  Ingenting att rapportera. \n'), 'Allt lugnt. Ingenting att rapportera.');
  assert.equal(laga(''), '');
  assert.equal(laga(null), '');
  assert.equal(laga('\n\n'), '');
});

test('jourfrågan överlever en brytning mitt i ordet', () => {
  // Det här är varför lagningen inte är kosmetisk: "jou\nren" matchar
  // ingen av begäransformerna, och den som bad om jouren får inget nummer.
  assert.equal(jourfraga('Ring jou\nren, tack.').begard, false, 'obehandlat missas begäran');
  assert.equal(jourfraga(laga('Ring jou\nren, tack.')).begard, true);
  assert.equal(jourfraga(laga('Ring jou\nren, tack.')).enbart, true);
});
