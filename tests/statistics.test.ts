import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, store } from "./support";
import type { Store } from "../src/runtime/db";
import { recordVisit, statistics } from "../src/runtime/statistics";
import { backupOperation } from "../src/runtime/backup";
import { random } from "../src/runtime/security";
const ok = () => {};
function collecting(db: Store, enabled: boolean) {
  const { file, revision } = db.config();
  file.host.statistics = enabled;
  db.save(file, revision, "owner", "statistics_setting");
}
test("optional collection, bounded visit identity, day boundaries and stable link identity", () => {
  const { db, id } = fixture();
  assert.equal(statistics(db, "7").measured, false);
  collecting(db, true);
  const a = Date.parse("2026-03-28T22:30Z"),
    b = Date.parse("2026-03-28T23:10Z");
  const visit = crypto.randomUUID();
  recordVisit(db, id, visit, false, "Europe/Rome", a);
  recordVisit(db, id, visit, true, "Europe/Rome", b);
  recordVisit(db, id, visit, true, "Europe/Rome", b);
  recordVisit(db, id, visit, false, "Europe/Rome", b);
  const { file, revision } = db.config();
  file.host.profile.zone = "Europe/Rome";
  file.links[0].config.slug = "renamed";
  file.links[0].config.text.en.title = "Renamed";
  const duplicate = structuredClone(file.links[0]);
  duplicate.id = crypto.randomUUID();
  duplicate.config.slug = "copy";
  file.links.push(duplicate);
  db.save(file, revision, "owner", "edit");
  let report = statistics(db, "7", id, undefined, b);
  assert.deepEqual(
    report.days.map((d) => [d.day, d.visits, d.details]),
    [
      ["2026-03-29", 0, 1],
      ["2026-03-28", 1, 0],
    ],
  );
  assert.equal(report.days[0].visitToDetails, null);
  assert.equal(report.links[0].title, "Renamed");
  assert.equal(statistics(db, "all", duplicate.id).links[0].visits, 0);
  recordVisit(db, id, visit, false, "Europe/Rome", b + 86400000);
  assert.equal(db.rows("SELECT * FROM stat_visits").length, 1);
  assert.equal(statistics(db, "all", id).links[0].visits, 2);
  collecting(db, false);
  assert.equal(db.rows("SELECT * FROM stat_visits").length, 0);
  assert.ok(statistics(db, "all").windows[0].end);
  collecting(db, true);
  report = statistics(db, "all", id);
  assert.equal(report.enabled, true);
  assert.equal(report.links[0].visits, 2);
});
for (const excluded of [true, false])
  test(
    "reconciled lifecycle survives retries, redaction and backup; owner origin " +
      excluded,
    async () => {
      const { db, provider, ledger, input, id } = fixture();
      collecting(db, true);
      const report = () => statistics(db, "all", id).links[0];
      const m = input();
      provider.uncertain = true;
      const r = await ledger.submit(m, "draft", "session", ok, excluded);
      assert.equal(r.phase, "intent");
      assert.equal(report().confirmations, 0);
      assert.equal(report().active, 0);
      db.migrate();
      provider.uncertain = false;
      await provider.write(
        "create",
        await ledger.intent(
          ledger.booking(r.id)!,
          ledger.operation(r.operation)!,
        ),
      );
      await ledger.reconcile(r.operation);
      await ledger.reconcile(r.operation);
      assert.equal(
        (await ledger.submit(m, "draft", "session", ok, false)).phase,
        "done",
      );
      const counted = excluded ? 0 : 1;
      assert.equal(report().active, counted);
      assert.equal(report().confirmations, counted);
      const move = {
        kind: "move" as const,
        link: id,
        version: ledger.booking(r.id)!.version,
        booking: r.id,
        start: m.start! + 3600000,
        request: crypto.randomUUID(),
        revision: db.config().revision,
        confirmed: true as const,
      };
      await ledger.submit(move, "guest", "session", ok);
      assert.equal(report().confirmations, counted);
      const cancel = {
        ...move,
        kind: "cancel" as const,
        request: crypto.randomUUID(),
        version: ledger.booking(r.id)!.version,
      };
      provider.uncertain = true;
      const operation = await ledger.submit(cancel, "guest", "session", ok);
      assert.equal(report().active, counted);
      assert.equal(report().cancellations, 0);
      provider.uncertain = false;
      await provider.write(
        "cancel",
        await ledger.intent(
          ledger.booking(r.id)!,
          ledger.operation(operation.operation)!,
        ),
      );
      await ledger.reconcile(operation.operation);
      await ledger.execute(operation.operation);
      ledger.redact(r.id, "owner");
      assert.equal(report().active, 0);
      assert.equal(report().confirmations, counted);
      assert.equal(report().cancellations, counted);
      recordVisit(db, id, crypto.randomUUID(), false, "UTC", Date.now());
      const env = {
        PUBLIC_ORIGIN: ledger.origin,
        CREDENTIAL_KEY: random(),
        CAPABILITY_KEY: ledger.key,
      };
      const backup = await backupOperation(db, env, "/admin/backup", {}, ok);
      const other = store();
      await backupOperation(
        other,
        env,
        "/admin/restore",
        { envelope: backup.envelope, confirmIsolation: true },
        ok,
      );
      assert.deepEqual(statistics(other, "all", id).links, [report()]);
      assert.equal(other.rows("SELECT * FROM stat_visits").length, 0);
    },
  );

test("pre-enablement snapshots, disabled intervals, unknown origins and non-cohort conversion", async (t) => {
  const { db, id, input, ledger } = fixture();
  const first = await ledger.submit(input(), "guest", "session", ok);
  let row = statistics(db, "7", id).links[0];
  assert.equal(row.active, 1);
  assert.equal(row.confirmations, null);
  assert.equal(row.visits, null);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  collecting(db, true);
  recordVisit(db, id, crypto.randomUUID(), false, "UTC", now);
  await ledger.submit(input(90), "guest", "session", ok);
  await ledger.submit(input(180), "guest", "session", ok);
  row = statistics(db, "all", id).links[0];
  assert.equal(row.confirmations, 2);
  assert.equal(row.visitToConfirmation, 2);
  assert.equal(row.active, 3);
  t.mock.timers.tick(1000);
  collecting(db, false);
  t.mock.timers.tick(9 * 86400000);
  row = statistics(db, "7", id).links[0];
  assert.equal(row.visits, null);
  assert.equal(row.active, 3);
  const old = ledger.booking(first.id)!;
  await ledger.submit(
    {
      kind: "cancel",
      request: crypto.randomUUID(),
      booking: old.id,
      version: old.version,
      link: id,
      revision: db.config().revision,
      confirmed: true,
    },
    "guest",
    "session",
    ok,
  );
  assert.equal(statistics(db, "all", id).links[0].cancellations, 0);
  collecting(db, true);
  assert.equal(statistics(db, "all", id).windows.length, 2);
  assert.equal(statistics(db, "7", id).links[0].visits, 0);
  assert.equal(statistics(db, "all", id).links[0].active, 2);
});
test("migration resumes an older staged archive without inventing timestamps", () => {
  const db = store();
  db.run("CREATE TABLE incoming_config AS SELECT * FROM config");
  db.run(
    "CREATE TABLE incoming_bookings(id TEXT); CREATE TABLE incoming_ops(id TEXT)",
  );
  db.run("INSERT INTO incoming_bookings VALUES('legacy')");
  db.migrate();
  db.migrate();
  assert.deepEqual(
    Object.values(
      db.one(
        "SELECT stat_owner,stat_confirmed,stat_cancelled FROM incoming_bookings",
      )!,
    ),
    [0, null, null],
  );
  for (const name of ["incoming_stat_days", "incoming_stat_windows"])
    assert.deepEqual(db.rows("SELECT * FROM " + name), []);
});
