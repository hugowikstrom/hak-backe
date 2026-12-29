#!/usr/bin/env node
// Rättar till det säsongssimuleringen lämnade ofärdigt: snöpass och hyror.
//
//   node sim/sasong-efterarbete.mjs <databas>
//
// Säsongen som spelades in hade ett enda snöpass – fröets – och det stod
// som pågående i sextiofem dygn. Simuleringen lägger numera ett pass per
// snönatt, men det hjälper inte de nätter som redan har hänt. Det här
// programmet läser de snöfönster som planerades och passerade, och gör ett
// avslutat pass av vart och ett, med nattens mätningar knutna till sig.
//
// Öppnar databasen direkt och inte genom server/db.mjs: det är med flit en
// engångsåtgärd på en stoppad tjänst. Går att köra om – ett fönster som
// redan har sitt pass hoppas över.
import { DatabaseSync } from 'node:sqlite';

const fil = process.argv[2];
if (!fil) { console.error('Användning: node sim/sasong-efterarbete.mjs <databas>'); process.exit(2); }
const d = new DatabaseSync(fil);
const nu = d.prepare("SELECT strftime('%Y-%m-%d %H:%M', 'now', 'localtime') t").get().t;

d.exec('BEGIN');
// Fröets pass: en natt, inte en vinter.
const gamla = d.prepare("SELECT * FROM snopass WHERE status='pagar' AND julianday('now') - julianday(start) > 2").all();
for (const p of gamla) {
  const slut = d.prepare("SELECT strftime('%Y-%m-%d %H:%M', ?, '+9 hours') t").get(p.start).t;
  d.prepare("UPDATE snopass SET status='avslutat', slut=? WHERE id=?").run(slut, p.id);
  d.prepare('UPDATE matning SET snopass_id=NULL WHERE snopass_id=? AND tid > ?').run(p.id, slut);
}

let nya = 0, knutna = 0;
const fonster = d.prepare("SELECT * FROM snofonster WHERE status='planerat' AND till < ? ORDER BY fran").all(nu);
for (const f of fonster) {
  if (d.prepare('SELECT 1 FROM snopass WHERE date(start)=date(?)').get(f.fran)) continue;
  const ansvarig = f.av_id ?? d.prepare("SELECT id FROM medlem WHERE roll='anlaggningsansvarig' AND aktiv=1 ORDER BY id LIMIT 1").get()?.id;
  const { lastInsertRowid: id } = d.prepare(
    "INSERT INTO snopass (start, slut, ansvarig_id, status, anteckning, skapad) VALUES (?, ?, ?, 'avslutat', ?, ?)"
  ).run(f.fran, f.till, ansvarig, f.anteckning || 'Snöläggning enligt plan.', f.fran);
  nya++;
  // Nattens mätningar, och morgonrondens strax efter.
  knutna += d.prepare(
    "UPDATE matning SET snopass_id=? WHERE snopass_id IS NULL AND tid >= ? AND tid <= strftime('%Y-%m-%d %H:%M', ?, '+4 hours')"
  ).run(id, f.fran, f.till).changes;
}

// Hyror som blivit liggande. Simuleringen lämnade tillbaka för få, så efter
// säsongen stod tjugosex avtal som försenade i upp till åttiosju dagar.
// Allt utom de senaste dagarnas tas emot, dagen efter att det skulle varit
// tillbaka – två, tre försenade är en vardag, tjugosex är ett fel i datan.
d.prepare(
  `UPDATE hyresrad SET aterlamnad=1 WHERE avtal_id IN (
     SELECT id FROM hyresavtal WHERE status IN ('ute','forsenad')
        AND julianday('now') - julianday(coalesce(retur_senast, utlamnad_tid)) > 3)`
).run();
const hyror = d.prepare(
  `UPDATE hyresavtal SET status='aterlamnad',
          retur_tid=strftime('%Y-%m-%d %H:%M:%S', coalesce(retur_senast, utlamnad_tid), '+1 day', '+10 hours')
    WHERE status IN ('ute','forsenad')
      AND julianday('now') - julianday(coalesce(retur_senast, utlamnad_tid)) > 3`
).run().changes;
// Nattens körning mot riktig klocka räknade datum nittio dagar fel (rättat
// i sim/kor.mjs). Det som hamnade i framtiden flyttas till dagen det skrevs.
const fram1 = d.prepare(
  `UPDATE snopass SET start = date(skapad) || substr(start, 11)
    WHERE julianday(start) - julianday(skapad) > 2`
).run().changes;
const fram2 = d.prepare(
  `UPDATE driftpost SET tid = date(skapad) || substr(tid, 11)
    WHERE julianday(tid) - julianday(skapad) > 2`
).run().changes;
console.log(`framtidsdaterat rättat: ${fram1} snöpass, ${fram2} journalrader`);
d.exec('COMMIT');
console.log(`hyror mottagna i efterhand: ${hyror}`);
console.log(`avslutade gamla pass: ${gamla.length} · nya pass: ${nya} · mätningar knutna: ${knutna}`);
console.log('snöpass nu:', d.prepare('SELECT status, count(*) n FROM snopass GROUP BY status').all().map((r) => `${r.status} ${r.n}`).join(', '));
