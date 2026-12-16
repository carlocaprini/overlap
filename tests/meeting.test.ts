import test from "node:test";
import assert from "node:assert/strict";
import { defaultLink, linkSchema } from "../src/domain/config";
import { meetingUrl } from "../src/domain/meeting";
import { Ledger, bookingContact } from "../src/runtime/bookings";
import { fixture } from "./support";

const ok = () => {};
const hostUrl = "https://room.example.invalid/host?token=sample";
const guestUrl = "https://room.example.invalid/guest?token=sample#join";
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
  file.links[0].config.meeting.allowGuestOverride = true;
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
    assert.equal(bookingContact(booking()).meeting.url, undefined);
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
