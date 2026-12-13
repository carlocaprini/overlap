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
  db.run("INSERT INTO migrations VALUES(2)");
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
  await ledger.execute(m.request);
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
