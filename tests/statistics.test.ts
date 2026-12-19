import { test } from "node:test";
import { catalog } from "../src/mcp/tools";
import type { Connections } from "../src/runtime/connections";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture, store } from "./support";
import type { Store } from "../src/runtime/db";
import { recordVisit, statistics } from "../src/runtime/statistics";
import { backupOperation } from "../src/runtime/backup";
import { random, seal } from "../src/runtime/security";
const ok = () => {};
function collecting(db: Store, enabled: boolean) {
  const { file, revision } = db.config();
  if (enabled) delete file.links[0].statistics;
  else file.links[0].statistics = false;
  db.save(file, revision, "owner", "statistics_setting");
}
test("optional collection, bounded visit identity, day boundaries and stable link identity", (t) => {
  const a = Date.parse("2026-03-28T22:30Z"),
    b = Date.parse("2026-03-28T23:10Z");
  t.mock.timers.enable({ apis: ["Date"], now: a });
  const { db, id } = fixture();
  assert.equal(statistics(db, "7").measured, true);
  const visit = crypto.randomUUID();
  const zone = () => db.config().file.host.profile.zone;
  recordVisit(db, id, visit, false, zone(), Date.now());
  t.mock.timers.tick(b - a);
  const { file, revision } = db.config();
  file.host.profile.zone = "Europe/Rome";
  file.links[0].config.slug = "renamed";
  file.links[0].config.text.en.title = "Renamed";
  const duplicate = structuredClone(file.links[0]);
  duplicate.id = crypto.randomUUID();
  duplicate.config.slug = "copy";
  file.links.push(duplicate);
  db.save(file, revision, "owner", "edit");
  recordVisit(db, id, visit, true, zone(), Date.now());
  recordVisit(db, id, visit, true, zone(), Date.now());
  recordVisit(db, id, visit, false, zone(), Date.now());
  let report = statistics(db, "7", id);
  assert.deepEqual(
    report.windows.map((w) => w.zone),
    ["Europe/Rome", "UTC"],
  );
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
  t.mock.timers.tick(86400000);
  recordVisit(db, id, visit, false, zone(), Date.now());
  assert.equal(db.rows("SELECT * FROM stat_visits").length, 1);
  assert.equal(statistics(db, "all", id).links[0].visits, 2);
  collecting(db, false);
  assert.equal(db.rows("SELECT * FROM stat_visits").length, 0);
  assert.ok(statistics(db, "all", id).windows[0].end);
  collecting(db, true);
  report = statistics(db, "all", id);
  assert.equal(report.links[0].enabled, true);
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
      assert.deepEqual(statistics(other, "all", id).links, [
        { ...report(), enabled: false },
      ]);
      assert.equal(other.rows("SELECT * FROM stat_visits").length, 0);
    },
  );

test("pre-enablement snapshots, disabled intervals, unknown origins and non-cohort conversion", async (t) => {
  const { db, id, input, ledger } = fixture(":memory:", false);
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

test("deduplication capacity allows a missing step and frees expired entries", (t) => {
  const { db, id } = fixture();
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  collecting(db, true);
  db.run(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<4096) INSERT INTO stat_visits SELECT ?,cast(i as text),1,? FROM n",
    id,
    now + 1000,
  );
  const live = () =>
    db.one<{ live: number }>("SELECT live FROM stat_capacity WHERE id=1")!.live;
  assert.equal(live(), 4096);
  const queryPlan = db.rows<{ detail: string }>(
    "EXPLAIN QUERY PLAN SELECT 1 FROM stat_capacity WHERE id=1 AND live>=4096",
  );
  assert.match(queryPlan[0].detail, /INTEGER PRIMARY KEY/);
  recordVisit(db, id, "new", false, "UTC", now);
  assert.equal(statistics(db, "all", id).links[0].visits, 0);
  recordVisit(db, id, "1", true, "UTC", now);
  assert.equal(statistics(db, "all", id).links[0].details, 1);
  assert.equal(live(), 4096);
  t.mock.timers.tick(1001);
  recordVisit(db, id, "new", false, "UTC", Date.now());
  assert.equal(live(), 1);
  assert.equal(statistics(db, "all", id).links[0].visits, 1);
  collecting(db, false);
  assert.equal(live(), 0);
});
for (const [earlier, later, expected] of [
  ["Pacific/Honolulu", "Pacific/Kiritimati", false],
  ["Pacific/Kiritimati", "Pacific/Honolulu", true],
] as const)
  test(
    "empty historical window retains the original host date in " + earlier,
    (t) => {
      const time = Date.parse("2026-12-10T09:00:00Z");
      t.mock.timers.enable({ apis: ["Date"], now: time });
      const { db, id } = fixture(":memory:", false);
      const changeZone = (zone: string) => {
        const { file, revision } = db.config();
        file.host.profile.zone = zone;
        db.save(file, revision, "owner", "zone");
      };
      changeZone(earlier);
      collecting(db, true);
      t.mock.timers.tick(30 * 60000);
      collecting(db, false);
      changeZone(later);
      // Both queried ranges begin on December 10 in the new host timezone.
      const final = Date.parse(
        later === "Pacific/Honolulu"
          ? "2026-12-16T17:00:00Z"
          : "2026-12-16T01:00:00Z",
      );
      t.mock.timers.tick(final - Date.now());
      const report = statistics(db, "7", id);
      assert.equal(report.from, "2026-12-10");
      assert.equal(report.measured, expected);
      assert.equal(report.links[0].visits, expected ? 0 : null);
    },
  );
test("a rollback-era legacy export retains the ledger but cannot establish a measured period", async () => {
  const { db, id, ledger, input } = fixture();
  collecting(db, true);
  await ledger.submit(input(), "guest", "session", ok);
  recordVisit(db, id, crypto.randomUUID(), false, "UTC", Date.now());
  collecting(db, false);
  const legacyTables = [
    "config",
    "shares",
    "destinations",
    "bookings",
    "holds",
    "ops",
    "conference",
    "requests",
    "audit",
  ];
  const snapshot = Object.fromEntries(
    legacyTables.map((t) => [t, db.rows("SELECT * FROM " + t)]),
  );
  const env = {
    PUBLIC_ORIGIN: ledger.origin,
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
  };
  const envelope = await seal(env.CREDENTIAL_KEY, "overlap-backup-v1", {
    version: 1,
    origin: env.PUBLIC_ORIGIN,
    at: Date.now(),
    snapshot,
  });
  const other = store();
  await backupOperation(
    other,
    env,
    "/admin/restore",
    { envelope, confirmIsolation: true },
    ok,
  );
  const report = statistics(other, "all", id);
  assert.equal(report.links[0].active, 1);
  assert.equal(report.measured, false);
  assert.equal(report.links[0].confirmations, null);
  assert.deepEqual(report.days, []);
});

test("all measured time includes a historical local date ahead of the current host date", (t) => {
  const { db, id } = fixture();
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-10T12:00Z"),
  });
  const setZone = (zone: string) => {
    const { file, revision } = db.config();
    file.host.profile.zone = zone;
    delete file.links[0].statistics;
    db.save(file, revision, "owner", "edit");
  };
  setZone("Pacific/Kiritimati");
  recordVisit(
    db,
    id,
    crypto.randomUUID(),
    false,
    db.config().file.host.profile.zone,
    Date.now(),
  );
  t.mock.timers.tick(1000);
  setZone("Pacific/Honolulu");
  const all = statistics(db, "all", id);
  assert.equal(all.from, null);
  assert.equal(all.until, null);
  assert.deepEqual(
    all.days.map((d) => [d.day, d.visits]),
    [["2026-12-11", 1]],
  );
  assert.equal(all.links[0].visits, 1);
  const recent = statistics(db, "7", id);
  assert.equal(recent.until, "2026-12-10");
  assert.equal(recent.from, "2026-12-04");
  assert.equal(recent.links[0].visits, 0);
  assert.deepEqual(recent.days, []);
  assert.match(
    db
      .rows<{ detail: string }>(
        "EXPLAIN QUERY PLAN SELECT generation FROM stat_windows WHERE link=? AND end IS NULL",
        id,
      )
      .map((r) => r.detail)
      .join(" "),
    /stat_open_window/,
  );
});

test("upgrading a populated released ledger starts independent windows once across restarts", async (t) => {
  const at = Date.parse("2026-07-01T10:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: at - 86400000 });
  const dir = mkdtempSync(join(tmpdir(), "overlap-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "host.db");
  const { db: seed, id, ledger, input } = fixture(path);
  const oldBooking = await ledger.submit(input(), "guest", "session", ok);
  assert.equal(oldBooking.phase, "done");
  const { file } = seed.config();
  const other = crypto.randomUUID();
  file.links.push({
    id: other,
    config: { ...structuredClone(file.links[0].config), slug: "another" },
  });
  // Recreate the released schema on disk, keeping a verified booking and its operation.
  seed.run("UPDATE config SET body=?", JSON.stringify(file));
  seed.run(`DROP TABLE stat_windows; DROP TABLE stat_days; DROP TABLE stat_visits;
    DROP TABLE stat_capacity; DROP TABLE booking_revisions;
    DROP INDEX stat_active; DROP INDEX verified_create; DROP INDEX stat_confirmation_day; DROP INDEX stat_cancellation_day;
    ALTER TABLE bookings DROP COLUMN stat_owner; ALTER TABLE bookings DROP COLUMN stat_confirmed;
    ALTER TABLE bookings DROP COLUMN stat_cancelled; ALTER TABLE ops DROP COLUMN stat_owner;`);
  t.mock.timers.tick(86400000);
  let db = store(path);
  for (const key of [id, other])
    assert.equal(statistics(db, "all", key).firstMeasuredAt, at);
  assert.deepEqual(
    {
      ...db.one<Record<string, number | string | null>>(
        "SELECT stat_owner,stat_confirmed,stat_cancelled FROM bookings WHERE id=?",
        oldBooking.id,
      ),
    },
    { stat_owner: 0, stat_confirmed: null, stat_cancelled: null },
  );
  assert.equal(
    db.one<{ stat_owner: number }>(
      "SELECT stat_owner FROM ops WHERE id=?",
      oldBooking.operation,
    )?.stat_owner,
    0,
  );
  const oldGeneration = db.measurementGeneration(id);
  const otherGeneration = db.measurementGeneration(other);
  t.mock.timers.tick(1000);
  collecting(db, false);
  db = store(path);
  assert.equal(db.measurementGeneration(id), undefined);
  assert.equal(db.measurementGeneration(other), otherGeneration);
  assert.equal(statistics(db, "all", id).links[0].active, 1);
  assert.equal(statistics(db, "all", id).links[0].confirmations, 0);
  t.mock.timers.tick(8 * 86400000);
  const rows = statistics(db, "7").links;
  assert.equal(rows.find((l) => l.id === id)!.visits, null);
  assert.equal(rows.find((l) => l.id === other)!.visits, 0);
  collecting(db, true);
  db = store(path);
  assert.notEqual(db.measurementGeneration(id), oldGeneration);
  assert.equal(statistics(db, "all", id).windows.length, 2);
  assert.equal(statistics(db, "all", other).windows.length, 1);
});

test("statistics edits preserve guest slot revisions across selection, submission and calendar preflight", async () => {
  const { db, id, ledger, provider, input } = fixture();
  const initial = db.config();
  const other = crypto.randomUUID();
  initial.file.links.push({
    id: other,
    config: { ...structuredClone(initial.file.links[0].config), slug: "other" },
  });
  db.save(initial.file, initial.revision, "owner", "create_link");
  const selected = { ...input(), link: other };
  const getSlots = () =>
    ledger.available(other, [selected.start!, selected.start! + 1]);
  provider.beforeBusy = async () => collecting(db, false);
  const slots = await getSlots();
  assert.ok(slots.slots.includes(selected.start!));
  assert.equal(slots.revision, selected.revision);
  assert.throws(
    () => db.save(db.config().file, selected.revision, "owner", "file_apply"),
    /stale_revision/,
  );
  provider.beforeBusy = async () => {
    const { file, revision } = db.config();
    delete file.links.find((l) => l.id === id)!.statistics;
    db.save(file, revision, "owner", "file_apply");
  };
  const booking = await ledger.submit(selected, "guest", "status", ok);
  assert.equal(booking.phase, "done");
  assert.equal(provider.writes, 1);
  assert.equal(db.config().bookingRevision, selected.revision);
  const { file, revision } = db.config();
  file.host.paused = true;
  file.links[0].statistics = false;
  db.save(file, revision, "owner", "file_apply");
  assert.equal(db.config().bookingRevision, revision + 1);
  await assert.rejects(
    ledger.submit(
      { ...selected, request: crypto.randomUUID() },
      "guest",
      "status",
      ok,
    ),
    /stale_revision/,
  );
});

test("verified booking and cancellation respect each link's collection setting", async () => {
  const { db, id, ledger, input } = fixture();
  const { file, revision } = db.config();
  const other = crypto.randomUUID();
  file.links.push({
    id: other,
    config: { ...structuredClone(file.links[0].config), slug: "another" },
  });
  db.save(file, revision, "owner", "add");
  collecting(db, false);
  for (const [link, offset] of [
    [id, 0],
    [other, 90],
  ] as const) {
    const booking = await ledger.submit(
      { ...input(offset), link },
      "guest",
      "session",
      ok,
    );
    assert.equal(booking.phase, "done");
    assert.equal(statistics(db, "all", link).links[0].active, 1);
    await ledger.submit(
      {
        kind: "cancel",
        request: crypto.randomUUID(),
        booking: booking.id,
        version: ledger.booking(booking.id)!.version,
        link,
        revision: db.config().revision,
        confirmed: true,
      },
      "guest",
      "session",
      ok,
    );
    const row = statistics(db, "all", link).links[0];
    assert.deepEqual(
      [row.confirmations, row.cancellations, row.active],
      link === id ? [0, 0, 0] : [1, 1, 0],
    );
  }
});

test("paused recovery on the statistics-aware ledger preserves a verified cancellation", async () => {
  const { db, id, ledger, input } = fixture();
  const booking = await ledger.submit(input(), "guest", "status", ok);
  const { file, revision } = db.config();
  file.host.paused = true;
  db.save(file, revision, "owner", "pause");
  const frozen = ledger.booking(booking.id)!;
  await ledger.submit(
    {
      kind: "cancel",
      booking: booking.id,
      version: frozen.version,
      link: id,
      revision: db.config().revision,
      request: crypto.randomUUID(),
      confirmed: true,
    },
    "guest",
    "status",
    ok,
  );
  db.migrate();
  const report = statistics(db, "all", id);
  assert.equal(report.windows.length, 1);
  assert.equal(report.links[0].cancellations, 1);
  assert.equal(report.links[0].active, 0);
});

test("MCP availability returns the owner revision after a statistics edit", async () => {
  const { db, ledger, input, id } = fixture();
  const prior = db.config();
  const other = crypto.randomUUID();
  prior.file.links.push({
    id: other,
    config: { ...structuredClone(prior.file.links[0].config), slug: "other" },
  });
  db.save(prior.file, prior.revision, "owner", "create_link");
  const owner = { id: "owner", canReadLinks: () => true, allow: () => {} };
  const agent = {
    id: "agent",
    canReadLinks: () => false,
    allow: (scope: string) => {
      assert.ok(["availability:read", "availability:write"].includes(scope));
    },
  };
  const ownerTools = catalog(
    db,
    {} as Connections,
    ledger,
    owner,
    "https://example.invalid",
  );
  const tools = catalog(
    db,
    {} as Connections,
    ledger,
    agent,
    "https://example.invalid",
  );
  await ownerTools.set_statistics_collection.call({
    id: other,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    enabled: false,
  });
  const start = input().start!;
  const result = (await tools.get_availability.call({
    id,
    from: start,
    to: start + 3600000,
  })) as { revision: number };
  assert.equal(result.revision, db.config().revision);
  const edit = {
    id,
    revision: result.revision,
    request: crypto.randomUUID(),
    override: { from: "2027-07-01", through: "2027-07-01", windows: [] },
  };
  await tools.set_availability_override.call(edit);
  await assert.rejects(
    tools.set_availability_override.call({
      ...edit,
      request: crypto.randomUUID(),
    }),
    /stale_revision/,
  );
});
