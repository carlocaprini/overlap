import { defaultLink } from "../src/domain/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, store, Mock } from "./support";
import { random } from "../src/runtime/security";
import { backupOperation } from "../src/runtime/backup";
import { Ledger } from "../src/runtime/bookings";
const ok = () => {};
test("restore preserves uncertain holds in isolation without restoring access, PII or forgotten writes", async () => {
  const { db, provider, ledger, input } = fixture(),
    env = {
      CAPABILITY_KEY: ledger.key,
      CREDENTIAL_KEY: random(),
      PUBLIC_ORIGIN: ledger.origin,
    };
  provider.uncertain = true;
  const m = input(),
    pending = await ledger.submit(m, "draft", "status", ok);
  db.run("INSERT INTO conference VALUES(?, 'pending', 2, 300)", pending.id);
  db.run(
    "INSERT INTO requests VALUES('example-request','owner','fingerprint','{}')",
  );
  const { envelope } = await backupOperation(db, env, "/admin/backup", {}, ok);
  assert.ok(envelope && !envelope.includes("example.invalid"));
  const dest = store();
  const used = store();
  used.run(
    "INSERT INTO tokens VALUES('existing','Existing','hash','[]',1,1,0,NULL)",
  );
  await assert.rejects(
    backupOperation(
      used,
      env,
      "/admin/restore",
      { envelope, confirmIsolation: true },
      ok,
    ),
    /restore_requires_empty/,
  );
  assert.equal(
    used.one<{ revoked: number }>("SELECT revoked FROM tokens")!.revoked,
    0,
  );
  const result = await backupOperation(
    dest,
    env,
    "/admin/restore",
    { envelope, confirmIsolation: true },
    ok,
  );
  assert.ok(result.quarantined);
  assert.deepEqual(
    dest
      .rows<Record<string, string>>(
        "SELECT actor,resource,outcome,correlation FROM audit WHERE action='restore'",
      )
      .map((row) => Object.values(row)),
    [["owner", "configuration", "success", String(dest.config().revision)]],
  );
  assert.deepEqual(
    dest.rows("SELECT * FROM audit WHERE action<>'restore' ORDER BY id"),
    db.rows("SELECT * FROM audit ORDER BY id"),
  );
  assert.deepEqual(
    dest.rows("SELECT * FROM conference"),
    db.rows("SELECT * FROM conference"),
  );
  assert.deepEqual(
    dest.rows("SELECT * FROM requests"),
    db.rows("SELECT * FROM requests"),
  );
  assert.equal(dest.config().file.host.paused, true);
  assert.equal(dest.rows("SELECT * FROM holds").length, 1);
  assert.equal(dest.rows("SELECT * FROM tokens").length, 0);
  const isolated = new Ledger(
    dest,
    ledger.key,
    ledger.origin,
    async () => new Mock(),
    async () => {},
  );
  assert.equal(isolated.operation(pending.operation)?.phase, "review");
  assert.equal(isolated.booking(pending.id)?.manage, "");
  assert.equal(isolated.booking(pending.id)?.guest, "{}");
  await assert.rejects(
    isolated.submit(m, "draft", "status", ok),
    /restore_quarantine/,
  );
  assert.throws(
    () =>
      dest.save(dest.config().file, dest.config().revision, "owner", "edit"),
    /restore_quarantine/,
  );
  await assert.rejects(
    backupOperation(
      db,
      env,
      "/admin/restore",
      { envelope, confirmIsolation: true },
      ok,
    ),
    /restore_requires_empty/,
  );
  await assert.rejects(
    backupOperation(
      store(),
      { ...env, CREDENTIAL_KEY: random() },
      "/admin/restore",
      { envelope, confirmIsolation: true },
      ok,
    ),
  );
});
test("repair operates on original event, independent of unrelated busy reads", async () => {
  const { db, ledger, provider, input } = fixture();
  const r = await ledger.submit(input(), "g", "draft", ok),
    b = ledger.booking(r.id)!;
  provider.beforeBusy = async () => {
    throw Error("unavailable");
  };
  const { file, revision } = db.config();
  file.host.paused = true;
  db.save(file, revision, "owner", "pause");
  const repair = await ledger.submit(
    {
      kind: "repair",
      booking: b.id,
      link: b.link,
      version: b.version,
      request: crypto.randomUUID(),
      revision,
      confirmed: true,
    },
    "owner",
    "",
    ok,
  );
  assert.equal(repair.phase, "done");
  assert.equal(provider.events.size, 1);
  assert.equal(ledger.booking(b.id)?.state, "confirmed");
  await ledger.pollConference(b.id);
  const e = provider.events.get(b.event)!;
  e.meet = "https://meet.google.com/aaa-bbbb-ccc";
  await ledger.pollConference(b.id);
  assert.equal(ledger.booking(b.id)?.meet, e.meet);
});
test("an observed wrong attendee or interval never confirms an ambiguous insert", async () => {
  const { ledger, provider, input, db } = fixture();
  provider.afterWrite = async () => {
    for (const e of provider.events.values()) e.end += 60000;
  };
  const r = await ledger.submit(input(), "g", "draft", ok);
  assert.equal(r.phase, "intent");
  assert.equal(ledger.booking(r.id)?.state, "pending");
  for (const e of provider.events.values()) {
    e.end -= 60000;
    e.email = "different@example.invalid";
  }
  await ledger.execute(r.operation);
  assert.equal(ledger.operation(r.operation)?.phase, "intent");
  assert.equal(db.rows("SELECT * FROM holds").length, 1);
});

test("multipart encrypted archive restores a consistent ledger beyond 10,000 rows, with original calendar identities", async () => {
  const { archivePart } = await import("../src/runtime/archive");
  const { db, ledger, provider, input } = fixture(),
    key = random();
  provider.uncertain = true;
  const pending = await ledger.submit(input(), "g", "s", ok);
  db.run(
    "INSERT INTO destinations VALUES('destination','fixture-account','old-calendar')",
  );
  db.run(
    "INSERT INTO destinations VALUES('latest','fixture-account','new-calendar')",
  );
  db.run(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10100) INSERT INTO requests SELECT 'r'||i,'actor','fp',json_object('text', printf('%0400d',i)) FROM n",
  );
  const measuredAt = Date.now() - 1000;
  db.run(
    "INSERT INTO stat_windows(link,start,zone,first_day,generation) VALUES('link',?,'UTC','2026-03-28',1)",
    measuredAt,
  );
  db.run("INSERT INTO stat_days VALUES('link','2026-03-28',2,1)");
  db.run(
    "INSERT INTO stat_visits VALUES('link','temporary',1,?)",
    Date.now() + 86400000,
  );
  const dest = store();
  const writtenBefore = db.one<{ n: number }>("SELECT total_changes() n")!.n;
  const exported = await archivePart(db, key, "export-start", {}, ok);
  assert.ok(
    db.one<{ n: number }>("SELECT total_changes() n")!.n - writtenBefore < 64,
  );
  const { manifest, pages } = exported as { manifest: string; pages: number };
  const part = (op: string, fields = {}) =>
    archivePart(dest, key, op, { manifest, ...fields }, ok);
  await part("import-start", { confirmIsolation: true });
  db.run("DELETE FROM requests WHERE id='r1'");
  db.run("UPDATE requests SET result='changed' WHERE id='r2'");
  db.run("INSERT INTO requests VALUES('after','actor','fp','after')");

  db.run("UPDATE stat_days SET visits=9 WHERE link='link'");
  for (let page = 0; page < pages; page++) {
    const { envelope } = (await archivePart(
      db,
      key,
      "export-page",
      { manifest, page },
      ok,
    )) as { envelope: string };
    if (page === 0) {
      await assert.rejects(part("import-page", { page: 1, envelope }));
      await assert.rejects(part("import-end"), /incomplete_archive/);
      assert.equal(dest.config().revision, 1);
    }
    await part("import-page", { page, envelope });
    if (page === 0) await part("import-page", { page, envelope });
  }
  await part("import-end");
  assert.deepEqual(
    Object.values(
      dest.one("SELECT visits,details FROM stat_days WHERE link='link'")!,
    ),
    [2, 1],
  );
  assert.ok(
    dest.one(
      "SELECT 1 FROM stat_windows WHERE start=? AND end IS NOT NULL",
      measuredAt,
    ),
  );
  assert.equal(dest.rows("SELECT * FROM stat_visits").length, 0);
  assert.ok(dest.one("SELECT 1 FROM requests WHERE id='r1'"));
  assert.ok(
    !dest.one("SELECT 1 FROM requests WHERE id='after' OR result='changed'"),
  );
  assert.equal(
    dest.one<{ n: number }>("SELECT count(*) n FROM requests")!.n,
    10100,
  );
  assert.equal(
    dest.one<{ calendar: string }>(
      "SELECT d.calendar FROM bookings b JOIN destinations d ON b.destination=d.id WHERE b.id=?",
      pending.id,
    )!.calendar,
    "old-calendar",
  );
  assert.ok(dest.one("SELECT 1 FROM holds WHERE booking=?", pending.id));
  assert.equal(
    dest.one<{ phase: string }>("SELECT phase FROM ops")!.phase,
    "review",
  );
  assert.equal(dest.rows("SELECT * FROM connections").length, 0);
  assert.throws(() => dest.writable(), /quarantine/);
});

test("isolated backup and archive quarantine physical booking details", async () => {
  const { db, ledger, input } = fixture();
  const env = {
    PUBLIC_ORIGIN: ledger.origin,
    CAPABILITY_KEY: ledger.key,
    CREDENTIAL_KEY: random(),
  };
  const { archivePart } = await import("../src/runtime/archive");
  const settings = db.config();
  settings.file.links[0].config.meeting = {
    method: "in_person",
    address: "Current Example Address",
    venue: undefined,
    instructions: undefined,
  };
  db.save(settings.file, settings.revision, "owner", "setup");
  const booking = await ledger.submit(input(), "guest", "status", ok);
  const changed = db.config();
  changed.file.links[0].config.meeting = {
    method: "in_person",
    address: "New Example Address",
    venue: undefined,
    instructions: undefined,
  };
  db.save(changed.file, changed.revision, "owner", "edit");
  const { envelope } = await backupOperation(db, env, "/admin/backup", {}, ok);
  const manifest = (await archivePart(
    db,
    env.CREDENTIAL_KEY,
    "export-start",
    {},
    ok,
  )) as { manifest: string; pages: number };
  const copies = [store(), store()];
  await backupOperation(
    copies[0],
    env,
    "/admin/restore",
    { envelope, confirmIsolation: true },
    ok,
  );
  const part = (action: string, fields = {}) =>
    archivePart(
      copies[1],
      env.CREDENTIAL_KEY,
      action,
      { manifest: manifest.manifest, ...fields },
      ok,
    );
  await part("import-start", { confirmIsolation: true });
  for (let page = 0; page < manifest.pages; page++) {
    const chunk = (await archivePart(
      db,
      env.CREDENTIAL_KEY,
      "export-page",
      { manifest: manifest.manifest, page },
      ok,
    )) as { envelope: string };
    await part("import-page", { page, envelope: chunk.envelope });
  }
  await part("import-end");
  for (const copy of copies) {
    assert.equal(
      copy.config().file.links[0].config.meeting.method,
      "in_person",
    );
    assert.equal(
      copy.one<{ guest: string }>(
        "SELECT guest FROM bookings WHERE id=?",
        booking.id,
      )?.guest,
      "{}",
    );
    assert.doesNotMatch(
      JSON.stringify(copy.rows("SELECT * FROM bookings")),
      /Current Example Address/,
    );
  }
});

test("restoring a prior snapshot unlinks guest replay data in both isolated formats", async () => {
  const { db, ledger, provider, input } = fixture();
  const env = {
    PUBLIC_ORIGIN: ledger.origin,
    CAPABILITY_KEY: ledger.key,
    CREDENTIAL_KEY: random(),
  };
  const { archivePart } = await import("../src/runtime/archive");
  const { unseal } = await import("../src/runtime/security");
  const settings = db.config();
  settings.file.links[0].config.meeting = {
    method: "google_meet",
    allowGuestOverride: true,
  };
  db.save(settings.file, settings.revision, "owner", "setup");
  const draft = random();
  provider.beforeBusy = async () => {
    throw Error("not available");
  };
  const failed = [
    await ledger.submit(input(), draft, draft, ok),
    await ledger.submit(input(), draft, draft, ok),
  ];
  provider.beforeBusy = undefined;
  provider.uncertain = true;
  const overridden = input();
  overridden.guest!.meetingUrl =
    "https://room.example.invalid/private-recovery";
  const uncertain = await ledger.submit(overridden, draft, draft, ok);
  // Restore a historical v1 file whose implicit meeting defaults exceed the
  // old byte budget if materialized. Keep every generated link within its limits.
  const legacy = db.config().file;
  while (legacy.links.length < 100)
    legacy.links.push({ id: crypto.randomUUID(), config: defaultLink() });
  const compact = () =>
    JSON.stringify(legacy, (key, value) =>
      key === "meeting" ? undefined : value,
    );
  let remaining = 95950 - Buffer.byteLength(compact());
  for (const { config } of legacy.links) {
    const length = Math.min(800, remaining);
    config.text.en.welcome = "A".repeat(length);
    remaining -= length;
  }
  assert.equal(Buffer.byteLength(compact()), 95950);
  db.run("UPDATE config SET body=?", compact());
  const previous = db.config();
  assert.deepEqual(
    db.save(previous.file, previous.revision, "owner", "preview", true).changes,
    [],
  );
  previous.file.links[1].config.note = true;
  assert.deepEqual(
    db.save(previous.file, previous.revision, "owner", "preview", true).changes,
    ["links." + previous.file.links[1].id],
  );
  const { envelope } = await backupOperation(db, env, "/admin/backup", {}, ok);
  const parts = (await archivePart(
    db,
    env.CREDENTIAL_KEY,
    "export-start",
    {},
    ok,
  )) as { manifest: string; pages: number };
  const snapshots = [store(), store()];
  await backupOperation(
    snapshots[0],
    env,
    "/admin/restore",
    { envelope, confirmIsolation: true },
    ok,
  );
  const part = (action: string, fields = {}) =>
    archivePart(
      snapshots[1],
      env.CREDENTIAL_KEY,
      action,
      { manifest: parts.manifest, ...fields },
      ok,
    );
  await part("import-start", { confirmIsolation: true });
  for (let page = 0; page < parts.pages; page++) {
    const chunk = (await archivePart(
      db,
      env.CREDENTIAL_KEY,
      "export-page",
      { manifest: parts.manifest, page },
      ok,
    )) as { envelope: string };
    await part("import-page", { page, envelope: chunk.envelope });
  }
  await part("import-end");
  for (const copy of snapshots) {
    assert.equal(copy.config().file.links.length, 100);
    assert.deepEqual(
      copy.config().file.links[0].config.meeting,
      defaultLink().meeting,
    );
    assert.ok(
      !JSON.stringify(copy.rows("SELECT * FROM bookings")).includes(
        "private-recovery",
      ),
    );
    const audit = copy.rows<{
      action: string;
      actor: string;
      resource: string;
      correlation: string;
    }>("SELECT * FROM audit ORDER BY id");
    assert.equal(audit.length, db.rows("SELECT id FROM audit").length + 1);
    const last = audit.at(-1)!;
    assert.deepEqual(
      [last.action, last.actor, last.resource, last.correlation],
      ["restore", "owner", "configuration", String(copy.config().revision)],
    );
    for (const result of [...failed, uncertain]) {
      const op = copy.one<{
        actor: string;
        fingerprint: string;
        phase: string;
      }>(
        "SELECT actor,fingerprint,phase FROM ops WHERE id=?",
        result.operation,
      )!;
      assert.deepEqual(
        [op.actor, op.fingerprint, op.phase],
        ["guest", "", result === uncertain ? "review" : "failed"],
      );
    }
    assert.ok(copy.one("SELECT 1 FROM holds WHERE booking=?", uncertain.id));
    const exported = await backupOperation(copy, env, "/admin/backup", {}, ok);
    const decoded = await unseal<{
      snapshot: { ops: { actor: string; fingerprint: string }[] };
    }>(env.CREDENTIAL_KEY, "overlap-backup-v2", exported.envelope!);
    assert.ok(
      decoded.snapshot.ops.every(
        (op) => op.actor === "guest" && op.fingerprint === "",
      ),
    );
  }
  assert.equal(ledger.operation(failed[0].operation)?.actor, draft);
});
test("expired guest replay tombstones are unlinked; active sessions and unresolved operations survive cleanup and export", async () => {
  const { db, ledger, provider, input } = fixture();
  const dead = "expired-session",
    live = "active-session";
  // A preflight rejection persists its outcome while releasing the provisional hold.
  provider.beforeBusy = async () => {
    throw Error("temporary");
  };
  const failed = async (actor: string) =>
    ledger.submit(input(), actor, actor, ok);
  const a = await failed(dead),
    b = await failed(dead),
    c = await failed(live);
  provider.beforeBusy = undefined;
  provider.uncertain = true;
  const pending = await failed(dead);
  assert.deepEqual(
    [a.phase, b.phase, c.phase, pending.phase],
    ["failed", "failed", "failed", "intent"],
  );
  const now = Date.now();
  db.run(
    "UPDATE bookings SET ended=? WHERE state='failed'",
    now - 100 * 86400000,
  );
  db.run(
    "INSERT INTO sessions VALUES(?,'draft','one','csrf','',?,?)",
    live,
    now + 60000,
    now + 60000,
  );
  db.run(
    "INSERT INTO sessions VALUES(?,'draft','two','csrf','',?,?)",
    dead,
    now,
    now,
  );
  ledger.sweepRetention(now);
  const env = {
    PUBLIC_ORIGIN: ledger.origin,
    CAPABILITY_KEY: ledger.key,
    CREDENTIAL_KEY: random(),
  };
  const { envelope } = (await backupOperation(
    db,
    env,
    "/admin/backup",
    {},
    ok,
  )) as { envelope: string };
  const { unseal } = await import("../src/runtime/security");
  const archive = await unseal<{
    snapshot: { ops: { id: string; actor: string; fingerprint: string }[] };
  }>(env.CREDENTIAL_KEY, "overlap-backup-v2", envelope);
  for (const row of [a, b]) {
    assert.equal(ledger.operation(row.operation)?.actor, "guest");
    assert.equal(ledger.operation(row.operation)?.fingerprint, "");
    const exported = archive.snapshot.ops.find((o) => o.id === row.operation)!;
    assert.deepEqual([exported.actor, exported.fingerprint], ["guest", ""]);
  }
  assert.equal(ledger.operation(c.operation)?.actor, live);
  assert.ok(ledger.operation(c.operation)?.fingerprint);
  assert.equal(ledger.operation(pending.operation)?.actor, dead);
  assert.ok(db.one("SELECT 1 FROM holds WHERE booking=?", pending.id));
});

test("both archive formats retain a used destination without retaining an unrelated shared directory entry", async () => {
  const { db, ledger, input } = fixture();
  const env = {
    PUBLIC_ORIGIN: ledger.origin,
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
  };
  const { Connections } = await import("../src/runtime/connections");
  const { archivePart } = await import("../src/runtime/archive");
  const { unseal } = await import("../src/runtime/security");
  const connections = new Connections(db, env);
  db.run("DELETE FROM connections");
  await connections.connect(
    "google",
    "account",
    { write: true, refresh: "sample" },
    [
      { id: "used-calendar", label: "Team", owner: true },
      { id: "unused@calendar.invalid", label: "Shared", owner: false },
    ],
    0,
    ok,
  );
  const { file, revision } = db.config();
  file.host.calendars = {
    destination: connections.list()[0].sources[0].id,
    google: [],
    icloud: [],
  };
  db.save(file, revision, "owner", "select");
  const booking = await ledger.submit(input(), "draft", "status", ok);
  assert.equal(booking.phase, "done");
  const b = ledger.booking(booking.id)!;
  await ledger.submit(
    {
      kind: "cancel",
      booking: b.id,
      link: b.link,
      version: b.version,
      request: crypto.randomUUID(),
      revision: db.config().revision,
      confirmed: true,
    },
    "owner",
    "",
    ok,
  );
  const cfg = db.config();
  cfg.file.host.calendars.destination = null;
  db.save(cfg.file, cfg.revision, "owner", "deselect");
  connections.disconnect("google", db.config().revision);
  assert.deepEqual(
    db
      .rows<{ calendar: string }>("SELECT calendar FROM destinations")
      .map((r) => r.calendar),
    ["used-calendar"],
  );
  const v1 = (await backupOperation(db, env, "/admin/backup", {}, ok)) as {
    envelope: string;
  };
  const plain = await unseal<{
    snapshot: { destinations: { calendar: string }[] };
  }>(env.CREDENTIAL_KEY, "overlap-backup-v2", v1.envelope);
  assert.deepEqual(
    plain.snapshot.destinations.map((x) => x.calendar),
    ["used-calendar"],
  );
  const start = (await archivePart(
    db,
    env.CREDENTIAL_KEY,
    "export-start",
    {},
    ok,
  )) as { manifest: string; pages: number };
  const manifest = await unseal<{ id: string }>(
    env.CREDENTIAL_KEY,
    "archive-manifest-v3",
    start.manifest,
  );
  const references = [];
  for (let page = 0; page < start.pages; page++) {
    const { envelope } = (await archivePart(
      db,
      env.CREDENTIAL_KEY,
      "export-page",
      { manifest: start.manifest, page },
      ok,
    )) as { envelope: string };
    const values = await unseal<{ body: string; category: string }[]>(
      env.CREDENTIAL_KEY,
      "archive-v3:" + manifest.id + ":" + page,
      envelope,
    );
    references.push(
      ...values
        .filter((r) => r.category === "destinations")
        .map((r) => JSON.parse(r.body).calendar),
    );
  }
  assert.deepEqual(references, ["used-calendar"]);
});
