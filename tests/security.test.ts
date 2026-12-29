import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonical,
  digest,
  capability,
  capabilitySalt,
  random,
  seal,
  unseal,
  verifyPassword,
} from "../src/runtime/security";
import { scryptSync, randomBytes } from "node:crypto";
import { fixture } from "./support";
import { catalog, type Actor } from "../src/mcp/tools";
import { Connections } from "../src/runtime/connections";
import { defaultLink } from "../src/domain/config";
test("capability replay survives additive key rotation and context-bound envelopes reject tampering", async () => {
  const initial = random(),
    next = random(),
    ring = JSON.stringify({
      active: "second",
      keys: { initial, second: next },
    });
  const salt = capabilitySalt(initial),
    secret = await capability(initial, "booking", salt);
  assert.equal(await capability(ring, "booking", salt), secret);
  assert.notEqual(await capability(ring, "different", salt), secret);
  const value = { large: "a".repeat(150000) };
  const box = await seal(initial, "backup", value);
  assert.deepEqual(await unseal(ring, "backup", box), value);
  await assert.rejects(unseal(ring, "other", box));
  await assert.rejects(unseal(next, "backup", box));
});
test("parameterized owner verifier rejects mismatch, empty provisioning and malformed digests", async () => {
  const password = random(),
    salt = randomBytes(16),
    key = scryptSync(password, salt, 32, {
      N: 32768,
      r: 8,
      p: 3,
      maxmem: 64 * 1024 * 1024,
    });
  const v = [
    "scrypt1",
    salt.toString("base64url"),
    key.toString("base64url"),
  ].join(".");
  assert.equal(await verifyPassword(v, password), true);
  assert.equal(await verifyPassword(v, "incorrect"), false);
  assert.equal(await verifyPassword(undefined, ""), false);
  assert.equal(await verifyPassword("scrypt1.AA.AA", password), false);
});
test("MCP link parity, exact replay, read/write separation and all-or-nothing updates", async () => {
  const { db, ledger } = fixture(),
    actor: Actor = {
      canReadLinks: () => false,
      id: "synthetic-delegate",
      allow: (s) => {
        if (s !== "links:write") throw Error("forbidden");
      },
    };
  db.run(
    "INSERT INTO tokens(id,name,hash,scopes,expires,created) VALUES(?,?,?,?,?,?)",
    actor.id,
    "Fixture client",
    random(),
    JSON.stringify(["links:write"]),
    Date.now() + 60000,
    Date.now(),
  );
  const c = new Connections(db, {
    PUBLIC_ORIGIN: ledger.origin,
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
  });
  const tools = catalog(db, c, ledger, actor, ledger.origin);
  const link = defaultLink();
  link.duration = 55;
  link.theme.preset = "raspberry";
  link.text.it.socialTitle = "Incontro";
  const cmd = { revision: 2, request: crypto.randomUUID(), config: link };
  const first = (await tools.create_booking_link.call(cmd)) as {
    data: { id: string; config: typeof link };
  };
  assert.deepEqual(first.data.config, link);
  const firstAudit = () =>
    db.rows<{ resource: string; correlation: string }>(
      "SELECT resource,correlation FROM audit WHERE actor=? AND action='create_link'",
      actor.id,
    );
  assert.deepEqual(
    firstAudit().map((r) => [r.resource, r.correlation]),
    [[first.data.id, cmd.request]],
  );
  assert.deepEqual(await tools.create_booking_link.call(cmd), first);
  assert.equal(db.config().revision, 3);
  assert.equal(firstAudit().length, 1);
  await assert.rejects(
    tools.create_booking_link.call({
      ...cmd,
      config: { ...link, duration: 40 },
    }),
    /request_conflict/,
  );
  await assert.rejects(
    tools.get_booking_link.call({ id: first.data.id }),
    /forbidden/,
  );
  const { meeting, ...legacyConfig } = link;
  assert.equal(meeting.method, "google_meet");
  const legacyCommand = {
    ...cmd,
    request: crypto.randomUUID(),
    config: legacyConfig,
  };
  const legacyResult = {
    data: { id: first.data.id, config: legacyConfig },
    revision: 3,
    changed: true,
  };
  db.run(
    "INSERT INTO requests VALUES(?,?,?,?)",
    legacyCommand.request,
    actor.id,
    await digest(canonical(["create_link", legacyCommand])),
    JSON.stringify(legacyResult),
  );
  assert.deepEqual(
    await tools.create_booking_link.call(legacyCommand),
    legacyResult,
  );
  const request = crypto.randomUUID();
  await assert.rejects(
    tools.update_booking_link.call({
      id: first.data.id,
      request,
      revision: 2,
      patch: { text: { en: { title: "Changed" } } },
    }),
    /stale_revision/,
  );
  assert.equal(
    db.config().file.links.find((l) => l.id === first.data.id)?.config.text.en
      .title,
    "Meeting",
  );
  await tools.update_booking_link.call({
    id: first.data.id,
    request,
    revision: 3,
    patch: { text: { en: { title: "Changed" } }, slug: null },
  });
  assert.equal(
    db.config().file.links.find((l) => l.id === first.data.id)?.config.text.it
      .socialTitle,
    "Incontro",
  );
  assert.equal(
    db.rows("SELECT * FROM audit WHERE actor=?", actor.id).length,
    2,
  );
  const settings = db.config(),
    room = "https://room.example.invalid/restricted";
  settings.file.links.find((l) => l.id === first.data.id)!.config.meeting = {
    method: "custom_url",
    allowGuestOverride: false,
    url: room,
  };
  db.save(settings.file, settings.revision, "owner", "edit");
  for (const name of ["update_booking_link", "duplicate_booking_link"]) {
    const edit = {
      id: first.data.id,
      revision: db.config().revision,
      request: crypto.randomUUID(),
      ...(name === "update_booking_link" ? { patch: { note: true } } : {}),
    };
    const output = await tools[name].call(edit);
    assert.ok(!JSON.stringify(output).includes(room));
    assert.deepEqual(await tools[name].call(edit), output);
    const saved = db.one<{ result: string }>(
      "SELECT result FROM requests WHERE id=?",
      edit.request,
    )!;
    assert.ok(!saved.result.includes(room));
    const legacyReceipt = JSON.parse(saved.result);
    legacyReceipt.data.config.meeting.url = room;
    db.run(
      "UPDATE requests SET result=? WHERE id=?",
      JSON.stringify(legacyReceipt),
      edit.request,
    );
    assert.deepEqual(await tools[name].call(edit), output);
  }
  const physical = db.config();
  physical.file.links.find((l) => l.id === first.data.id)!.config.meeting = {
    method: "in_person",
    address: "1 Example Street",
    venue: "Example Hall",
    instructions: "Side entrance",
  };
  db.save(physical.file, physical.revision, "owner", "edit");
  const transition = {
    id: first.data.id,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    patch: { meeting: { method: "google_meet", allowGuestOverride: false } },
  };
  await assert.rejects(
    tools.update_booking_link.call(transition),
    /meeting_transition_confirmation_required/,
  );
  const confirmed = { ...transition, acknowledgeMeetingTransition: true };
  const result = await tools.update_booking_link.call(confirmed);
  assert.deepEqual(await tools.update_booking_link.call(confirmed), result);
  await assert.rejects(
    tools.update_booking_link.call({ ...confirmed, patch: { note: true } }),
    /request_conflict/,
  );
  const physicalAgain = db.config();
  physicalAgain.file.links.find((l) => l.id === first.data.id)!.config.meeting =
    physical.file.links.find((l) => l.id === first.data.id)!.config.meeting;
  db.save(physicalAgain.file, physicalAgain.revision, "owner", "edit");
  const edit = {
    id: first.data.id,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    patch: { note: true },
  };
  const response = await tools.update_booking_link.call(edit);
  assert.doesNotMatch(
    JSON.stringify(response),
    /Example Street|Example Hall|Side entrance/,
  );
  assert.deepEqual(await tools.update_booking_link.call(edit), response);
  const prior = db.one<{ result: string }>(
    "SELECT result FROM requests WHERE id=?",
    edit.request,
  )!;
  const altered = JSON.parse(prior.result);
  altered.unexpected = "private marker";
  altered.data.unexpected = "private marker";
  altered.data.config.unexpected = "private marker";
  altered.data.config.text.en.unexpected = "private marker";
  db.run(
    "UPDATE requests SET result=? WHERE id=?",
    JSON.stringify(altered),
    edit.request,
  );
  assert.deepEqual(await tools.update_booking_link.call(edit), response);
  const statusRequest = {
    id: first.data.id,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    enabled: false,
  };
  const statusResult = await tools.set_booking_link_status.call(statusRequest);
  const savedStatus = db.one<{ result: string }>(
    "SELECT result FROM requests WHERE id=?",
    statusRequest.request,
  )!;
  const alteredStatus = JSON.parse(savedStatus.result);
  alteredStatus.data.unexpected = "private marker";
  db.run(
    "UPDATE requests SET result=? WHERE id=?",
    JSON.stringify(alteredStatus),
    statusRequest.request,
  );
  assert.deepEqual(
    await tools.set_booking_link_status.call(statusRequest),
    statusResult,
  );
});

test("the password verification slot releases on success and failure", async () => {
  const { PasswordGate, validSetup } = await import("../src/runtime/security");
  const gate = new PasswordGate();
  let finish!: (v: boolean) => void;
  const first = gate.verify(() => new Promise((r) => (finish = r)));
  let secondRan = false;
  await assert.rejects(
    gate.verify(async () => {
      secondRan = true;
      return true;
    }),
    /rate_limited/,
  );
  assert.equal(secondRan, false);
  finish(true);
  assert.equal(await first, true);
  await assert.rejects(
    gate.verify(async () => {
      throw Error("test failure");
    }),
  );
  assert.equal(await gate.verify(async () => false), false);
  const env = {
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: random(),
    OWNER_VERIFIER: "scrypt1." + "A".repeat(22) + "." + "A".repeat(43),
    GOOGLE_CLIENT_ID: "fixture",
    GOOGLE_CLIENT_SECRET: "fixture",
    TURNSTILE_SITE_KEY: "fixture",
    TURNSTILE_SECRET: "fixture",
  };
  assert.equal(validSetup(env), true);
  assert.equal(validSetup({ ...env, CREDENTIAL_KEY: "bad" }), false);
  assert.equal(validSetup({ ...env, OWNER_VERIFIER: undefined }), false);
});
