import { test } from "node:test";
import assert from "node:assert/strict";
import { Google } from "../src/providers/calendar";
import {
  GoogleFocus,
  verifiesFocusEvent,
  verifiesFocusTombstone,
  type FocusEventIntent,
} from "../src/providers/focus-google";

const input: FocusEventIntent = {
  id: "abcd1234",
  block: "block",
  operation: "op",
  destination: "selected",
  start: Date.parse("2026-03-23T09:00:00Z"),
  duration: 45,
  title: "Focus time",
  objective: "Synthetic objective",
  etag: '"v1"',
};

test("Google focus write has no invite fields and accepts the intrinsic organizer on readback", async (t) => {
  const calls: { url: string; init: RequestInit }[] = [];
  let response = new Response(null, { status: 201 });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response;
  });
  const provider = new GoogleFocus(new Google("synthetic"));
  await provider.write("create", input);
  assert.match(calls[0].url, /sendUpdates=none/);
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.visibility, "private");
  assert.equal(body.transparency, "opaque");
  assert.equal(body.attendees, undefined);
  assert.equal(body.organizer, undefined);
  assert.equal(body.conferenceData, undefined);
  response = Response.json({
    id: input.id,
    status: "confirmed",
    etag: '"v1"',
    summary: input.title,
    description: input.objective,
    visibility: "private",
    transparency: "opaque",
    start: body.start,
    end: body.end,
    extendedProperties: body.extendedProperties,
    organizer: { self: true },
  });
  const observed = await provider.observe(input);
  assert.equal(observed?.safeParticipants, true);
  assert.equal(observed?.private, true);
  assert.equal(observed?.opaque, true);
  assert.equal(observed?.conference, false);
  assert.equal(observed?.start, input.start);
  assert.equal(observed?.end, input.start + input.duration * 60000);
  assert.equal(observed?.operation, input.operation);
  assert.equal(verifiesFocusEvent(observed, input), true);
  response = new Response(JSON.stringify(body), { status: 206 });
  await assert.rejects(provider.observe(input), /provider_unavailable/);
});

test("focus verification fails closed on hidden attendees, event location and ambiguous timestamps", async (t) => {
  let event: Record<string, unknown> = {
    id: input.id,
    status: "confirmed",
    etag: input.etag,
    summary: input.title,
    description: input.objective,
    visibility: "private",
    transparency: "opaque",
    start: { dateTime: new Date(input.start).toISOString() },
    end: {
      dateTime: new Date(input.start + input.duration * 60000).toISOString(),
    },
    organizer: { self: true },
    extendedProperties: {
      private: { overlapFocus: input.block, overlapOperation: input.operation },
    },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(event));
  const provider = new GoogleFocus(new Google("synthetic"));
  assert.equal(verifiesFocusEvent(await provider.observe(input), input), true);
  for (const patch of [
    { attendeesOmitted: true },
    { endTimeUnspecified: true },
    { endTimeUnspecified: "false" },
    { recurrence: ["RRULE:FREQ=DAILY"] },
    { recurringEventId: "series" },
    { originalStartTime: { dateTime: "2026-03-23T09:00:00Z" } },
    { status: "tentative" },
    { attendeesOmitted: "true" },
    { organizer: "" },
    { conferenceData: null },
    { location: null },
    { attendees: {} },
    { location: "https://example.invalid/meeting" },
    { etag: 'W/"weak"' },
    { start: { dateTime: "2026-03-23T09:00:00" } },
  ]) {
    const original = event;
    event = { ...original, ...patch };
    assert.equal(
      verifiesFocusEvent(await provider.observe(input), input),
      false,
    );
    event = original;
  }
  for (const etag of ["", "*", 'W/"weak"'])
    await assert.rejects(
      provider.write("cancel", { ...input, etag }),
      /revision_required/,
    );
});

test("Google focus readback rejects untrusted participants and writes use preconditions", async (t) => {
  const calls: RequestInit[] = [];
  let response = Response.json({
    id: input.id,
    status: "confirmed",
    organizer: { self: false },
    attendees: [{ email: "guest@example.invalid" }],
    conferenceData: {},
  });
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      calls.push(init);
      return response;
    },
  );
  const provider = new GoogleFocus(new Google("synthetic"));
  const observed = await provider.observe(input);
  assert.equal(observed?.safeParticipants, false);
  assert.equal(observed?.conference, true);
  response = new Response(null, { status: 412 });
  await assert.rejects(provider.write("move", input), /prior_event_changed/);
  assert.equal(new Headers(calls.at(-1)?.headers).get("If-Match"), input.etag);
  response = new Response(
    JSON.stringify({ error: { errors: [{ reason: "rateLimitExceeded" }] } }),
    { status: 403, headers: { "Retry-After": "60" } },
  );
  await assert.rejects(provider.write("create", input), (error: unknown) => {
    assert.ok(error instanceof Error && "retryAt" in error);
    assert.ok(Number(error.retryAt) > Date.now());
    return true;
  });
});

test("external deletion requires a fully identified Google tombstone", async (t) => {
  let event: Record<string, unknown> = {
    id: input.id,
    status: "cancelled",
    etag: input.etag,
    summary: input.title,
    description: input.objective,
    visibility: "private",
    transparency: "opaque",
    start: { dateTime: new Date(input.start).toISOString() },
    end: {
      dateTime: new Date(input.start + input.duration * 60000).toISOString(),
    },
    organizer: { self: true },
    extendedProperties: {
      private: { overlapFocus: input.block, overlapOperation: input.operation },
    },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(event));
  const provider = new GoogleFocus(new Google("synthetic"));
  assert.equal(
    verifiesFocusTombstone(await provider.observe(input), input),
    true,
  );
  for (const patch of [
    { extendedProperties: {} },
    { status: "confirmed" },
    { attendeesOmitted: true },
    { etag: 'W/"weak"' },
    { end: undefined },
    { organizer: { self: false } },
  ]) {
    const original = event;
    event = { ...original, ...patch };
    assert.equal(
      verifiesFocusTombstone(await provider.observe(input), input),
      false,
    );
    event = original;
  }
  assert.equal(verifiesFocusTombstone(null, input), false);
});

test("Google focus coverage excludes only the verified managed occurrence", async (t) => {
  const managed = {
    id: input.id,
    etag: input.etag,
    status: "confirmed",
    visibility: "private",
    start: { dateTime: new Date(input.start).toISOString() },
    end: {
      dateTime: new Date(input.start + input.duration * 60000).toISOString(),
    },
    extendedProperties: {
      private: { overlapFocus: input.block, overlapOperation: input.operation },
    },
  };
  let items: Record<string, unknown>[] = [
    managed,
    {
      id: "other",
      status: "confirmed",
      start: { dateTime: new Date(input.start).toISOString() },
      end: {
        dateTime: new Date(input.start + input.duration * 60000).toISOString(),
      },
    },
    { id: "free", status: "confirmed", transparency: "transparent" },
    {
      id: "all-day",
      status: "confirmed",
      start: { date: "2026-03-23" },
      end: { date: "2026-03-24" },
    },
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ accessRole: "owner", timeZone: "UTC", items }),
  );
  const provider = new GoogleFocus(new Google("synthetic"));
  const range: [number, number] = [
    input.start,
    input.start + input.duration * 60000,
  ];
  assert.deepEqual(await provider.busyExcluding(input, range), [
    range,
    [Date.parse("2026-03-23T00:00:00Z"), Date.parse("2026-03-24T00:00:00Z")],
  ]);
  items = [{ ...managed, etag: '"changed"' }];
  await assert.rejects(
    provider.busyExcluding(input, range),
    /prior_event_changed/,
  );
  items = [{ ...managed, attendees: [{ email: "guest@example.invalid" }] }];
  await assert.rejects(
    provider.busyExcluding(input, range),
    /prior_event_changed/,
  );
  items = [{ ...managed, endTimeUnspecified: "false" }];
  await assert.rejects(provider.busyExcluding(input, range), /incomplete_busy/);
  items = [{ id: "hidden", status: "confirmed" }];
  await assert.rejects(provider.busyExcluding(input, range), /incomplete_busy/);
});

test("Google 503 write outcomes remain uncertain with or without Retry-After", async (t) => {
  const { ProviderThrottle, RejectedWrite } =
    await import("../src/providers/calendar");
  let retry = false;
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(null, {
        status: 503,
        headers: retry ? { "Retry-After": "60" } : {},
      }),
  );
  const adapter = new GoogleFocus(new Google("synthetic"));
  await assert.rejects(
    adapter.write("create", input),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof RejectedWrite) &&
      error.message === "write_uncertain",
  );
  retry = true;
  await assert.rejects(
    adapter.write("create", input),
    (error: unknown) =>
      error instanceof ProviderThrottle && error.retryAt > Date.now(),
  );
});
