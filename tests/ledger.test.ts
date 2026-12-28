import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, store } from "./support";
import { capability, digest } from "../src/runtime/security";
import { Ledger, type Mutation } from "../src/runtime/bookings";
const ok = () => {};
test("50 simultaneous confirmations admit exactly one overlapping appointment", async () => {
  const { ledger, provider, db, input } = fixture();
  const requests = await Promise.allSettled(
    Array.from({ length: 50 }, () => ledger.submit(input(), "g", "status", ok)),
  );
  assert.equal(requests.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(provider.writes, 1);
  assert.equal(db.rows("SELECT * FROM holds").length, 1);
});
test("disjoint slots racing for the last daily allowance admit one", async () => {
  const { ledger, db, input } = fixture();
  const { file, revision } = db.config();
  file.host.schedule.limits.dayCount = 1;
  db.save(file, revision, "owner", "limit");
  const requests = await Promise.allSettled(
    [0, 90].map((offset) => ledger.submit(input(offset), "g", "status", ok)),
  );
  assert.equal(requests.filter((r) => r.status === "fulfilled").length, 1);
});
test("idempotency is scoped to the actor and exact request", async () => {
  const { ledger, provider, input } = fixture(),
    m = input();
  const r = await ledger.submit(m, "a", "status", ok);
  assert.equal(r.phase, "done");
  assert.deepEqual(await ledger.submit(m, "a", "status", ok), r);
  await assert.rejects(
    ledger.submit(m, "other", "status", ok),
    /request_conflict/,
  );
  await assert.rejects(
    ledger.submit({ ...m, start: m.start! + 3600000 }, "a", "status", ok),
    /request_conflict/,
  );
  assert.equal(provider.writes, 1);
  const b = ledger.booking(r.id)!;
  const secret = await capability(ledger.key, b.id, b.salt);
  assert.equal(await digest(secret), b.manage);
  assert.ok(!JSON.stringify(b).includes(secret));
  assert.equal((await ledger.view(b, true)).management, secret);
});
test("ambiguous create survives restart and repeated negative lookups", async () => {
  const { db, provider, ledger, input } = fixture();
  provider.uncertain = true;
  const r = await ledger.submit(input(), "a", "status", ok);
  assert.equal(r.phase, "intent");
  const restarted = new Ledger(
    db,
    ledger.key,
    ledger.origin,
    async () => provider,
    async () => {},
  );
  db.migrate();
  for (let i = 0; i < 10; i++) await restarted.execute(r.operation);
  assert.equal(restarted.operation(r.operation)?.phase, "review");
  assert.equal(db.rows("SELECT * FROM holds").length, 1);
  const o = restarted.operation(r.operation)!,
    b = restarted.booking(r.id)!;
  provider.uncertain = false;
  await provider.write("create", await restarted.intent(b, o));
  await restarted.reconcile(o.id);
  assert.equal(restarted.booking(r.id)?.state, "confirmed");
});
test("paused or revoked before first intent cannot dispatch", async () => {
  for (const mode of ["revision", "revocation"]) {
    const { db, provider, ledger, input } = fixture();
    let active = true;
    provider.beforeBusy = async () => {
      if (mode === "revision") {
        const { file, revision } = db.config();
        file.host.paused = true;
        db.save(file, revision, "owner", "pause");
      } else active = false;
    };
    const r = await ledger.submit(input(), "a", "status", () => {
      if (!active) throw Error("revoked");
    });
    assert.equal(r.phase, "failed");
    assert.equal(provider.writes, 0);
    assert.equal(db.rows("SELECT * FROM holds").length, 0);
  }
});
for (const kind of ["move", "cancel"] as const)
  test(
    "delayed " + kind + " retains original allocation until observed",
    async () => {
      const { ledger, provider, input, db } = fixture(),
        m = input();
      const created = await ledger.submit(m, "a", "status", ok),
        b = ledger.booking(created.id)!;
      const change: Mutation = {
        kind,
        booking: b.id,
        link: b.link,
        revision: 2,
        version: b.version,
        request: crypto.randomUUID(),
        confirmed: true,
        ...(kind === "move" ? { start: b.start + 90 * 60000 } : {}),
      };
      provider.uncertain = true;
      const r = await ledger.submit(change, "a", "status", ok);
      assert.equal(r.phase, "intent");
      assert.equal(
        db.rows("SELECT * FROM holds").length,
        kind === "move" ? 2 : 1,
      );
      await ledger.execute(r.operation);
      assert.equal(ledger.operation(r.operation)?.phase, "intent");
      provider.uncertain = false;
      await provider.write(
        kind,
        await ledger.intent(b, ledger.operation(r.operation)!),
      );
      await ledger.execute(r.operation);
      assert.equal(ledger.operation(r.operation)?.phase, "done");
      assert.equal(
        db.rows("SELECT * FROM holds").length,
        kind === "move" ? 1 : 0,
      );
      if (kind === "cancel") assert.equal(ledger.booking(b.id)?.manage, "");
    },
  );
test("SQL migrations repeat safely and unknown versions fail closed", () => {
  const db = store();
  db.migrate();
  assert.equal(db.config().revision, 1);
  db.run("INSERT INTO migrations VALUES(9)");
  assert.throws(() => db.migrate(), /unsupported_schema/);
});
test("a stale pre-write runner cannot dispatch after its prepared hold was recovered", async () => {
  const { ledger, provider, input, db } = fixture(),
    m = input();
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (entered = r));
  provider.beforeBusy = async () => {
    entered();
    await wait;
  };
  const running = ledger.submit(m, "g", "status", ok);
  await ready;
  const restarted = new Ledger(
    db,
    ledger.key,
    ledger.origin,
    async () => provider,
    async () => {},
  );
  await restarted.execute(m.request);
  release();
  const r = await running;
  assert.equal(r.phase, "failed");
  assert.equal(provider.writes, 0);
  assert.equal(db.rows("SELECT * FROM holds").length, 0);
});
test("post-intent revocation cannot abandon a dispatched appointment", async () => {
  const { ledger, provider, input } = fixture();
  let active = true;
  provider.beforeWrite = async () => {
    active = false;
  };
  const r = await ledger.submit(input(), "g", "status", () => {
    if (!active) throw Error("revoked");
  });
  assert.equal(r.phase, "done");
  assert.equal(ledger.booking(r.id)?.state, "confirmed");
});
test("changed external appointment requires verified recovery before releasing its target", async () => {
  const { ledger, provider, input, db } = fixture(),
    r = await ledger.submit(input(), "g", "status", ok),
    b = ledger.booking(r.id)!,
    event = provider.events.get(b.event)!;
  event.end += 60000;
  const move = await ledger.submit(
    {
      kind: "move",
      link: b.link,
      booking: b.id,
      version: b.version,
      revision: 2,
      request: crypto.randomUUID(),
      start: b.start + 2 * 3600000,
      confirmed: true,
    },
    "g",
    "",
    ok,
  );
  assert.equal(move.phase, "review");
  assert.equal(ledger.booking(b.id)?.state, "needs_review");
  assert.equal(db.rows("SELECT * FROM holds").length, 2);
  await assert.rejects(ledger.reconcile(move.operation), /external_change/);
  event.end -= 60000;
  await ledger.reconcile(move.operation);
  assert.equal(ledger.operation(move.operation)?.phase, "failed");
  assert.equal(ledger.booking(b.id)?.state, "confirmed");
  assert.equal(db.rows("SELECT * FROM holds").length, 1);
});

test("an active slow preflight retains its reservation during alarm recovery", async () => {
  const { ledger, provider, input, db } = fixture(),
    m = input();
  provider.beforeBusy = async () => {
    await ledger.execute(m.request);
    assert.equal(ledger.operation(m.request)?.phase, "prepared");
    assert.equal(db.rows("SELECT * FROM holds").length, 1);
  };
  assert.equal((await ledger.submit(m, "guest", "status", ok)).phase, "done");
  assert.equal(provider.writes, 1);
});
test("authoritative cancellation resolves drift while ambiguous absence keeps holds", async () => {
  const { ledger, provider, input, db } = fixture();
  const first = await ledger.submit(input(), "g", "s", ok),
    b = ledger.booking(first.id)!,
    event = provider.events.get(b.event)!;
  provider.events.delete(b.event);
  const cancel = await ledger.submit(
    {
      kind: "cancel",
      booking: b.id,
      link: b.link,
      version: b.version,
      request: crypto.randomUUID(),
      revision: 2,
      confirmed: true,
    },
    "g",
    "",
    ok,
  );
  assert.equal(cancel.phase, "review");
  await assert.rejects(ledger.reconcile(cancel.operation), /external_change/);
  assert.equal(db.rows("SELECT * FROM holds").length, 1);
  provider.events.set(b.event, { ...event, cancelled: true });
  await ledger.reconcile(cancel.operation);
  await ledger.execute(cancel.operation);
  assert.equal(ledger.booking(b.id)?.state, "cancelled");
  assert.equal(db.rows("SELECT * FROM holds").length, 0);
});
test("calendar outages allow a durable pause and independent link disable", () => {
  const { db, id } = fixture();
  db.run(
    "UPDATE connections SET sources=?",
    JSON.stringify([{ id: "destination", owner: false, available: false }]),
  );
  const { file, revision } = db.config();
  file.host.paused = true;
  file.links.find((x) => x.id === id)!.config.enabled = false;
  db.save(file, revision, "owner", "pause");
  assert.ok(db.config().file.host.paused);
  file.host.calendars.google = ["missing"];
  assert.throws(
    () => db.save(file, revision + 1, "owner", "add"),
    /unknown_calendar/,
  );
});
test("display reads coalesce and cap simultaneous distinct ranges", async () => {
  const { ledger, provider, id, input } = fixture(),
    t = input().start!;
  let finish!: () => void,
    count = 0;
  const slow = new Promise<void>((r) => (finish = r));
  provider.beforeBusy = async () => {
    count++;
    await slow;
  };
  const work = Array.from({ length: 4 }, (_, i) =>
    ledger.available(id, [t + i * 60000, t + (i + 1) * 60000]),
  );
  work.push(ledger.available(id, [t, t + 60000]));
  await assert.rejects(
    ledger.available(id, [t, t + 9 * 60000]),
    /availability_busy/,
  );
  finish();
  await Promise.all(work);
  assert.equal(count, 4);
  await ledger.available(id, [t, t + 60000]);
  assert.equal(count, 4);
});
test("ledger constraints reject invalid persisted relationships, states and periods across upgrade", async () => {
  const { db, input, ledger } = fixture(),
    created = await ledger.submit(input(), "guest", "status", ok);
  for (const table of [
    "focus_intents",
    "focus_ops",
    "focus_holds",
    "focus_blocks",
  ])
    db.run("DROP TABLE " + table);
  db.run("DELETE FROM migrations WHERE version>=2");
  db.migrate();
  assert.equal(ledger.booking(created.id)?.state, "confirmed");
  for (const sql of [
    "UPDATE bookings SET state='unknown'",
    "UPDATE bookings SET duration=0",
    "UPDATE holds SET before=-1",
    "UPDATE holds SET start='invalid'",
    "UPDATE bookings SET duration=2.5",
    "UPDATE ops SET phase='invalid'",
    "UPDATE ops SET booking='missing'",
  ])
    assert.throws(() => db.tx(() => db.run(sql)));
  assert.throws(() =>
    db.tx(() => db.run("INSERT INTO holds VALUES('missing','link',60,30,0,0)")),
  );
});

test("conference work in review neither starves ready bookings nor contributes to alarm deadlines", async () => {
  const { ledger, db, input } = fixture();
  const ids: string[] = [];
  for (let i = 0; i < 5; i++)
    ids.push((await ledger.submit(input(i * 60), "actor", "status", ok)).id);
  for (const id of ids.slice(0, 4))
    db.run("UPDATE bookings SET state='needs_review' WHERE id=?", id);
  db.run("UPDATE conference SET due=1");
  db.run("UPDATE conference SET due=2 WHERE booking=?", ids[4]);
  assert.equal(ledger.nextWork(), 2);
  assert.deepEqual(
    ledger.dueConferences(100).map((row) => row.booking),
    [ids[4]],
  );
  db.run("UPDATE conference SET state='ready' WHERE booking=?", ids[4]);
  assert.equal(ledger.nextWork(), null);
  db.run("UPDATE bookings SET state='confirmed' WHERE id=?", ids[0]);
  assert.equal(ledger.nextWork(), 1);
});
test("conditional failures and authoritative tombstones reconcile once against the original event", async () => {
  const { ConditionalRejection } = await import("../src/providers/calendar");
  for (const kind of ["move", "cancel", "repair"] as const)
    for (const deleted of [false, true]) {
      const { db, provider, ledger, input } = fixture();
      const r = await ledger.submit(input(), "g", "s", ok),
        b = ledger.booking(r.id)!;
      const wakeups: number[] = [];
      ledger.arm = async (due) => {
        wakeups.push(due);
      };
      provider.beforeWrite = async () => {
        const event = provider.events.get(b.event)!;
        event.etag = "new";
        if (deleted) {
          event.cancelled = true;
          throw Error("transport");
        }
        throw new ConditionalRejection("prior_event_changed", 409);
      };
      const m = { ...input(120), kind, booking: b.id, version: b.version };
      const update = await ledger.submit(m, "owner", "", ok);
      await ledger.reconcile(update.operation);
      await ledger.reconcile(update.operation);
      assert.equal(provider.writes, 2);
      assert.equal(db.rows("SELECT * FROM holds").length, deleted ? 0 : 1);
      assert.equal(
        ledger.booking(b.id)?.state,
        deleted ? "cancelled" : "confirmed",
      );
      assert.ok(wakeups.some((at) => at <= Date.now() + 1500));
    }
});
test("provider retry-after persists a bounded observation deadline and later recovers", async (t) => {
  const { payload } = await import("../src/providers/calendar");
  const { ledger, provider, input } = fixture();
  const r = await ledger.submit(input(), "g", "s", ok),
    b = ledger.booking(r.id)!;
  const observe = provider.observe.bind(provider);
  provider.afterWrite = async () => {
    provider.observe = async () =>
      payload(
        new Response(null, { status: 429, headers: { "Retry-After": "7200" } }),
      );
  };
  const started = Date.now(),
    result = await ledger.submit(
      { ...input(120), kind: "move", booking: b.id, version: b.version },
      "g",
      "",
      ok,
    );
  const op = ledger.operation(result.operation)!;
  assert.equal(op.phase, "intent");
  assert.equal(op.attempt, 1);
  assert.ok(op.due >= started + 7200000);
  await ledger.reconcile(op.id);
  assert.equal(ledger.operation(op.id)?.fence, op.fence);
  let now = op.due;
  t.mock.method(Date, "now", () => now);
  while (ledger.operation(op.id)!.phase === "intent") {
    await ledger.execute(op.id);
    const current = ledger.operation(op.id)!;
    assert.ok(current.due >= now + 7200000);
    now = current.due;
  }
  assert.equal(ledger.operation(op.id)?.phase, "review");
  assert.equal(ledger.operation(op.id)?.attempt, 8);
  provider.observe = observe;
  await ledger.reconcile(op.id);
  assert.equal(ledger.operation(op.id)?.phase, "done");
});
test("an older provider read cannot refill the cache across verified cancellation", async () => {
  const { provider, ledger, input, id } = fixture();
  const created = await ledger.submit(input(), "g", "s", ok),
    b = ledger.booking(created.id)!;
  let entered!: () => void,
    release!: () => void,
    calls = 0;
  const waiting = new Promise<void>((r) => {
      entered = r;
    }),
    held = new Promise<void>((r) => {
      release = r;
    });
  provider.beforeBusy = async () => {
    if (!calls++) {
      entered();
      await held;
    }
  };
  const range: [number, number] = [b.start, b.start + 1];
  const old = ledger.available(id, range);
  await waiting;
  await ledger.submit(
    { ...input(), kind: "cancel", booking: b.id, version: b.version },
    "g",
    "",
    ok,
  );
  assert.deepEqual((await ledger.available(id, range)).slots, [b.start]);
  release();
  await assert.rejects(old, /stale_revision/);
  assert.deepEqual((await ledger.available(id, range)).slots, [b.start]);
  assert.equal(calls, 2);
});
test("definitive dispatch rejections survive an overlapping observation", async () => {
  const { RejectedWrite } = await import("../src/providers/calendar");
  for (const kind of ["create", "move", "cancel", "repair"] as const) {
    const { db, ledger, input, provider } = fixture();
    const previous =
      kind === "create" ? null : await ledger.submit(input(), "g", "s", ok);
    const m = previous
      ? {
          ...input(90),
          kind,
          booking: previous.id,
          version: ledger.booking(previous.id)!.version,
        }
      : input();
    let entered!: () => void, release!: () => void;
    const active = new Promise<void>((r) => {
        entered = r;
      }),
      wait = new Promise<void>((r) => {
        release = r;
      });
    provider.beforeWrite = async () => {
      entered();
      await wait;
      throw new RejectedWrite("write_rejected", 409);
    };
    const result = ledger.submit(m, "g", "s", ok);
    await active;
    await ledger.reconcile(m.request);
    release();
    const failed = await result;
    assert.equal(failed.phase, "failed");
    await ledger.reconcile(m.request);
    assert.equal(
      ledger.booking(failed.id)?.state,
      previous ? "confirmed" : "failed",
    );
    assert.equal(db.rows("SELECT * FROM holds").length, previous ? 1 : 0);
    assert.equal(provider.writes, previous ? 2 : 1);
  }
});
test("late Meet observations cannot undo redaction", async () => {
  const { db, ledger, input, provider } = fixture();
  const r = await ledger.submit(input(), "g", "s", ok),
    b = ledger.booking(r.id)!;
  let entered!: () => void, release!: () => void;
  const active = new Promise<void>((r) => {
      entered = r;
    }),
    wait = new Promise<void>((r) => {
      release = r;
    });
  const observe = provider.observe.bind(provider);
  provider.observe = async (i) => {
    const e = await observe(i);
    entered();
    await wait;
    return { ...e!, meet: "https://meet.google.com/aaa-bbbb-ccc" };
  };
  db.run("UPDATE bookings SET ended=1,start=1 WHERE id=?", b.id);
  // Return the matching historical interval from the synthetic observation.
  const e = provider.events.get(b.event)!;
  e.start = 1;
  e.end = 1 + b.duration * 60000;
  const poll = ledger.pollConference(b.id);
  await active;
  ledger.redact(b.id, "owner");
  release();
  await poll;
  assert.equal(ledger.booking(b.id)?.meet, "");
  assert.equal(ledger.booking(b.id)?.guest, "{}");
  assert.equal(db.rows("SELECT 1 FROM conference").length, 0);
});
test("two distinct invitation policies serialize overlap, buffers, adjacency and host capacity", async () => {
  for (const [offset, buffer, limit, expected] of [
    [15, 0, 0, 1],
    [30, 15, 0, 1],
    [30, 0, 0, 2],
    [120, 0, 1, 1],
  ]) {
    const { db, ledger, input, provider, id } = fixture(),
      { file, revision } = db.config();
    const second = crypto.randomUUID();
    const another = structuredClone(file.links[0].config);
    another.duration = 15;
    file.links[0].config.after = buffer;
    if (limit) file.host.schedule.limits.weekCount = limit;
    file.links.push({ id: second, config: another });
    db.save(file, revision, "owner", "second_link");
    const a = input(),
      b = { ...input(offset), link: second };
    const outcomes = await Promise.allSettled([
      ledger.submit(a, "first", "a", ok),
      ledger.submit(b, "second", "b", ok),
    ]);
    assert.equal(
      outcomes.filter(
        (r) => r.status === "fulfilled" && r.value.phase === "done",
      ).length,
      expected,
    );
    assert.equal(provider.writes, expected);
    const holds = db.rows<{ link: string }>("SELECT link FROM holds");
    assert.equal(holds.length, expected);
    if (expected === 2)
      assert.deepEqual(
        new Set(holds.map((row) => row.link)),
        new Set([id, second]),
      );
  }
});

test("a throttled event mutation preserves its allocation and full recovery deadline", async (t) => {
  const { Google } = await import("../src/providers/calendar");
  for (const header of [
    "172800",
    new Date(Date.now() + 3 * 86400000).toUTCString(),
  ]) {
    const { db, provider, input, ledger } = fixture();
    const google = new Google("fixture"),
      since = Date.now();
    const deadline =
      header === "172800" ? since + 2 * 86400000 : Date.parse(header);
    const request = t.mock.method(
      google,
      "request",
      async () =>
        new Response(null, { status: 503, headers: { "Retry-After": header } }),
    );
    provider.write = (kind, intent) => google.write(kind, intent);
    let observations = 0;
    provider.observe = async () => {
      observations++;
      return null;
    };
    const result = await ledger.submit(input(), "guest", "status", ok);
    assert.equal(request.mock.callCount(), 1);
    const o = ledger.operation(result.operation)!;
    assert.equal(o.phase, "intent");
    assert.ok(o.due >= deadline);
    const resumed = new Ledger(
      db,
      ledger.key,
      ledger.origin,
      async () => provider,
      async () => {},
    );
    await resumed.execute(o.id);
    await resumed.reconcile(o.id);
    assert.equal(observations, 0);
    assert.equal(db.rows("SELECT * FROM holds").length, 1);
  }
});
test("observed external cancellation during conference polling closes only the known booking", async () => {
  const { db, provider, ledger, input } = fixture();
  const r = await ledger.submit(input(), "guest", "status", ok),
    b = ledger.booking(r.id)!;
  provider.events.get(b.event)!.cancelled = true;
  await ledger.pollConference(b.id);
  assert.equal(ledger.booking(b.id)?.state, "cancelled");
  assert.equal(ledger.booking(b.id)?.manage, "");
  assert.equal(db.rows("SELECT * FROM holds").length, 0);
  assert.equal(db.rows("SELECT * FROM conference").length, 0);
  const cancelledVersion = ledger.booking(b.id)!.version;
  ledger.redact(b.id, "system");
  const redactedVersion = ledger.booking(b.id)!.version;
  ledger.redact(b.id, "owner");
  assert.equal(ledger.booking(b.id)!.version, redactedVersion);
  assert.deepEqual(
    db
      .rows<{ action: string; actor: string; correlation: string }>(
        "SELECT action,actor,correlation FROM audit WHERE resource=? AND action IN ('observe_cancellation','redact') ORDER BY id",
        b.id,
      )
      .map((row) => [row.action, row.actor, row.correlation]),
    [
      ["observe_cancellation", "system", String(cancelledVersion)],
      ["redact", "system", String(redactedVersion)],
    ],
  );
  assert.equal(provider.writes, 1);
});
test("idle retention work promptly continues full batches", async () => {
  const { db, ledger, input } = fixture();
  const r = await ledger.submit(input(), "guest", "status", ok);
  const old = Date.now() - 365 * 86400000;
  db.run(
    "UPDATE bookings SET state='cancelled', ended=? WHERE id=?",
    old,
    r.id,
  );
  const cols = db
    .rows<{ name: string }>("PRAGMA table_info(bookings)")
    .map((c) => c.name);
  for (let n = 0; n < 51; n++) {
    db.run(
      "INSERT INTO bookings SELECT " +
        cols.map((c) => (c === "id" || c === "event" ? "?" : c)).join(",") +
        " FROM bookings WHERE id=?",
      crypto.randomUUID(),
      crypto.randomUUID(),
      r.id,
    );
  }
  const now = Date.now();
  for (const remaining of [27, 2, 0]) {
    const due = ledger.sweepRetention(now);
    assert.equal(due - now, remaining ? 60000 : 86400000);
    assert.equal(
      db.one<{ n: number }>("SELECT count(*) n FROM bookings WHERE guest<>'{}'")
        ?.n,
      remaining,
    );
  }
});

test("conference observation fences field drift and lets an owner verify the original appointment", async () => {
  for (const intervening of [false, true]) {
    const { db, provider, ledger, input } = fixture();
    const r = await ledger.submit(input(), "guest", "status", ok),
      b = ledger.booking(r.id)!;
    const event = structuredClone(provider.events.get(b.event)!);
    const changed = {
      ...event,
      start: event.start + 3600000,
      end: event.end + 3600000,
    };
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>((r) => (entered = r)),
      gate = new Promise<void>((r) => (release = r));
    const observe = provider.observe.bind(provider);
    provider.observe = async () => {
      entered();
      await gate;
      return changed;
    };
    const poll = ledger.pollConference(b.id);
    await waiting;
    provider.observe = observe;
    if (intervening) {
      const moved = await ledger.submit(
        { ...input(120), kind: "move", booking: b.id, version: b.version },
        "owner",
        "",
        ok,
      );
      assert.equal(moved.phase, "done");
    }
    release();
    await poll;
    if (intervening) {
      assert.equal(ledger.booking(b.id)?.state, "confirmed");
      assert.equal(ledger.booking(b.id)?.start, b.start + 120 * 60000);
      assert.equal(db.rows("SELECT * FROM ops WHERE phase='review'").length, 0);
    } else {
      const reviewed = ledger.booking(b.id)!;
      assert.equal(reviewed.state, "needs_review");
      assert.equal((await ledger.view(reviewed, true)).state, "needs_review");
      assert.equal(
        db.rows("SELECT * FROM holds WHERE booking=?", b.id).length,
        1,
      );
      const review = db.one<{ id: string }>(
        "SELECT id FROM ops WHERE phase='review' AND booking=?",
        b.id,
      )!;
      provider.events.set(b.event, changed);
      await assert.rejects(ledger.reconcile(review.id), /external_change/);
      provider.events.set(b.event, event);
      await ledger.reconcile(review.id);
      assert.equal(ledger.booking(b.id)?.state, "confirmed");
      assert.equal(ledger.booking(b.id)?.start, b.start);
      assert.equal(provider.writes, 1);
    }
  }
});

test("an interrupted create adopts only a cancelled event bound to that creation", async () => {
  const { db, ledger, input, provider } = fixture();
  provider.uncertain = true;
  const m = input(),
    accepted = await ledger.submit(m, "draft", "status", ok);
  assert.equal(accepted.phase, "intent");
  const b = ledger.booking(accepted.id)!;
  const restarted = new Ledger(
    db,
    ledger.key,
    ledger.origin,
    async () => provider,
    async () => {},
  );
  const tombstone = {
    id: b.event,
    booking: "",
    op: "",
    start: 0,
    end: 0,
    email: "",
    etag: "cancelled-v1",
    meet: "",
    cancelled: true,
  };
  for (const [booking, op] of [
    ["", ""],
    [b.id, "other"],
    ["other", m.request],
  ]) {
    provider.events.set(b.event, { ...tombstone, booking, op });
    await restarted.reconcile(m.request);
    assert.ok(db.one("SELECT 1 FROM holds WHERE booking=?", b.id));
    assert.equal(restarted.operation(m.request)?.phase, "intent");
  }
  provider.events.set(b.event, { ...tombstone, booking: b.id, op: m.request });
  await restarted.reconcile(m.request);
  await restarted.reconcile(m.request);
  assert.equal(restarted.booking(b.id)?.state, "cancelled");
  assert.equal(restarted.operation(m.request)?.phase, "failed");
  assert.equal(restarted.operation(m.request)?.error, "external_cancellation");
  assert.equal(db.one("SELECT 1 FROM holds WHERE booking=?", b.id), undefined);
  assert.equal(
    db.rows(
      "SELECT id FROM audit WHERE correlation=? AND outcome='cancelled'",
      m.request,
    ).length,
    1,
  );
  assert.equal(provider.writes, 1);
});

for (const count of [2, 10, 50]) {
  test(
    count +
      " staggered requests across two links serialize distinct overlapping starts",
    async () => {
      const { db, ledger, provider, input, id } = fixture();
      const { file, revision } = db.config();
      const primary = file.links[0].config;
      primary.duration = 60;
      primary.step = 1;
      const second = crypto.randomUUID();
      file.links.push({ id: second, config: structuredClone(primary) });
      db.save(file, revision, "owner", "configure");
      let started!: () => void, release!: () => void;
      const reached = new Promise<void>((resolve) => {
        started = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      provider.beforeBusy = async () => {
        started();
        await pending;
      };
      const first = input();
      const winner = ledger.submit(first, "guest-0", "status-0", ok);
      await reached;
      try {
        // The first contender holds its window while the others arrive with distinct
        // starts. Every envelope shares at least one minute with every other one.
        for (let offset = 1; offset < count; offset += 5) {
          const batch = Array.from(
            { length: Math.min(5, count - offset) },
            (_, j) => {
              const index = offset + j;
              return ledger.submit(
                { ...input(index), link: index % 2 === 1 ? second : id },
                "guest-" + index,
                "status-" + index,
                ok,
              );
            },
          );
          const results = await Promise.allSettled(batch);
          for (const result of results) {
            assert.equal(result.status, "rejected");
            if (result.status === "rejected")
              assert.match(String(result.reason), /slot_changed/);
          }
        }
        assert.equal(db.rows("SELECT start FROM holds").length, 1);
      } finally {
        release();
      }
      assert.equal((await winner).phase, "done");
      assert.equal(provider.writes, 1);
      // The boundary immediately after the winning meeting is free on the other link.
      const adjacent = await ledger.submit(
        { ...input(60), link: second },
        "neighbor",
        "receipt",
        ok,
      );
      assert.equal(adjacent.phase, "done");
      assert.equal(provider.writes, 2);
    },
  );
}

for (const period of ["day", "week"] as const) {
  for (const scope of ["host", "link"] as const) {
    test(
      scope +
        " " +
        period +
        " capacity charges both periods of an unverified move",
      async (t) => {
        // Sunday to Monday also crosses the ISO week-year.
        t.mock.timers.enable({
          apis: ["Date"],
          now: Date.parse("2027-01-02T00:00Z"),
        });
        const { db, ledger, provider, input } = fixture();
        const { file, revision } = db.config();
        const limits = (scope === "host" ? file.host : file.links[0].config)
          .schedule.limits;
        limits[period === "week" ? "weekCount" : "dayCount"] = 1;
        limits[period === "week" ? "weekMinutes" : "dayMinutes"] = 30;
        db.save(file, revision, "owner", "limit");
        const source = input();
        const original = await ledger.submit(source, "guest", "status", ok);
        const old = ledger.booking(original.id)!;
        const full = await ledger.submit(
          input(1440),
          "other",
          "other-status",
          ok,
        );
        const other = ledger.booking(full.id)!;
        const move = () => ({
          ...input(1440 + 90),
          kind: "move" as const,
          booking: old.id,
          version: old.version,
        });
        await assert.rejects(
          ledger.submit(move(), "guest", "status", ok),
          /slot_changed/,
        );
        assert.equal(provider.writes, 2);
        assert.equal(ledger.booking(old.id)?.start, source.start);
        assert.equal(
          (
            await ledger.submit(
              {
                ...input(),
                kind: "cancel",
                booking: other.id,
                version: other.version,
              },
              "other",
              "other-status",
              ok,
            )
          ).phase,
          "done",
        );
        provider.uncertain = true;
        const moving = await ledger.submit(move(), "guest", "status", ok);
        assert.equal(moving.phase, "intent");
        assert.deepEqual(
          db
            .rows<{ start: number }>(
              "SELECT start FROM holds WHERE booking=? ORDER BY start",
              old.id,
            )
            .map((h) => h.start),
          [source.start, move().start],
        );
        // Both days/weeks are charged, even for disjoint candidate times.
        for (const offset of [180, 1440 + 180]) {
          await assert.rejects(
            ledger.submit(input(offset), "later", "receipt", ok),
            /slot_changed/,
          );
        }
        provider.uncertain = false;
        const op = ledger.operation(moving.operation)!;
        await provider.write("move", await ledger.intent(old, op));
        await ledger.execute(op.id);
        assert.equal(ledger.operation(op.id)?.phase, "done");
        assert.equal(
          (await ledger.submit(input(180), "later", "receipt", ok)).phase,
          "done",
        );
        await assert.rejects(
          ledger.submit(input(1440 + 180), "last", "receipt", ok),
          /slot_changed/,
        );
      },
    );
  }
}
