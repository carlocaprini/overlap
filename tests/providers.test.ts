import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Google,
  Apple,
  trustedApple,
  expandedBusy,
  type EventIntent,
} from "../src/providers/calendar";
import { Connections } from "../src/runtime/connections";
import { random } from "../src/runtime/security";
import { store } from "./support";
const range: [number, number] = [
  Date.parse("2026-03-29T00:00Z"),
  Date.parse("2026-03-30T00:00Z"),
];
function ics(lines: string[]) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:synthetic",
    ...lines,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}
test("FreeBusy requires full selected calendar coverage and valid bounds", async (t) => {
  let calendars: Record<string, unknown> = { a: { busy: [] }, b: { busy: [] } };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      timeMin: new Date(range[0]),
      timeMax: new Date(range[1]),
      calendars,
    }),
  );
  const g = new Google("fixture");
  assert.deepEqual(await g.busy(["a", "b"], range), []);
  calendars = { a: { busy: [] } };
  await assert.rejects(g.busy(["a", "b"], range), /incomplete_busy/);
  calendars = { a: { busy: [], errors: ["missing"] } };
  await assert.rejects(g.busy(["a"], range), /incomplete_busy/);
  calendars = { a: { busy: [{ start: "?", end: "?" }] } };
  await assert.rejects(g.busy(["a"], range), /incomplete_busy/);
});
test("owned Google writes set stable event and conference IDs, conditional ETag and attendee updates", async (t) => {
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (u: string, o: RequestInit) => {
    calls.push({ url: u, init: o });
    return new Response(null, { status: 204 });
  });
  const intent: EventIntent = {
    booking: "b",
    id: "abcd1234",
    op: "request",
    destination: "original",
    guest: {
      name: "Guest",
      email: "guest@example.invalid",
      note: "private note",
      locale: "en",
      zone: "UTC",
    },
    title: "Discussion",
    description: "Manage",
    start: range[0],
    duration: 30,
    etag: "initial",
  };
  for (const kind of ["create", "move", "cancel", "repair"])
    await new Google("fixture").write(kind, intent);
  assert.ok(
    calls.every(
      (c) =>
        c.url.includes("original/events") && c.url.includes("sendUpdates=all"),
    ),
  );
  const insert = JSON.parse(String(calls[0].init.body));
  assert.equal(insert.id, intent.id);
  assert.equal(insert.summary, intent.title);
  assert.equal(insert.conferenceData.createRequest.requestId, intent.op);
  assert.ok(!JSON.stringify(insert).includes("private note"));
  for (const c of calls.slice(1))
    assert.equal(new Headers(c.init.headers).get("If-Match"), "initial");
  assert.ok(!JSON.parse(String(calls[1].init.body)).attendees);
  const externalUrl = "https://room.example.invalid/join?room=x&key=y#enter";
  await new Google("fixture").write("create", { ...intent, externalUrl });
  const external = JSON.parse(String(calls.at(-1)!.init.body));
  assert.deepEqual(external.attendees, insert.attendees);
  assert.deepEqual(external.extendedProperties, insert.extendedProperties);
  assert.equal(external.location, externalUrl);
  assert.equal(external.conferenceData, undefined);
  assert.equal(
    external.description,
    "Manage\nJoin meeting\n" + externalUrl.replace("&", "&amp;"),
  );
  assert.match(calls.at(-1)!.url, /sendUpdates=all/);
  await assert.rejects(
    new Google("fixture").write("repair", { ...intent, externalUrl }),
    /repair_not_applicable/,
  );
  const physicalLocation = "Example Hall\n1 Example Street";
  await new Google("fixture").write("create", { ...intent, physicalLocation });
  const physical = JSON.parse(String(calls.at(-1)!.init.body));
  assert.equal(physical.location, physicalLocation);
  assert.equal(physical.description, intent.description);
  assert.equal(physical.conferenceData, undefined);
  await assert.rejects(
    new Google("fixture").write("repair", { ...intent, physicalLocation }),
    /repair_not_applicable/,
  );
});
test("Google observation retains actual external location and detects any native conference", async (t) => {
  const event = {
    id: "abc123",
    status: "confirmed",
    location: "https://room.example.invalid/observed",
    conferenceData: undefined as unknown,
    hangoutLink: undefined as unknown,
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(event));
  const adapter = new Google("fixture");
  const intent = { id: event.id, destination: "original" } as EventIntent;
  assert.equal((await adapter.observe(intent))?.location, event.location);
  assert.equal((await adapter.observe(intent))?.nativeConference, false);
  event.conferenceData = {
    createRequest: { status: { statusCode: "pending" } },
  };
  assert.equal((await adapter.observe(intent))?.nativeConference, true);
  event.conferenceData = undefined;
  event.hangoutLink = "https://meet.google.com/aaa-bbbb-ccc";
  assert.equal((await adapter.observe(intent))?.nativeConference, true);
});
test("Apple origin policy validates every hop and bounds multistatus", async (t) => {
  for (const url of [
    "https://example.invalid/x",
    "http://caldav.icloud.com",
    "https://caldav.icloud.com:8443",
    "https://user@caldav.icloud.com",
    "https://p01-caldav.icloud.com.example.invalid",
  ])
    assert.throws(() => trustedApple(url));
  const apple = new Apple("guest@example.invalid", "synthetic");
  let response = () =>
    new Response(null, {
      status: 302,
      headers: { Location: "https://example.invalid" },
    });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return response();
  });
  await assert.rejects(
    apple.busy(["https://caldav.icloud.com/test/"], range, "UTC"),
    /invalid_calendar_origin/,
  );
  assert.equal(calls, 1);
  response = () =>
    new Response(
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/test/event</d:href><d:propstat><d:status>HTTP/1.1 403 Forbidden</d:status><d:prop/></d:propstat></d:response></d:multistatus>',
      { status: 207 },
    );
  await assert.rejects(
    apple.busy(["https://caldav.icloud.com/test/"], range, "UTC"),
    /incomplete_busy/,
  );
  response = () =>
    new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 });
  assert.deepEqual(
    await apple.busy(["https://caldav.icloud.com/test/"], range, "UTC"),
    [],
  );
});
test("all-day dates follow the host clock over DST; transparency and cancellation do not block", () => {
  const lines = ["DTSTART;VALUE=DATE:20260329", "DTEND;VALUE=DATE:20260330"];
  const [[a, b]] = expandedBusy(ics(lines), "Europe/Rome");
  assert.equal(b - a, 23 * 3600000);
  assert.deepEqual(
    expandedBusy(ics([...lines, "TRANSP:TRANSPARENT"]), "UTC"),
    [],
  );
  assert.deepEqual(
    expandedBusy(ics([...lines, "STATUS:CANCELLED"]), "UTC"),
    [],
  );
});
test("one private identity per provider, opaque calendar ids and revision-fenced reconnect", async () => {
  const db = store(),
    connections = new Connections(db, {
      PUBLIC_ORIGIN: "https://example.invalid",
      CAPABILITY_KEY: random(),
      CREDENTIAL_KEY: random(),
    });
  const add = (id: string, n: number) =>
    connections.connect(
      "google",
      id,
      { write: true, refresh: "fixture-value" },
      [{ id: "fixture@example.invalid", owner: true, label: "Example" }],
      n,
      () => {},
    );
  await add("account", 0);
  await assert.rejects(add("second", 1), /account_conflict/);
  await assert.rejects(add("account", 0), /account_conflict/);
  const id = connections.list()[0].sources[0].id;
  assert.ok(!JSON.stringify(connections.list()).includes("@"));
  assert.ok(!connections.row("google")!.secret.includes("fixture-value"));
  await add("account", 1);
  assert.equal(connections.list()[0].sources[0].id, id);
  assert.equal(connections.external("google", id), "fixture@example.invalid");
});
test("bounded DAV recurrence replaces moved occurrences, excludes cancelled dates and accepts RDATE", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:series",
    "DTSTART;TZID=Europe/Rome:20260327T100000",
    "DTEND;TZID=Europe/Rome:20260327T103000",
    "RRULE:FREQ=DAILY;COUNT=4",
    "EXDATE;TZID=Europe/Rome:20260328T100000",
    "RDATE;TZID=Europe/Rome:20260402T100000",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:series",
    "RECURRENCE-ID;TZID=Europe/Rome:20260329T100000",
    "DTSTART;TZID=Europe/Rome:20260329T120000",
    "DTEND;TZID=Europe/Rome:20260329T123000",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const actual = expandedBusy(text, "UTC", [
    Date.parse("2026-03-26"),
    Date.parse("2026-04-04"),
  ])
    .map(([a]) => new Date(a).toISOString())
    .sort();
  assert.deepEqual(actual, [
    "2026-03-27T09:00:00.000Z",
    "2026-03-29T10:00:00.000Z",
    "2026-03-30T08:00:00.000Z",
    "2026-04-02T08:00:00.000Z",
  ]);
});

test("RDATE-only series includes DTSTART, observing exceptions and civil-day durations", () => {
  const bounds: [number, number] = [
    Date.UTC(2026, 9, 20),
    Date.UTC(2026, 9, 29),
  ];
  const base = [
    "DTSTART;TZID=Europe/Rome:20261022T120000",
    "DURATION:P1D",
    "RDATE;TZID=Europe/Rome:20261024T120000",
  ];
  const rows = expandedBusy(ics(base), "UTC", bounds);
  assert.deepEqual(rows, [
    [Date.UTC(2026, 9, 22, 10), Date.UTC(2026, 9, 23, 10)],
    [Date.UTC(2026, 9, 24, 10), Date.UTC(2026, 9, 25, 11)],
  ]);
  assert.deepEqual(
    expandedBusy(
      ics([...base, "EXDATE;TZID=Europe/Rome:20261022T120000"]),
      "UTC",
      bounds,
    ),
    rows.slice(1),
  );
  const hourly = expandedBusy(
    ics(base.map((v) => (v === "DURATION:P1D" ? "DURATION:PT24H" : v))),
    "UTC",
    bounds,
  );
  assert.equal(hourly[1][1] - hourly[1][0], 24 * 3600000);
});
test("detached nominal days and elapsed hours cross DST, instantaneous overrides release the original interval", () => {
  for (const [date, hours] of [
    ["20260328", 23],
    ["20261024", 25],
  ] as const) {
    const fields = [
      "RECURRENCE-ID;TZID=Europe/Rome:" + date + "T100000",
      "DTSTART;TZID=Europe/Rome:" + date + "T120000",
    ];
    for (const [duration, expected] of [
      ["PT24H", 24],
      ["P1D", hours],
    ] as const) {
      const [[a, b]] = expandedBusy(
        ics([...fields, "DURATION:" + duration]),
        "UTC",
      );
      assert.equal(b - a, expected * 3600000);
    }
    assert.deepEqual(expandedBusy(ics(fields), "UTC"), []);
  }
  assert.deepEqual(expandedBusy(ics(["DTSTART:20260328T120000Z"]), "UTC"), []);
  assert.throws(() =>
    expandedBusy(
      ics(["DTSTART:20260328T120000Z", "DTEND:20260328T110000Z"]),
      "UTC",
    ),
  );
});

test("explicit RDATE periods retain individual ends, elapsed durations and exceptions on an instantaneous master", () => {
  const text = ics([
    "DTSTART:20260328T090000Z",
    "RDATE;VALUE=PERIOD:20260328T100000Z/20260328T110000Z,20260328T130000Z/PT30M",
    "RDATE;VALUE=PERIOD:20260329T080000Z/PT2H",
    "EXDATE:20260329T080000Z",
  ]);
  const a = Date.UTC(2026, 2, 28, 10);
  assert.deepEqual(expandedBusy(text, "UTC", [a, a + 86400000]), [
    [a, a + 3600000],
    [a + 3 * 3600000, a + 3.5 * 3600000],
  ]);
  assert.throws(() =>
    expandedBusy(
      ics([
        "DTSTART:20260328T090000Z",
        "RDATE;VALUE=PERIOD:20260328T110000Z/20260328T100000Z",
      ]),
      "UTC",
    ),
  );
});

test("the inclusive UTC UNTIL is compared with the zoned recurrence instant", () => {
  const values = expandedBusy(
    ics([
      "DTSTART;TZID=Europe/Rome:20260105T100000",
      "DURATION:PT30M",
      "RRULE:FREQ=DAILY;UNTIL=20260107T090000Z",
    ]),
    "UTC",
    [Date.UTC(2026, 0, 4), Date.UTC(2026, 0, 10)],
  );
  assert.deepEqual(
    values,
    [5, 6, 7].map((d) => [
      Date.UTC(2026, 0, d, 9),
      Date.UTC(2026, 0, d, 9, 30),
    ]),
  );
});

test("normalize UTC exclusions once for an IANA series and reject malformed FreeBusy coverage", async (t) => {
  const intervals = expandedBusy(
    ics([
      "DTSTART;TZID=Europe/Rome:20260105T100000",
      "DURATION:PT30M",
      "RRULE:FREQ=HOURLY;COUNT=4",
      "EXDATE:20260105T110000Z",
    ]),
    "UTC",
    [Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 6)],
  );
  assert.deepEqual(
    intervals.map(([start]) => new Date(start).getUTCHours()),
    [9, 10, 12],
  );
  const google = new Google("sample");
  let row: unknown = { busy: [], errors: [] };
  t.mock.method(google, "request", async () =>
    Response.json({
      timeMin: new Date(range[0]).toISOString(),
      timeMax: new Date(range[1]).toISOString(),
      calendars: { first: { busy: [] }, second: row },
    }),
  );
  assert.deepEqual(await google.busy(["first", "second"], range), []);
  for (row of [
    { busy: [], errors: {} },
    { busy: [], errors: null },
    { busy: [], errors: "" },
    { busy: [{ start: "2026-02-31T12:00Z", end: "2026-03-05T13:00Z" }] },
  ]) {
    const checked: boolean[] = [];
    await assert.rejects(
      google.busy(["first", "second"], range, (_, valid) =>
        checked.push(valid),
      ),
      /incomplete_busy/,
    );
    assert.deepEqual(checked, [true, false]);
  }
});
test("Apple discovers an unnamed calendar, requires resource type and reads its report", async (t) => {
  const apple = new Apple("sample@example.invalid", "sample");
  let denied = false;
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (raw: string, req: RequestInit) => {
    const path = new URL(raw).pathname;
    requests.push(req.method + " " + path);
    const prop = (properties: string, code = 200) =>
      "<d:propstat><d:prop>" +
      properties +
      "</d:prop><d:status>HTTP/1.1 " +
      code +
      " Result</d:status></d:propstat>";
    const pathProp = (name: string, href: string) =>
      prop("<" + name + "><d:href>" + href + "</d:href></" + name + ">");
    const result =
      path === "/"
        ? pathProp("d:current-user-principal", "/principal/")
        : path === "/principal/"
          ? pathProp("c:calendar-home-set", "/calendars/")
          : path === "/calendars/"
            ? prop(
                "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>",
                denied ? 403 : 200,
              ) + prop("<d:displayname/>", 404)
            : "";
    const href = path === "/calendars/" ? "/calendars/available/" : path;
    return new Response(
      '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
        (result
          ? "<d:response><d:href>" +
            href +
            "</d:href>" +
            result +
            "</d:response>"
          : "") +
        "</d:multistatus>",
      { status: 207 },
    );
  });
  const [calendar] = await apple.discover();
  assert.equal(calendar.label, "Calendar");
  assert.deepEqual(await apple.busy([calendar.id], range, "UTC"), []);
  assert.deepEqual(requests, [
    "PROPFIND /",
    "PROPFIND /principal/",
    "PROPFIND /calendars/",
    "REPORT /calendars/available/",
  ]);
  denied = true;
  await assert.rejects(apple.discover(), /incomplete_busy/);
});

test("a missing civil hour does not consume a counted recurrence", () => {
  const text = ics([
    "DTSTART;TZID=Europe/Rome:20260328T023000",
    "DURATION:PT30M",
    "RRULE:FREQ=DAILY;COUNT=3",
  ]);
  const starts = expandedBusy(text, "UTC", [
    Date.UTC(2026, 2, 28),
    Date.UTC(2026, 3, 2),
  ]).map(([v]) => new Date(v).toISOString());
  assert.deepEqual(starts, [
    "2026-03-28T01:30:00.000Z",
    "2026-03-30T00:30:00.000Z",
    "2026-03-31T00:30:00.000Z",
  ]);
});
