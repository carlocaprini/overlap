import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support";

function insertFocus(db: ReturnType<typeof fixture>["db"], start: number) {
  db.run(
    "INSERT INTO focus_blocks(id,version,state,start,duration,before,after,provider,account,calendar,source,event,title,objective,created) VALUES('focus',1,'confirmed',?,30,0,0,'google','synthetic','calendar','source','event','Focus','',?)",
    start,
    Date.now(),
  );
  db.run("INSERT INTO focus_holds VALUES('focus',?,30,0,0)", start);
}
function enableFocusConfig(db: ReturnType<typeof fixture>["db"]) {
  const file = db.config().file;
  file.host.calendars.google = ["destination"];
  file.host.focus.enabled = true;
  file.host.focus.destination = { provider: "google", id: "destination" };
  file.host.focus.weekly = Array.from({ length: 7 }, () => [[540, 720]]);
  db.run("UPDATE config SET body=?", JSON.stringify(file));
}

test("guest availability and atomic submission respect focus holds without consuming guest limits", async () => {
  const { db, provider, ledger, input, id } = fixture();
  const current = db.config();
  current.file.host.schedule.limits.dayCount = 1;
  db.save(current.file, current.revision, "owner", "configure");
  const first = input();
  insertFocus(db, first.start!);
  const timezoneChange = db.config();
  timezoneChange.file.host.profile.zone = "Europe/Rome";
  assert.throws(
    () =>
      db.save(
        timezoneChange.file,
        timezoneChange.revision,
        "owner",
        "configure",
      ),
    /timezone_dependencies/,
  );
  const slots = await ledger.available(id, [
    first.start!,
    first.start! + 120 * 60000,
  ]);
  assert.ok(!slots.slots.includes(first.start!));
  assert.ok(slots.slots.includes(first.start! + 30 * 60000));
  await assert.rejects(
    ledger.submit(
      { ...first, revision: db.config().revision },
      "owner",
      "synthetic",
      () => {},
    ),
    /slot_changed/,
  );
  assert.equal(provider.writes, 0);
  const second = input(30);
  const result = await ledger.submit(
    { ...second, revision: db.config().revision },
    "owner",
    "synthetic",
    () => {},
  );
  assert.equal(result.phase, "done");
  assert.equal(provider.writes, 1);
});

test("v3 migration preserves an uncertain guest operation and repeats safely", async () => {
  const { db, input, ledger, provider } = fixture();
  provider.uncertain = true;
  const result = await ledger.submit(input(), "owner", "synthetic", () => {});
  assert.equal(result.phase, "intent");
  const bookings = db.rows("SELECT * FROM bookings");
  const holds = db.rows("SELECT * FROM holds");
  const ops = db.rows("SELECT * FROM ops");
  const config = db.config().file;
  const { focus: _focus, ...host } = config.host;
  db.run(
    "UPDATE config SET body=?",
    JSON.stringify({ ...config, schemaVersion: 1, host }),
  );
  for (const table of [
    "focus_intents",
    "focus_ops",
    "focus_holds",
    "focus_blocks",
  ])
    db.run("DROP TABLE " + table);
  db.run("DELETE FROM migrations WHERE version=4");
  db.migrate();
  db.migrate();
  assert.deepEqual(db.rows("SELECT * FROM bookings"), bookings);
  assert.deepEqual(db.rows("SELECT * FROM holds"), holds);
  assert.deepEqual(db.rows("SELECT * FROM ops"), ops);
  assert.equal(db.config().file.schemaVersion, 2);
  assert.equal(db.config().file.host.focus.enabled, false);
  assert.equal(
    db.one<{ v: number }>("SELECT max(version) AS v FROM migrations")?.v,
    4,
  );
});

test("small backup retains uncertain focus holds in quarantine without private text", async () => {
  const { backupOperation } = await import("../src/runtime/backup");
  const { random } = await import("../src/runtime/security");
  const { store } = await import("./support");
  const { db, input, ledger } = fixture();
  const start = input().start!;
  insertFocus(db, start);
  enableFocusConfig(db);
  db.run(
    "UPDATE focus_blocks SET state='pending',title='Sensitive',objective='Private objective' WHERE id='focus'",
  );
  db.run(
    "INSERT INTO focus_ops(id,block,kind,actor,fingerprint,target,revision,phase,due) VALUES('operation','focus','create','owner','fingerprint',?,1,'intent',?)",
    start,
    Date.now(),
  );
  db.run(
    "INSERT INTO focus_intents VALUES('digest','fingerprint','focus','operation',NULL)",
  );
  const env = {
    CAPABILITY_KEY: ledger.key,
    CREDENTIAL_KEY: random(),
    PUBLIC_ORIGIN: ledger.origin,
  };
  const { envelope } = await backupOperation(
    db,
    env,
    "/admin/backup",
    {},
    () => {},
  );
  const restored = store();
  await backupOperation(
    restored,
    env,
    "/admin/restore",
    { envelope, confirmIsolation: true },
    () => {},
  );
  assert.ok(restored.one("SELECT 1 FROM focus_holds WHERE block='focus'"));
  assert.equal(restored.config().file.host.focus.enabled, false);
  assert.equal(restored.config().file.host.focus.destination, null);
  assert.deepEqual(
    Object.values(
      restored.one(
        "SELECT title,objective FROM focus_blocks WHERE id='focus'",
      )!,
    ),
    [null, null],
  );
  assert.equal(
    restored.one<{ phase: string }>(
      "SELECT phase FROM focus_ops WHERE id='operation'",
    )?.phase,
    "review",
  );
  assert.ok(restored.one("SELECT 1 FROM focus_intents WHERE digest='digest'"));
  assert.throws(() => restored.writable(), /restore_quarantine/);
});

test("paged archive preserves focus allocations and quarantines pending operations", async () => {
  const { archivePart } = await import("../src/runtime/archive");
  const { random } = await import("../src/runtime/security");
  const { store } = await import("./support");
  const { db, input } = fixture();
  const start = input().start!;
  insertFocus(db, start);
  enableFocusConfig(db);
  db.run(
    "UPDATE focus_blocks SET state='pending',title='Sensitive',objective='Private objective' WHERE id='focus'",
  );
  db.run(
    "INSERT INTO focus_ops(id,block,kind,actor,fingerprint,target,revision,phase,due) VALUES('operation','focus','create','owner','fingerprint',?,1,'intent',?)",
    start,
    Date.now(),
  );
  db.run(
    "INSERT INTO focus_intents VALUES('digest','fingerprint','focus','operation',NULL)",
  );
  const key = random(),
    ok = () => {};
  const exported = (await archivePart(db, key, "export-start", {}, ok)) as {
    manifest: string;
    pages: number;
  };
  const dest = store();
  await archivePart(
    dest,
    key,
    "import-start",
    { manifest: exported.manifest, confirmIsolation: true },
    ok,
  );
  for (let page = 0; page < exported.pages; page++) {
    const item = (await archivePart(
      db,
      key,
      "export-page",
      { manifest: exported.manifest, page },
      ok,
    )) as { envelope: string };
    await archivePart(
      dest,
      key,
      "import-page",
      { manifest: exported.manifest, page, envelope: item.envelope },
      ok,
    );
  }
  await archivePart(
    dest,
    key,
    "import-end",
    { manifest: exported.manifest },
    ok,
  );
  assert.ok(dest.one("SELECT 1 FROM focus_holds WHERE block='focus'"));
  assert.equal(dest.config().file.host.focus.enabled, false);
  assert.equal(dest.config().file.host.focus.destination, null);
  assert.equal(
    dest.one<{ phase: string }>(
      "SELECT phase FROM focus_ops WHERE id='operation'",
    )?.phase,
    "review",
  );
  assert.equal(
    dest.one<{ state: string }>(
      "SELECT state FROM focus_blocks WHERE id='focus'",
    )?.state,
    "needs_review",
  );
  assert.ok(dest.one("SELECT 1 FROM focus_intents WHERE digest='digest'"));
  assert.throws(() => dest.writable(), /restore_quarantine/);
});

test("legacy v2 paged archive upgrades v1 configuration without creating focus state", async () => {
  const { archivePart } = await import("../src/runtime/archive");
  const { random, seal } = await import("../src/runtime/security");
  const { store } = await import("./support");
  const { db } = fixture();
  const key = random(),
    ok = () => {};
  const tables = [
    "config",
    "destinations",
    "bookings",
    "holds",
    "ops",
    "conference",
    "requests",
    "audit",
    "stat_windows",
    "stat_days",
  ];
  const rows: { category: string; body: string }[] = [];
  for (const table of tables)
    for (const row of db.rows<Record<string, unknown>>(
      "SELECT * FROM " + table,
    )) {
      if (table === "config") {
        const config = JSON.parse(String(row.body));
        delete config.host.focus;
        config.schemaVersion = 1;
        row.body = JSON.stringify(config);
      }
      rows.push({ category: table, body: JSON.stringify(row) });
    }
  const manifest = {
    version: 2,
    id: crypto.randomUUID(),
    rows: rows.length,
    at: Date.now(),
  };
  const envelope = await seal(key, "archive-manifest-v2", manifest);
  const target = store();
  await archivePart(
    target,
    key,
    "import-start",
    { manifest: envelope, confirmIsolation: true },
    ok,
  );
  for (let page = 0; page < Math.ceil(rows.length / 32); page++) {
    const part = await seal(
      key,
      `archive-v2:${manifest.id}:${page}`,
      rows.slice(page * 32, (page + 1) * 32),
    );
    await archivePart(
      target,
      key,
      "import-page",
      { manifest: envelope, page, envelope: part },
      ok,
    );
  }
  await archivePart(target, key, "import-end", { manifest: envelope }, ok);
  assert.equal(target.config().file.schemaVersion, 2);
  assert.equal(target.config().file.host.focus.enabled, false);
  assert.equal(target.config().file.host.focus.destination, null);
  assert.equal(target.rows("SELECT * FROM focus_blocks").length, 0);
});

test("server configuration rejects legacy clobber and removal of required focus coverage", async () => {
  const { Connections } = await import("../src/runtime/connections");
  const { random } = await import("../src/runtime/security");
  const { db, input, ledger } = fixture();
  let current = db.config();
  current.file.host.calendars.google = ["destination"];
  db.save(current.file, current.revision, "owner", "select");
  current = db.config();
  current.file.host.focus.destination = {
    provider: "google",
    id: "destination",
  };
  current.file.host.focus.weekly = Array.from({ length: 7 }, () => [
    [540, 720],
  ]);
  current.file.host.focus.enabled = true;
  assert.throws(
    () => db.save(current.file, current.revision, "owner", "focus"),
    /focus_destination_unavailable/,
  );
  db.run(
    "UPDATE connections SET sources=?,health='reauth_required' WHERE provider='google'",
    JSON.stringify([
      {
        id: "destination",
        owner: true,
        available: true,
        external: "synthetic-calendar",
      },
    ]),
  );
  assert.throws(
    () => db.save(current.file, current.revision, "owner", "focus"),
    /focus_destination_unavailable/,
  );
  db.run("UPDATE connections SET health='verified' WHERE provider='google'");
  db.save(current.file, current.revision, "owner", "focus");
  current = db.config();
  const { focus: _focus, ...host } = current.file.host;
  assert.throws(
    () =>
      db.save(
        { ...current.file, schemaVersion: 1, host },
        current.revision,
        "owner",
        "old_client",
      ),
    /unsupported_schema/,
  );
  const noSelection = structuredClone(current.file);
  noSelection.host.calendars.google = [];
  assert.throws(
    () => db.save(noSelection, current.revision, "owner", "selection"),
    /focus_destination_not_selected/,
  );
  insertFocus(db, input().start!);
  db.run("UPDATE focus_blocks SET source='destination' WHERE id='focus'");
  const remove = structuredClone(current.file);
  remove.host.focus.enabled = false;
  remove.host.focus.destination = null;
  remove.host.calendars.google = [];
  assert.throws(
    () => db.save(remove, current.revision, "owner", "selection"),
    /focus_destination_in_use/,
  );
  const connections = new Connections(db, {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
    PUBLIC_ORIGIN: ledger.origin,
  });
  assert.throws(
    () => connections.disconnect("google", current.revision),
    /focus_destination_in_use/,
  );
});

test("iCloud focus authorization is owner-confirmed, selected and revision-bound", async () => {
  const { Connections } = await import("../src/runtime/connections");
  const { random } = await import("../src/runtime/security");
  const { store } = await import("./support");
  const db = store();
  const connections = new Connections(db, {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: random(),
    PUBLIC_ORIGIN: "http://127.0.0.1:8787",
    LOCAL_FIXTURES: "true",
  });
  await connections.connect(
    "icloud",
    "fixture",
    { password: "synthetic" },
    [{ id: "fixture", label: "Synthetic", owner: false }],
    0,
    () => {},
  );
  const source = connections.list().find((row) => row.provider === "icloud")!
    .sources[0];
  let current = db.config();
  const request = crypto.randomUUID();
  await assert.rejects(
    connections.authorizeIcloudFocus(
      source.id,
      current.revision,
      request,
      () => {},
    ),
    /focus_destination_not_selected/,
  );
  current.file.host.calendars.icloud = [source.id];
  db.save(current.file, current.revision, "owner", "selection");
  current = db.config();
  const directory = connections.row("icloud")!.sources;
  const malformed = JSON.parse(directory);
  malformed[0].available = "yes";
  db.run(
    "UPDATE connections SET sources=? WHERE provider='icloud'",
    JSON.stringify(malformed),
  );
  await assert.rejects(
    connections.authorizeIcloudFocus(
      source.id,
      current.revision,
      request,
      () => {},
    ),
    /focus_destination_unavailable/,
  );
  db.run("UPDATE connections SET sources=? WHERE provider='icloud'", directory);
  const result = await connections.authorizeIcloudFocus(
    source.id,
    current.revision,
    request,
    () => {},
  );
  assert.deepEqual(
    await connections.authorizeIcloudFocus(
      source.id,
      current.revision,
      request,
      () => {},
    ),
    result,
  );
  assert.equal(
    connections.list().find((row) => row.provider === "icloud")!.sources[0]
      .focusWritable,
    true,
  );
  const updated = db.config();
  updated.file.host.focus.destination = { provider: "icloud", id: source.id };
  updated.file.host.focus.weekly = Array.from({ length: 7 }, () => [
    [540, 720],
  ]);
  updated.file.host.focus.enabled = true;
  db.save(updated.file, updated.revision, "owner", "focus");
  await assert.rejects(
    connections.authorizeIcloudFocus(
      source.id,
      updated.revision,
      request,
      () => {},
    ),
    /request_conflict/,
  );
});

test("focus coverage fences delayed reads on synthetic and guest-destination paths", async () => {
  const { Connections } = await import("../src/runtime/connections");
  const { random } = await import("../src/runtime/security");
  for (const synthetic of [true, false]) {
    const { db, ledger, provider, input } = fixture();
    const connections = new Connections(db, {
      CREDENTIAL_KEY: random(),
      CAPABILITY_KEY: ledger.key,
      PUBLIC_ORIGIN: synthetic
        ? "http://127.0.0.1:8787"
        : "https://example.invalid",
      LOCAL_FIXTURES: synthetic ? "true" : undefined,
    });
    connections.mock = () => provider;
    connections.provider = async () => provider;
    for (const change of [
      "configuration",
      "failure",
      "google-generation",
      "icloud-generation",
    ] as const) {
      let release!: () => void;
      let entered!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      provider.beforeBusy = async () => {
        entered();
        await wait;
      };
      const start = input().start!;
      const reading = connections.focusBusy([start, start + 60000]);
      await started;
      if (change === "configuration") {
        const current = db.config();
        current.file.host.paused = !current.file.host.paused;
        db.save(current.file, current.revision, "owner", "pause");
      } else if (change === "failure")
        connections.health("google", "unavailable");
      else
        connections.advance(
          change === "google-generation" ? "google" : "icloud",
        );
      release();
      await assert.rejects(reading, /stale_revision/);
    }
  }
});

test("focus coverage includes protected historical guest destinations", async () => {
  const { Connections } = await import("../src/runtime/connections");
  const { random } = await import("../src/runtime/security");
  const { db, ledger, provider, input } = fixture();
  const result = await ledger.submit(input(), "owner", "synthetic", () => {});
  db.run("UPDATE bookings SET destination='historical' WHERE id=?", result.id);
  const connections = new Connections(db, {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
    PUBLIC_ORIGIN: "https://example.invalid",
  });
  const destinations: string[] = [];
  let coverageReads = 0;
  connections.provider = async (id, additional = []) => {
    coverageReads++;
    destinations.push(id, ...additional);
    return provider;
  };
  const start = input().start!;
  await connections.focusBusy([start, start + 60000]);
  assert.deepEqual(
    new Set(destinations),
    new Set(["destination", "historical"]),
  );
  assert.equal(coverageReads, 1);
  const current = db.config();
  current.file.host.calendars.destination = null;
  db.save(current.file, current.revision, "owner", "selection");
  await assert.rejects(
    connections.focusBusy([start, start + 60000]),
    /focus_destination_unavailable/,
  );
});

test("focus coverage rejects a historical destination added during a read", async () => {
  const { Connections } = await import("../src/runtime/connections");
  const { random } = await import("../src/runtime/security");
  const { db, ledger, provider, input } = fixture();
  const result = await ledger.submit(input(), "owner", "synthetic", () => {});
  db.run("UPDATE bookings SET destination='historical' WHERE id=?", result.id);
  const hold = db.one<{
    booking: string;
    link: string;
    start: number;
    duration: number;
    before: number;
    after: number;
  }>("SELECT * FROM holds WHERE booking=?", result.id)!;
  db.run("DELETE FROM holds WHERE booking=?", result.id);
  const connections = new Connections(db, {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
    PUBLIC_ORIGIN: "https://example.invalid",
  });
  connections.provider = async () => provider;
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  provider.beforeBusy = async () => {
    entered();
    await wait;
  };
  const reading = connections.verifyFocusCoverage(
    db.config().revision,
    () => {},
  );
  await started;
  db.run(
    "INSERT INTO holds VALUES(?,?,?,?,?,?)",
    hold.booking,
    hold.link,
    hold.start,
    hold.duration,
    hold.before,
    hold.after,
  );
  release();
  await assert.rejects(reading, /stale_revision/);
});

test("focus admission commits a shared hold and deduplicates actor requests and intent keys", async () => {
  const { FocusLedger } = await import("../src/runtime/focus");
  const { db, ledger, input, provider } = fixture();
  db.run(
    "UPDATE connections SET sources=?,health='verified' WHERE provider='google'",
    JSON.stringify([
      {
        id: "destination",
        owner: true,
        available: true,
        external: "synthetic-calendar",
      },
    ]),
  );
  let current = db.config();
  current.file.host.calendars.google = ["destination"];
  db.save(current.file, current.revision, "owner", "selection");
  db.run("UPDATE connections SET health='verified' WHERE provider='google'");
  current = db.config();
  current.file.host.focus.destination = {
    provider: "google",
    id: "destination",
  };
  current.file.host.focus.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
  current.file.host.focus.enabled = true;
  db.save(current.file, current.revision, "owner", "focus");
  const focus = new FocusLedger(db, ledger, async () => {});
  const start = input().start!;
  const request = {
    start,
    duration: 30 as const,
    revision: db.focusRevision(),
    request: crypto.randomUUID(),
    intentKey: "synthetic-intent",
  };
  const first = await focus.prepareCreate(request, "agent-a", () => {});
  assert.equal(first.replay, false);
  assert.ok(db.focusRevision() > request.revision);
  assert.equal(
    db.one<{ revision: number }>(
      "SELECT revision FROM focus_ops WHERE id=?",
      request.request,
    )?.revision,
    db.focusRevision(),
  );
  await assert.rejects(
    focus.prepareCreate(
      { ...request, request: crypto.randomUUID(), intentKey: "different" },
      "agent-a",
      () => {},
    ),
    /stale_revision/,
  );
  assert.equal(
    (await focus.prepareCreate(request, "agent-a", () => {})).id,
    first.id,
  );
  await assert.rejects(
    focus.prepareCreate(request, "agent-b", () => {}),
    /request_conflict/,
  );
  const alias = { ...request, request: crypto.randomUUID() };
  const another = await focus.prepareCreate(alias, "agent-b", () => {});
  assert.equal(another.id, first.id);
  assert.equal(another.replay, true);
  await assert.rejects(
    focus.prepareCreate(
      { ...alias, intentKey: "different", start: start + 3600000 },
      "agent-b",
      () => {},
    ),
    /request_conflict/,
  );
  await assert.rejects(
    focus.prepareCreate(alias, "agent-c", () => {}),
    /request_conflict/,
  );
  await assert.rejects(
    ledger.submit(
      { ...input(), request: alias.request, revision: db.config().revision },
      "owner",
      "synthetic",
      () => {},
    ),
    /request_conflict/,
  );
  await assert.rejects(
    focus.prepareCreate(
      { ...request, start: start + 60000, request: crypto.randomUUID() },
      "agent-b",
      () => {},
    ),
    /intent_conflict/,
  );
  await assert.rejects(
    ledger.submit(
      { ...input(), revision: db.config().revision },
      "owner",
      "synthetic",
      () => {},
    ),
    /slot_changed/,
  );
  assert.equal(provider.writes, 0);
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  assert.equal(
    db.one<{ phase: string }>(
      "SELECT phase FROM focus_ops WHERE id=?",
      request.request,
    )?.phase,
    "prepared",
  );
});

test("simultaneous focus and guest admission cannot allocate the same time", async () => {
  const { FocusLedger } = await import("../src/runtime/focus");
  const { db, ledger, input } = fixture();
  db.run(
    "UPDATE connections SET sources=?,health='verified' WHERE provider='google'",
    JSON.stringify([
      {
        id: "destination",
        owner: true,
        available: true,
        external: "synthetic-calendar",
      },
    ]),
  );
  let current = db.config();
  current.file.host.calendars.google = ["destination"];
  db.save(current.file, current.revision, "owner", "selection");
  db.run("UPDATE connections SET health='verified' WHERE provider='google'");
  current = db.config();
  current.file.host.focus.destination = {
    provider: "google",
    id: "destination",
  };
  current.file.host.focus.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
  current.file.host.focus.enabled = true;
  db.save(current.file, current.revision, "owner", "focus");
  const focus = new FocusLedger(db, ledger, async () => {}),
    guest = input();
  const requests: Promise<unknown>[] = Array.from({ length: 10 }, () =>
    focus.prepareCreate(
      {
        start: guest.start!,
        duration: 30,
        revision: db.focusRevision(),
        request: crypto.randomUUID(),
      },
      "agent",
      () => {},
    ),
  );
  requests.push(
    ledger.submit(
      { ...guest, revision: db.config().revision },
      "owner",
      "synthetic",
      () => {},
    ),
  );
  const results = await Promise.allSettled(requests);
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(
    db.rows("SELECT * FROM focus_holds").length +
      db.rows("SELECT * FROM holds").length,
    1,
  );
});

test("focus revision follows scheduling changes but not a same-health timestamp refresh", () => {
  const { db, input } = fixture();
  let revision = db.focusRevision();
  db.run(
    "UPDATE connections SET checked=? WHERE provider='google'",
    Date.now(),
  );
  assert.equal(db.focusRevision(), revision);
  db.run("UPDATE connections SET health='unavailable' WHERE provider='google'");
  assert.ok(db.focusRevision() > revision);
  revision = db.focusRevision();
  insertFocus(db, input().start!);
  assert.ok(db.focusRevision() > revision);
});

test("synthetic focus create confirms only after readback and recovers a lost response", async () => {
  const { FocusLedger } = await import("../src/runtime/focus");
  const { Connections } = await import("../src/runtime/connections");
  const { random, Fault } = await import("../src/runtime/security");
  const { ProviderThrottle } = await import("../src/providers/calendar");
  const { db, ledger, input, provider } = fixture();
  db.run(
    "UPDATE connections SET sources=?,health='verified' WHERE provider='google'",
    JSON.stringify([
      {
        id: "destination",
        owner: true,
        available: true,
        external: "synthetic-calendar",
      },
    ]),
  );
  let current = db.config();
  current.file.host.calendars.google = ["destination"];
  db.save(current.file, current.revision, "owner", "selection");
  db.run("UPDATE connections SET health='verified' WHERE provider='google'");
  current = db.config();
  current.file.host.focus.destination = {
    provider: "google",
    id: "destination",
  };
  current.file.host.focus.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
  current.file.host.focus.enabled = true;
  db.save(current.file, current.revision, "owner", "focus");
  const connections = new Connections(db, {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
    PUBLIC_ORIGIN: "http://127.0.0.1:8787",
    LOCAL_FIXTURES: "true",
  });
  connections.mock = () => provider;
  const focus = new FocusLedger(db, ledger, async () => {}, connections);
  const start = input().start!;
  const available = await focus.available(start, start + 3600000, 30);
  assert.ok(available.slots.some((slot) => slot.start === start));
  const original = connections.focusDriver.bind(connections);
  let lost = true,
    throttled = false;
  connections.focusDriver = async (intent) => {
    const driver = await original(intent);
    return {
      ...driver,
      write: async (kind, next, prior) => {
        await driver.write(kind, next, prior);
        if (lost) {
          lost = false;
          if (throttled) throw new ProviderThrottle(Date.now() + 60000);
          throw new Fault("write_uncertain", 503);
        }
      },
    };
  };
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  provider.beforeBusy = async () => {
    entered();
    await wait;
  };
  const command = {
    start,
    duration: 30 as const,
    revision: available.revision,
    request: crypto.randomUUID(),
  };
  const originalCreate = focus.create(command, "owner", () => {});
  await started;
  const replay = await focus.create(command, "owner", () => {});
  assert.equal(replay.operation.phase, "prepared");
  await focus.execute(command.request);
  assert.equal(focus.operation(command.request)?.phase, "prepared");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  provider.beforeBusy = undefined;
  release();
  const result = await originalCreate;
  assert.equal(result.block.state, "pending");
  assert.equal(result.operation.phase, "intent");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  await focus.execute(result.operation.id);
  const recovered = focus.viewOperation(result.operation.id);
  assert.equal(recovered.block.state, "confirmed");
  assert.equal(recovered.operation.phase, "done");
  assert.equal(db.rows("SELECT * FROM fixture_focus_events").length, 1);
  assert.equal(provider.writes, 0);
  lost = true;
  throttled = true;
  const pendingMove = await focus.change(
    "move",
    {
      id: recovered.block.id,
      start: start + 120 * 60000,
      version: recovered.block.version,
      revision: db.focusRevision(),
      request: crypto.randomUUID(),
    },
    "owner",
    () => {},
  );
  assert.equal(pendingMove.operation.phase, "intent");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 2);
  await focus.execute(pendingMove.operation.id);
  const moved = focus.viewOperation(pendingMove.operation.id);
  assert.equal(moved.block.state, "confirmed");
  assert.equal(moved.block.start, start + 120 * 60000);
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  const cancelled = await focus.change(
    "cancel",
    {
      id: moved.block.id,
      version: moved.block.version,
      revision: db.focusRevision(),
      request: crypto.randomUUID(),
      confirmed: true,
    },
    "owner",
    () => {},
  );
  assert.equal(cancelled.block.state, "cancelled");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 0);
  assert.equal(db.rows("SELECT * FROM fixture_focus_events").length, 0);
  const secondAvailability = await focus.available(start, start + 3600000, 30);
  const second = await focus.create(
    {
      start,
      duration: 30,
      revision: secondAvailability.revision,
      request: crypto.randomUUID(),
    },
    "owner",
    () => {},
  );
  assert.equal(second.block.state, "confirmed");
  lost = true;
  throttled = false;
  const uncertainCancel = await focus.change(
    "cancel",
    {
      id: second.block.id,
      version: second.block.version,
      revision: db.focusRevision(),
      request: crypto.randomUUID(),
      confirmed: true,
    },
    "owner",
    () => {},
  );
  assert.equal(uncertainCancel.operation.phase, "intent");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  await focus.execute(uncertainCancel.operation.id);
  assert.equal(
    focus.viewOperation(uncertainCancel.operation.id).operation.phase,
    "intent",
  );
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  db.run(
    "UPDATE focus_ops SET phase='review',error='write_uncertain' WHERE id=?",
    uncertainCancel.operation.id,
  );
  await assert.rejects(
    focus.reconcileDeleted(
      uncertainCancel.operation.id,
      second.block.version,
      db.focusRevision(),
      crypto.randomUUID(),
      () => {},
    ),
    /focus_write_uncertain/,
  );
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  // Once deletion is acknowledged and the recorded event is absent, a
  // confirmed owner action can release the protected allocation.
  db.run(
    "UPDATE focus_ops SET delete_ack=1 WHERE id=?",
    uncertainCancel.operation.id,
  );
  const revision = db.focusRevision(),
    request = crypto.randomUUID();
  const reconciliation = await focus.reconcileDeleted(
    uncertainCancel.operation.id,
    second.block.version,
    revision,
    request,
    () => {},
  );
  assert.equal(reconciliation.block.state, "cancelled");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 0);
  assert.equal(
    (
      await focus.reconcileDeleted(
        uncertainCancel.operation.id,
        second.block.version,
        revision,
        request,
        () => {},
      )
    ).block.state,
    "cancelled",
  );
  await assert.rejects(
    focus.reconcileDeleted(
      uncertainCancel.operation.id,
      second.block.version,
      revision + 1,
      request,
      () => {},
    ),
    /request_conflict/,
  );
  await assert.rejects(
    focus.reconcileDeleted(
      uncertainCancel.operation.id,
      second.block.version,
      revision,
      request,
      () => {
        throw new Error("revoked");
      },
    ),
    /revoked/,
  );
  const thirdAvailability = await focus.available(start, start + 3600000, 30);
  const third = await focus.create(
    {
      start,
      duration: 30,
      revision: thirdAvailability.revision,
      request: crypto.randomUUID(),
    },
    "owner",
    () => {},
  );
  db.run("DELETE FROM fixture_focus_events");
  const review = await focus.change(
    "cancel",
    {
      id: third.block.id,
      version: third.block.version,
      revision: db.focusRevision(),
      request: crypto.randomUUID(),
      confirmed: true,
    },
    "owner",
    () => {},
  );
  assert.equal(review.operation.phase, "review");
  await assert.rejects(
    focus.reconcileDeleted(
      review.operation.id,
      third.block.version,
      db.focusRevision(),
      crypto.randomUUID(),
      () => {},
    ),
    /focus_event_still_present/,
  );
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 1);
  connections.focusDriver = async (intent) => {
    const driver = await original(intent);
    return {
      ...driver,
      observe: async () => ({
        matches: false,
        cancelled: true,
        tombstone: true,
        etag: '"synthetic"',
        raw: {},
      }),
    };
  };
  const reconciled = await focus.reconcileDeleted(
    review.operation.id,
    third.block.version,
    db.focusRevision(),
    crypto.randomUUID(),
    () => {},
  );
  assert.equal(reconciled.block.state, "cancelled");
  assert.equal(db.rows("SELECT * FROM focus_holds").length, 0);
  connections.focusDriver = original;
  const fourthAvailability = await focus.available(start, start + 3600000, 30);
  const fourth = await focus.create(
    {
      start,
      duration: 30,
      revision: fourthAvailability.revision,
      request: crypto.randomUUID(),
    },
    "owner",
    () => {},
  );
  const event = db.one<{ id: string; body: string }>(
    "SELECT * FROM fixture_focus_events",
  )!;
  const external = JSON.parse(event.body);
  external.start = start + 180 * 60000;
  external.etag = '"external-v2"';
  db.run(
    "UPDATE fixture_focus_events SET body=? WHERE id=?",
    JSON.stringify(external),
    event.id,
  );
  const movedReview = await focus.change(
    "cancel",
    {
      id: fourth.block.id,
      version: fourth.block.version,
      revision: db.focusRevision(),
      request: crypto.randomUUID(),
      confirmed: true,
    },
    "owner",
    () => {},
  );
  assert.equal(movedReview.operation.phase, "review");
  let moveRevision = db.focusRevision();
  const inspection = await focus.inspectMoved(
    movedReview.operation.id,
    fourth.block.version,
    moveRevision,
    () => {},
  );
  assert.equal(inspection.start, external.start);
  const guest = await ledger.submit(input(180), "owner", "synthetic", () => {});
  moveRevision = db.focusRevision();
  await assert.rejects(
    focus.reconcileMoved(
      movedReview.operation.id,
      fourth.block.version,
      moveRevision,
      external.start,
      crypto.randomUUID(),
      () => {},
    ),
    /slot_changed/,
  );
  assert.equal(
    db.one<{ start: number }>(
      "SELECT start FROM focus_holds WHERE block=?",
      fourth.block.id,
    )?.start,
    start,
  );
  const guestHold = db.one<{
    booking: string;
    link: string;
    start: number;
    duration: number;
    before: number;
    after: number;
  }>("SELECT * FROM holds WHERE booking=?", guest.id)!;
  db.run("DELETE FROM holds WHERE booking=?", guest.id);
  moveRevision = db.focusRevision();
  let resumeCoverage!: () => void, coverageStarted!: () => void;
  const coverageGate = new Promise<void>((resolve) => {
    resumeCoverage = resolve;
  });
  const awaitingCoverage = new Promise<void>((resolve) => {
    coverageStarted = resolve;
  });
  provider.beforeBusy = async () => {
    coverageStarted();
    await coverageGate;
  };
  const racingRecovery = focus.reconcileMoved(
    movedReview.operation.id,
    fourth.block.version,
    moveRevision,
    external.start,
    crypto.randomUUID(),
    () => {},
  );
  await awaitingCoverage;
  db.run(
    "INSERT INTO holds VALUES(?,?,?,?,?,?)",
    guestHold.booking,
    guestHold.link,
    guestHold.start,
    guestHold.duration,
    guestHold.before,
    guestHold.after,
  );
  resumeCoverage();
  await assert.rejects(racingRecovery, /stale_revision/);
  provider.beforeBusy = undefined;
  assert.equal(
    db.one<{ start: number }>(
      "SELECT start FROM focus_holds WHERE block=?",
      fourth.block.id,
    )?.start,
    start,
  );
  db.run("DELETE FROM holds WHERE booking=?", guest.id);
  moveRevision = db.focusRevision();
  const moveRequest = crypto.randomUUID();
  const accepted = await focus.reconcileMoved(
    movedReview.operation.id,
    fourth.block.version,
    moveRevision,
    external.start,
    moveRequest,
    () => {},
  );
  assert.equal(accepted.block.state, "confirmed");
  assert.equal(accepted.block.start, external.start);
  assert.equal(accepted.operation.phase, "failed");
  assert.equal(
    db.one<{ start: number }>(
      "SELECT start FROM focus_holds WHERE block=?",
      fourth.block.id,
    )?.start,
    external.start,
  );
  assert.equal(
    (
      await focus.reconcileMoved(
        movedReview.operation.id,
        fourth.block.version,
        moveRevision,
        external.start,
        moveRequest,
        () => {},
      )
    ).block.start,
    external.start,
  );
  // The externally moved event can overlap the old protected interval.
  const overlappingStart = external.start + 15 * 60000;
  external.start = overlappingStart;
  external.etag = '"external-v3"';
  db.run(
    "UPDATE fixture_focus_events SET body=? WHERE id=?",
    JSON.stringify(external),
    event.id,
  );
  const overlapReview = await focus.change(
    "cancel",
    {
      id: accepted.block.id,
      version: accepted.block.version,
      revision: db.focusRevision(),
      request: crypto.randomUUID(),
      confirmed: true,
    },
    "owner",
    () => {},
  );
  const overlapAccepted = await focus.reconcileMoved(
    overlapReview.operation.id,
    accepted.block.version,
    db.focusRevision(),
    overlappingStart,
    crypto.randomUUID(),
    () => {},
  );
  assert.equal(overlapAccepted.block.start, overlappingStart);
  // A prepared move already holds its intended target when readback discovers
  // the owner made that move externally. That own hold must not block recovery.
  const targetStart = overlappingStart + 60 * 60000;
  external.start = targetStart;
  external.etag = '"external-v4"';
  db.run(
    "UPDATE fixture_focus_events SET body=? WHERE id=?",
    JSON.stringify(external),
    event.id,
  );
  const targetReview = await focus.change(
    "move",
    {
      id: overlapAccepted.block.id,
      version: overlapAccepted.block.version,
      revision: db.focusRevision(),
      start: targetStart,
      request: crypto.randomUUID(),
    },
    "owner",
    () => {},
  );
  assert.equal(targetReview.operation.phase, "review");
  assert.equal(
    db.rows("SELECT * FROM focus_holds WHERE block=?", fourth.block.id).length,
    2,
  );
  const disabled = db.config();
  disabled.file.host.focus.enabled = false;
  db.save(disabled.file, disabled.revision, "owner", "disable-focus");
  const targetAccepted = await focus.reconcileMoved(
    targetReview.operation.id,
    overlapAccepted.block.version,
    db.focusRevision(),
    targetStart,
    crypto.randomUUID(),
    () => {},
  );
  assert.equal(targetAccepted.block.start, targetStart);
  assert.equal(
    db.rows("SELECT * FROM focus_holds WHERE block=?", fourth.block.id).length,
    1,
  );
});

test("focus retention expires terminal aliases but preserves future and unresolved holds", async () => {
  const { FocusLedger } = await import("../src/runtime/focus");
  const { db, ledger } = fixture();
  const now = Date.now(),
    past = now - 120 * 86400000;
  insertFocus(db, past);
  db.run(
    "INSERT INTO focus_ops(id,block,kind,actor,fingerprint,target,revision,phase,due) VALUES('terminal','focus','create','owner','fp',?,1,'done',?)",
    past,
    now,
  );
  db.run(
    "INSERT INTO focus_intents VALUES('terminal-key','fp','focus','terminal',NULL)",
  );
  db.run(
    "INSERT INTO requests VALUES('alias','owner','fp',?)",
    JSON.stringify({
      kind: "focus_create",
      id: "focus",
      operation: "terminal",
    }),
  );
  db.run(
    "INSERT INTO focus_blocks(id,version,state,start,duration,before,after,provider,account,calendar,source,event,title,objective,created) VALUES('uncertain',1,'needs_review',?,30,0,0,'google','synthetic','calendar','source','event2','Title','Objective',?)",
    past,
    now,
  );
  db.run("INSERT INTO focus_holds VALUES('uncertain',?,30,0,0)", past);
  db.run(
    "INSERT INTO focus_ops(id,block,kind,actor,fingerprint,target,revision,phase,due) VALUES('pending','uncertain','create','owner','fp',?,1,'review',?)",
    past,
    now,
  );
  db.run(
    "INSERT INTO focus_blocks(id,version,state,start,duration,before,after,provider,account,calendar,source,event,title,objective,created) VALUES('future',1,'confirmed',?,30,0,0,'google','synthetic','calendar','source','event3','Title','Objective',?)",
    now + 86400000,
    now,
  );
  db.run("INSERT INTO focus_holds VALUES('future',?,30,0,0)", now + 86400000);
  const focus = new FocusLedger(db, ledger, async () => {});
  focus.sweepRetention(now);
  assert.equal(
    db.one<{ title: string | null }>(
      "SELECT title FROM focus_blocks WHERE id='focus'",
    )?.title,
    null,
  );
  assert.equal(
    db.one("SELECT 1 FROM focus_intents WHERE digest='terminal-key'"),
    undefined,
  );
  assert.equal(db.one("SELECT 1 FROM requests WHERE id='alias'"), undefined);
  assert.ok(db.one("SELECT 1 FROM focus_holds WHERE block='uncertain'"));
  assert.ok(db.one("SELECT 1 FROM focus_holds WHERE block='future'"));
  assert.equal(
    db.one<{ title: string }>(
      "SELECT title FROM focus_blocks WHERE id='future'",
    )?.title,
    "Title",
  );
});

test("maximum selected sources aggregate historical destinations within the synthetic read budget", async (t) => {
  const { Connections } = await import("../src/runtime/connections");
  const { random } = await import("../src/runtime/security");
  const { db, ledger, input } = fixture();
  const guests = [];
  for (const offset of [0, 60, 120])
    guests.push(
      await ledger.submit(input(offset), "owner", "synthetic", () => {}),
    );
  db.run("DELETE FROM connections");
  const connections = new Connections(db, {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
    PUBLIC_ORIGIN: "https://example.invalid",
  });
  await connections.connect(
    "google",
    "synthetic",
    { write: true, access: "synthetic", expires: Date.now() + 3600000 },
    Array.from({ length: 12 }, (_, i) => ({
      id: `google-${i}`,
      label: `Google ${i}`,
      owner: true,
    })),
    0,
    () => {},
  );
  await connections.connect(
    "icloud",
    "synthetic@example.invalid",
    { password: "synthetic" },
    Array.from({ length: 12 }, (_, i) => ({
      id: `https://caldav.icloud.com/synthetic-${i}/`,
      label: `iCloud ${i}`,
      owner: false,
    })),
    0,
    () => {},
  );
  const google = connections
    .list()
    .find((item) => item.provider === "google")!.sources;
  const icloud = connections
    .list()
    .find((item) => item.provider === "icloud")!.sources;
  const current = db.config();
  current.file.host.calendars = {
    destination: google[0].id,
    google: google.map((source) => source.id),
    icloud: icloud.map((source) => source.id),
  };
  db.save(current.file, current.revision, "owner", "select");
  for (let i = 0; i < guests.length; i++)
    db.run(
      "UPDATE bookings SET destination=? WHERE id=?",
      google[i + 1].id,
      guests[i].id,
    );
  let googleReads = 0,
    appleReads = 0;
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const url = new URL(raw);
    if (url.hostname === "www.googleapis.com") {
      googleReads++;
      const body = JSON.parse(String(init.body));
      return Response.json({
        timeMin: body.timeMin,
        timeMax: body.timeMax,
        calendars: Object.fromEntries(
          body.items.map((item: { id: string }) => [item.id, { busy: [] }]),
        ),
      });
    }
    assert.equal(url.hostname, "caldav.icloud.com");
    appleReads++;
    return new Response(
      '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"/>',
      { status: 207 },
    );
  });
  const start = input().start!;
  await connections.focusBusy([start, start + 60000]);
  assert.equal(googleReads, 1);
  assert.equal(appleReads, 12);
});

test("owner upcoming list is not hidden by retained historical blocks", async () => {
  const { FocusLedger } = await import("../src/runtime/focus");
  const { db, ledger, input } = fixture();
  const past = Date.now() - 86400000;
  for (let i = 0; i < 55; i++)
    db.run(
      "INSERT INTO focus_blocks(id,version,state,start,duration,before,after,provider,account,calendar,source,event,title,objective,created) VALUES(?,1,'confirmed',?,30,0,0,'google','synthetic','calendar','source',?,'Focus','',?)",
      `old-${i}`,
      past + i * 60000,
      `event-${i}`,
      past,
    );
  insertFocus(db, input().start!);
  const focus = new FocusLedger(db, ledger, async () => {});
  assert.equal(
    focus.list(50, 0).items.some((item) => item.id === "focus"),
    false,
  );
  assert.equal(focus.upcoming(50, 0).items[0].id, "focus");
});
