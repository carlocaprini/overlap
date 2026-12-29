import { canonical, digest } from "../src/runtime/security";
import test from "node:test";
import assert from "node:assert/strict";
import { defaultLink, linkSchema } from "../src/domain/config";
import { inPersonMeeting, meetingUrl } from "../src/domain/meeting";
import { Ledger, bookingContact } from "../src/runtime/bookings";
import { fixture } from "./support";

const ok = () => {};
const hostUrl = "https://room.example.invalid/host?token=sample";
const guestUrl = "https://room.example.invalid/guest?token=sample#join";
test("physical meeting fields are bounded plain text", () => {
  const input = { method: "in_person", address: "  1 Example Street  " };
  assert.deepEqual(inPersonMeeting.parse(input), {
    method: "in_person",
    address: "1 Example Street",
  });
  assert.equal(
    inPersonMeeting.parse({ ...input, venue: "  " }).venue,
    undefined,
  );
  assert.equal(
    canonical(inPersonMeeting.parse(input)),
    canonical(inPersonMeeting.parse({ ...input, venue: "  " })),
  );
  assert.equal(
    inPersonMeeting.parse({ ...input, instructions: "First\nSecond" })
      .instructions,
    "First\nSecond",
  );
  for (const invalid of [
    { ...input, address: " " },
    { ...input, address: "a".repeat(301) },
    { ...input, venue: "a".repeat(121) },
    { ...input, instructions: "a".repeat(1001) },
    { ...input, address: "a\nb" },
    { ...input, instructions: "a\rb" },
    { ...input, address: "\ud800" },
    { ...input, allowGuestOverride: true },
  ])
    assert.equal(inPersonMeeting.safeParse(invalid).success, false);
  assert.equal(
    inPersonMeeting.safeParse({ ...input, address: "😀".repeat(300) }).success,
    true,
  );
});

test("physical bookings retain their private location through uncertain writes and moves", async () => {
  const { db, input, ledger, provider } = fixture();
  const initial = db.config();
  initial.file.links[0].config.meeting = inPersonMeeting.parse({
    method: "in_person",
    venue: "Example Hall",
    address: "1 Example Street",
    instructions: "Use the side entrance",
  });
  db.save(initial.file, initial.revision, "owner", "setup");
  provider.afterWrite = async () => {
    throw Error("lost response");
  };
  const result = await ledger.submit(input(), "guest", "status", ok);
  const booking = () => ledger.booking(result.id)!;
  assert.equal(result.phase, "intent");
  assert.equal((await ledger.view(booking(), false)).meeting, undefined);
  assert.equal((await ledger.view(booking(), false)).exportAllowed, false);
  const event = provider.events.get(booking().event)!;
  assert.equal(event.location, "Example Hall\n1 Example Street");
  assert.match(event.description!, /Use the side entrance/);
  const original = event.description;
  const updated = db.config();
  updated.file.links[0].config.meeting = inPersonMeeting.parse({
    method: "in_person",
    address: "2 Example Street",
  });
  db.save(updated.file, updated.revision, "owner", "edit");
  event.location = "2 Example Street";
  await ledger.execute(result.operation);
  assert.equal(ledger.operation(result.operation)?.phase, "intent");
  event.location = "Example Hall\n1 Example Street";
  event.description = "incorrect";
  await ledger.execute(result.operation);
  assert.equal(ledger.operation(result.operation)?.phase, "intent");
  assert.ok(db.one("SELECT 1 FROM holds WHERE booking=?", result.id));
  event.description = original;
  event.nativeConference = true;
  await ledger.execute(result.operation);
  assert.equal(ledger.operation(result.operation)?.phase, "intent");
  event.nativeConference = false;
  await ledger.execute(result.operation);
  assert.equal(
    (await ledger.view(booking(), false)).meeting?.address,
    "1 Example Street",
  );
  assert.equal(
    (await ledger.view(booking(), false)).conference,
    "not_applicable",
  );
  const changed = db.config();
  changed.file.links[0].config.meeting = {
    method: "google_meet",
    allowGuestOverride: false,
  };
  assert.throws(
    () => db.save(changed.file, changed.revision, "owner", "edit"),
    /meeting_transition_confirmation_required/,
  );
  const legacy = structuredClone(changed.file) as unknown as {
    links: { config: { meeting?: unknown } }[];
  };
  delete legacy.links[0].config.meeting;
  assert.throws(
    () =>
      db.save(legacy, changed.revision, "owner", "edit", false, undefined, [
        booking().link,
      ]),
    /meeting_transition_confirmation_required/,
  );
  assert.deepEqual(
    db.save(changed.file, changed.revision, "owner", "edit", true)
      .meetingTransitions,
    [booking().link],
  );
  db.save(changed.file, changed.revision, "owner", "edit", false, undefined, [
    booking().link,
  ]);
  provider.afterWrite = undefined;
  const change = (kind: "move" | "cancel") =>
    ledger.submit(
      {
        ...input(90),
        kind,
        guest: undefined,
        booking: result.id,
        version: booking().version,
      },
      "owner",
      "",
      ok,
    );
  assert.equal((await change("move")).phase, "done");
  assert.equal(
    (await ledger.view(booking(), false)).meeting?.address,
    "1 Example Street",
  );
  assert.equal((await change("cancel")).phase, "done");
  assert.equal((await ledger.view(booking(), false)).meeting, undefined);
  ledger.redact(result.id, "owner");
  assert.doesNotMatch(JSON.stringify(booking()), /Example Street/);
});
test("legacy links use generated Meet and shared URL validation preserves access parameters", () => {
  const { meeting, ...legacy } = defaultLink();
  assert.deepEqual(linkSchema.parse(legacy).meeting, meeting);
  assert.equal(meetingUrl.parse("  " + guestUrl + "  "), guestUrl);
  for (const invalid of [
    "http://room.invalid",
    "javascript:void(0)",
    "https:room.invalid",
    "https:///path",
    "https://user@room.invalid",
    "https://:password@room.invalid",
    "https://@room.invalid",
    "https://room.invalid/<html>",
    "https://room.invalid/\r\nX",
    "\t" + guestUrl,
    guestUrl + "é".repeat(1024),
  ]) {
    assert.equal(meetingUrl.safeParse(invalid).success, false);
    assert.equal(
      linkSchema.safeParse({
        ...legacy,
        meeting: {
          method: "custom_url",
          allowGuestOverride: true,
          url: invalid,
        },
      }).success,
      false,
    );
  }
});
test("override permission, revision and canonical replay precede durable allocation", async () => {
  const { db, input, ledger, provider } = fixture();
  const request = input();
  request.guest!.meetingUrl = guestUrl;
  await assert.rejects(
    ledger.submit(request, "guest", "status", ok),
    /override_not_allowed/,
  );
  assert.equal(provider.writes, 0);
  assert.equal(db.rows("SELECT * FROM holds").length, 0);
  const { revision, file } = db.config();
  file.links[0].config.meeting = {
    method: "google_meet",
    allowGuestOverride: true,
  };
  db.save(file, revision, "owner", "edit");
  await assert.rejects(
    ledger.submit(request, "guest", "status", ok),
    /stale_revision/,
  );
  request.revision++;
  const first = await ledger.submit(request, "guest", "status", ok);
  assert.equal(first.phase, "done");
  request.guest!.meetingUrl = " " + guestUrl + " ";
  assert.deepEqual(await ledger.submit(request, "guest", "status", ok), first);
  request.guest!.meetingUrl = hostUrl;
  await assert.rejects(
    ledger.submit(request, "guest", "status", ok),
    /request_conflict/,
  );
  const view = await ledger.view(ledger.booking(first.id)!, false);
  assert.deepEqual(view.meeting, {
    method: "custom_url",
    source: "guest_override",
    url: guestUrl,
  });
  assert.equal(view.meet, "");
  assert.doesNotMatch(JSON.stringify(view.presentation), /room.example/);
  const second = input(60);
  const absent = await ledger.submit(second, "guest", "status", ok);
  second.guest!.meetingUrl = "  ";
  assert.deepEqual(await ledger.submit(second, "guest", "status", ok), absent);
});
test("uncertain external insert retains intent across restart, config edits, move and cancel", async () => {
  const { db, input, ledger, provider } = fixture();
  const { revision, file } = db.config();
  file.links[0].config.meeting = {
    method: "custom_url",
    url: hostUrl,
    allowGuestOverride: false,
  };
  db.save(file, revision, "owner", "edit");
  provider.afterWrite = async () => {
    throw Error("lost response");
  };
  const create = input();
  const result = await ledger.submit(create, "guest", "status", ok);
  assert.equal(result.phase, "intent");
  const resumed = new Ledger(
    db,
    ledger.key,
    ledger.origin,
    async () => provider,
    async () => {},
  );
  const booking = () => resumed.booking(result.id)!;
  const event = provider.events.get(booking().event)!;
  const current = db.config();
  current.file.links[0].config.meeting = {
    method: "google_meet",
    allowGuestOverride: false,
  };
  db.save(current.file, current.revision, "owner", "edit");
  for (const [location, nativeConference] of [
    [undefined, false],
    [guestUrl, false],
    [hostUrl, true],
  ] as const) {
    Object.assign(event, { location, nativeConference });
    await resumed.execute(result.operation);
    assert.equal(resumed.operation(result.operation)?.phase, "intent");
    assert.ok(db.one("SELECT 1 FROM holds WHERE booking=?", result.id));
    assert.equal(bookingContact(booking()).meeting?.url, undefined);
    assert.ok(
      !JSON.stringify(bookingContact(booking()).guest).includes(hostUrl),
    );
  }
  Object.assign(event, { location: hostUrl, nativeConference: false });
  await resumed.execute(result.operation);
  const view = await resumed.view(booking(), false);
  assert.deepEqual(view.meeting, {
    method: "custom_url",
    source: "host_default",
    url: hostUrl,
  });
  assert.equal(view.conference, "not_applicable");
  assert.equal(provider.writes, 1);
  provider.afterWrite = undefined;
  const change = (kind: "move" | "cancel" | "repair") =>
    resumed.submit(
      {
        ...input(90),
        kind,
        guest: undefined,
        booking: result.id,
        version: booking().version,
      },
      "owner",
      "",
      ok,
    );
  await assert.rejects(change("repair"), /repair_not_applicable/);
  assert.equal((await change("move")).phase, "done");
  assert.equal(provider.events.get(booking().event)?.location, hostUrl);
  assert.equal((await change("cancel")).phase, "done");
  resumed.redact(result.id, "owner");
  assert.doesNotMatch(JSON.stringify(booking()), /room.example/);
});

test("retained history with erased contact data cannot relabel or repair an external meeting", async () => {
  const { db, ledger, input } = fixture(),
    settings = db.config();
  settings.file.links[0].config.meeting = {
    method: "custom_url",
    url: hostUrl,
    allowGuestOverride: false,
  };
  db.save(settings.file, settings.revision, "owner", "setup");
  const result = await ledger.submit(input(), "g", "s", ok);
  db.run(
    "UPDATE bookings SET start=? WHERE id=?",
    Date.now() - 400 * 86400000,
    result.id,
  );
  ledger.sweepRetention(Date.now());
  const b = ledger.booking(result.id)!;
  assert.equal(b.state, "confirmed");
  assert.equal(b.guest, "{}");
  assert.equal(bookingContact(b).meeting, undefined);
  const request = crypto.randomUUID();
  await assert.rejects(
    ledger.submit(
      {
        kind: "repair",
        request,
        link: b.link,
        booking: b.id,
        version: b.version,
        revision: 1,
        confirmed: true,
      },
      "owner",
      "",
      ok,
    ),
    /repair_not_applicable/,
  );
  assert.equal(ledger.operation(request), undefined);
});

test("legacy pending booking resumes and replays its persisted pre-meeting fingerprint", async () => {
  const { db, input, ledger, provider } = fixture();
  const m = input(),
    id = crypto.randomUUID(),
    event = id.replaceAll("-", "");
  const fp = await digest(canonical(m));
  db.run(
    "INSERT INTO bookings(id,link,version,state,start,duration,before,after,destination,event,guest,snapshot,salt,manage,status,etag,meet,ended) VALUES(?,?,1,'pending',?,30,0,0,'destination',?,?,?,'salt','manage','status','','',NULL)",
    id,
    m.link,
    m.start!,
    event,
    JSON.stringify(m.guest),
    JSON.stringify({ title: "Legacy" }),
  );
  db.run("INSERT INTO holds VALUES(?,?,?,30,0,0)", id, m.link, m.start!);
  db.run(
    "INSERT INTO ops(id,booking,kind,actor,fingerprint,target,revision,phase,attempt,due) VALUES(?,?,'create','draft',?,?,?,'intent',0,0)",
    m.request,
    id,
    fp,
    m.start!,
    m.revision,
  );
  provider.events.set(event, {
    id: event,
    booking: id,
    op: m.request,
    start: m.start!,
    end: m.start! + 30 * 60000,
    email: m.guest!.email,
    etag: "retry",
    meet: "",
    conference: "pending",
    cancelled: false,
  });
  await ledger.execute(m.request);
  assert.deepEqual(await ledger.submit(m, "draft", "status", ok), {
    id,
    operation: m.request,
    phase: "done",
  });
  const view = await ledger.view(ledger.booking(id)!, false);
  assert.equal(view.meeting?.method, "google_meet");
  assert.equal(view.conference, "pending");
  assert.equal(db.rows("SELECT * FROM holds").length, 1);
  assert.equal(provider.writes, 0);
});
