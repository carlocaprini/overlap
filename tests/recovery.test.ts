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
  const { envelope } = await backupOperation(db, env, "/admin/backup", {}, ok);
  assert.ok(envelope && !envelope.includes("example.invalid"));
  const dest = store();
  const result = await backupOperation(
    dest,
    env,
    "/admin/restore",
    { envelope, confirmIsolation: true },
    ok,
  );
  assert.ok(result.quarantined);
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
