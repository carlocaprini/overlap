import assert from "node:assert/strict";
import test from "node:test";
import ICAL from "ical.js";
import { calendarFile } from "../src/ui/calendar-file";

const receipt = {
  id: "c".repeat(64),
  version: 3,
  state: "confirmed",
  operation: { phase: "done" },
  start: Date.parse("2027-10-31T00:45:00Z"),
  duration: 60,
  meet: "https://meet.google.com/aaa-bbbb-ccc",
  management: "private-fragment",
  email: "guest@example.invalid",
  title: "Private, title\nATTENDEE:example",
};

test("calendar fallback uses the verified elapsed interval and only public calendar fields", () => {
  const file = calendarFile(receipt, "it", receipt.start)!;
  assert.ok(file.endsWith("\r\n"));
  assert.ok(file.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  assert.doesNotMatch(file, /private|@example|ATTENDEE/i);
  const event = (file: string) =>
    new ICAL.Component(ICAL.parse(file)).getFirstSubcomponent("vevent")!;
  const original = event(file),
    moved = event(
      calendarFile(
        {
          ...receipt,
          version: 4,
          start: receipt.start + 86400000,
          meet: "https://meet.google.com/aaa-bbbb-ccc?secret=private",
        },
        "en",
        receipt.start,
      )!,
    );
  assert.equal(original.getFirstPropertyValue("summary"), "Appuntamento");
  assert.equal(
    original.getFirstPropertyValue("dtstart")!.toString(),
    "2027-10-31T00:45:00Z",
  );
  assert.equal(
    original.getFirstPropertyValue("dtend")!.toString(),
    "2027-10-31T01:45:00Z",
  );
  assert.equal(original.getFirstPropertyValue("url"), receipt.meet);
  assert.equal(moved.getFirstPropertyValue("url"), null);
  assert.equal(
    moved.getFirstPropertyValue("uid"),
    original.getFirstPropertyValue("uid"),
  );
  assert.equal(
    moved.getFirstPropertyValue("dtstart")!.toString(),
    "2027-11-01T00:45:00Z",
  );
  for (const change of [
    { state: "cancelled" },
    { state: "pending" },
    { operation: { kind: "create", phase: "failed" } },
    { operation: { phase: "intent" } },
    { operation: { phase: "review" } },
    { operation: undefined },
    { id: "bad\nUID:another" },
  ])
    assert.equal(calendarFile({ ...receipt, ...change }, "en", 0), null);
});

test("external meeting URI and location survive UTF-8 folding and text escaping", () => {
  const url =
    "https://room.example.invalid/r?key=" + "é,;".repeat(90) + "#join";
  const app = {
    ...receipt,
    meet: "",
    meeting: {
      method: "custom_url" as const,
      source: "guest_override" as const,
      url,
    },
  };
  const file = calendarFile(app, "en", 0)!;
  assert.ok(file.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  const event = new ICAL.Component(ICAL.parse(file)).getFirstSubcomponent(
    "vevent",
  )!;
  assert.equal(event.getFirstPropertyValue("url"), new URL(url).href);
  assert.equal(event.getFirstPropertyValue("location"), url);
  app.meeting.url += "\r\nATTENDEE:bad";
  assert.doesNotMatch(calendarFile(app, "en", 0)!, /ATTENDEE|LOCATION:|URL:/);
});

test("physical location and instructions are escaped and round-trip", () => {
  const file = calendarFile(
    {
      ...receipt,
      meet: "",
      meeting: {
        method: "in_person",
        source: "host_default",
        venue: "Example, Hall",
        address: "1 Example Street",
        instructions: "First; then\nsecond",
      },
    },
    "en",
    0,
  )!;
  const event = new ICAL.Component(ICAL.parse(file)).getFirstSubcomponent(
    "vevent",
  )!;
  assert.equal(
    event.getFirstPropertyValue("location"),
    "Example, Hall\n1 Example Street",
  );
  assert.equal(
    event.getFirstPropertyValue("description"),
    "First; then\nsecond",
  );
  assert.equal(event.getFirstPropertyValue("url"), null);
  assert.equal(
    calendarFile({ ...receipt, exportAllowed: false }, "en", 0),
    null,
  );
});
