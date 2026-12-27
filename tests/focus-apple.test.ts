import { test } from "node:test";
import assert from "node:assert/strict";
import { Apple } from "../src/providers/calendar";

const calendar = "https://caldav.icloud.com/synthetic/";
const xml = (privileges: string, components = '<c:comp name="VEVENT"/>') =>
  `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>${calendar}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:current-user-privilege-set>${privileges}</d:current-user-privilege-set><c:supported-calendar-component-set>${components}</c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
const privilege = (name: string) => `<d:privilege><d:${name}/></d:privilege>`;

test("Apple focus destination requires explicit privileges and VEVENT support", async (t) => {
  let body = xml(
    ["read", "bind", "unbind", "write-content"].map(privilege).join(""),
  );
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(body, { status: 207 }),
  );
  const apple = new Apple("synthetic@example.invalid", "synthetic");
  assert.equal(await apple.focusEligible(calendar), true);
  body = xml(privilege("read"));
  assert.equal(await apple.focusEligible(calendar), false);
  body = xml(privilege("read") + privilege("write"));
  assert.equal(await apple.focusEligible(calendar), true);
  body = xml(privilege("read") + privilege("write") + "<d:malformed/>");
  await assert.rejects(apple.focusEligible(calendar), /incomplete_directory/);
  body = xml(
    "<d:privilege><d:read/><d:bind/><d:unbind/><d:write-content/></d:privilege>",
  );
  await assert.rejects(apple.focusEligible(calendar), /incomplete_directory/);
  for (const bad of [
    '<d:privilege><d:write/><x:bogus xmlns:x="https://example.invalid/ns"/></d:privilege>',
    '<d:privilege><d:write><x:bogus xmlns:x="https://example.invalid/ns"/></d:write></d:privilege>',
  ]) {
    body = xml(privilege("read") + bad);
    await assert.rejects(apple.focusEligible(calendar), /incomplete_directory/);
  }
  body = xml(privilege("read") + privilege("write"), '<c:comp name="VTODO"/>');
  await assert.rejects(apple.focusEligible(calendar), /incomplete_directory/);
  body = xml(
    privilege("read") +
      '<x:privilege xmlns:x="https://example.invalid/ns"><x:write/></x:privilege>',
  );
  await assert.rejects(apple.focusEligible(calendar), /incomplete_directory/);
});

test("Apple object requests bind writes to an eligible collection and conditional headers", async (t) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const body = xml(
    ["read", "bind", "unbind", "write-content"].map(privilege).join(""),
  );
  let resourceDenied = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (init.method === "PROPFIND")
      return new Response(
        (url.endsWith(".ics") && resourceDenied
          ? xml(privilege("read"))
          : body
        ).replace(calendar, url),
        { status: 207 },
      );
    return new Response(null, {
      status: 307,
      headers: { Location: "https://example.invalid/" },
    });
  });
  const apple = new Apple("synthetic@example.invalid", "synthetic");
  const id = "abcd1234-abcd-1234";
  const create = await apple.focusObjectRequest(calendar, id, "PUT", {
    create: true,
    body: "synthetic",
  });
  assert.equal(create.status, 307);
  assert.equal(calls.length, 2);
  assert.equal(new Headers(calls[1].init.headers).get("If-None-Match"), "*");
  assert.equal(calls[1].init.redirect, "manual");
  await apple.focusObjectRequest(calendar, id, "DELETE", { etag: '"v1"' });
  assert.equal(new Headers(calls.at(-1)?.init.headers).get("If-Match"), '"v1"');
  resourceDenied = true;
  const before = calls.length;
  await assert.rejects(
    apple.focusObjectRequest(calendar, id, "DELETE", { etag: '"v1"' }),
    /destination_not_writable/,
  );
  assert.ok(
    calls.slice(before).every((call) => call.init.method === "PROPFIND"),
  );
  await assert.rejects(
    apple.focusObjectRequest(calendar, id, "DELETE", { etag: "*" }),
    /revision_required/,
  );
  await assert.rejects(
    apple.focusObjectRequest(calendar, "../escape", "GET"),
    /invalid_event_id/,
  );
});

test("Apple focus writes and observes conditional private events over synthetic HTTP", async (t) => {
  const { AppleFocus, verifiesAppleFocus } =
    await import("../src/providers/focus-apple");
  const permissions = xml(
    ["read", "bind", "unbind", "write-content"].map(privilege).join(""),
  );
  let stored = "";
  let etag = '"v1"';
  let partial = false;
  const requests: { method: string; headers: Headers; body: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const method = String(init.method),
      headers = new Headers(init.headers),
      content = String(init.body ?? "");
    requests.push({ method, headers, body: content });
    if (method === "PROPFIND")
      return new Response(permissions.replace(calendar, url), { status: 207 });
    if (method === "GET")
      return stored
        ? new Response(stored, {
            status: partial ? 206 : 200,
            headers: { ETag: etag },
          })
        : new Response(null, { status: 404 });
    if (method === "PUT") {
      if (stored && headers.get("If-None-Match") === "*")
        return new Response(null, { status: 412 });
      if (stored && headers.get("If-Match") !== etag)
        return new Response(null, { status: 412 });
      stored = content;
      etag = stored.includes("20260323T110000Z") ? '"v2"' : '"v1"';
      return new Response(null, { status: 201 });
    }
    if (method === "DELETE" && headers.get("If-Match") === etag) {
      stored = "";
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 412 });
  });
  const adapter = new AppleFocus(
    new Apple("synthetic@example.invalid", "synthetic"),
  );
  const intent = {
    resource: "abcd1234-abcd-1234",
    block: "block",
    operation: "create",
    calendar,
    start: Date.parse("2026-03-23T09:00:00Z"),
    duration: 30,
    title: "Focus, privately",
    objective: "Line one\nLine two; safe",
    created: Date.parse("2026-03-20T00:00:00Z"),
    etag: "",
  };
  await adapter.write("create", intent);
  assert.match(stored, /CLASS:PRIVATE/);
  assert.match(stored, /TRANSP:OPAQUE/);
  assert.doesNotMatch(stored, /(?:ORGANIZER|ATTENDEE|METHOD):/);
  assert.equal(
    requests.find((r) => r.method === "PUT")?.headers.get("If-None-Match"),
    "*",
  );
  const first = await adapter.observe(intent);
  assert.equal(verifiesAppleFocus(first, intent), true);
  partial = true;
  await assert.rejects(adapter.observe(intent), /provider_unavailable/);
  partial = false;
  const original = stored;
  for (const extra of [
    "STATUS:CONFIRMED\r\nSTATUS:CANCELLED\r\n",
    "DURATION:PT30M\r\n",
    "ORGANIZER:mailto:someone@example.invalid\r\n",
    "ATTENDEE:mailto:someone@example.invalid\r\n",
  ]) {
    stored = original.replace("END:VEVENT", extra + "END:VEVENT");
    assert.equal(
      verifiesAppleFocus(await adapter.observe(intent), intent),
      false,
    );
  }
  stored = original;
  const move = {
    ...intent,
    operation: "move",
    start: Date.parse("2026-03-23T11:00:00Z"),
    etag: first!.etag,
  };
  await assert.rejects(
    adapter.write("move", move, {
      expected: intent,
      observation: {
        ...first!,
        source: original.replace(
          "END:VEVENT",
          "ATTENDEE:mailto:someone@example.invalid\r\nEND:VEVENT",
        ),
      },
    }),
    /prior_event_changed/,
  );
  await adapter.write("move", move, { expected: intent, observation: first! });
  const moved = await adapter.observe(move);
  assert.equal(verifiesAppleFocus(moved, move), true);
  assert.equal(
    requests
      .filter((r) => r.method === "PUT")
      .at(-1)
      ?.headers.get("If-Match"),
    first!.etag,
  );
  await adapter.write(
    "cancel",
    { ...move, etag: moved!.etag },
    { expected: move, observation: moved! },
  );
  assert.equal(await adapter.observe(move), null);
});

test("Apple rejects privilege evidence redirected to another trusted resource", async (t) => {
  const id = "abcd1234-abcd-1234";
  const resource = calendar + id + ".ics";
  const alternate = calendar + "different-resource.ics";
  const privileges = xml(
    ["read", "bind", "unbind", "write-content"].map(privilege).join(""),
  );
  let redirectCollection = true;
  const calls: { url: string; method: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method) });
    if (
      (redirectCollection && url === calendar) ||
      (!redirectCollection && url === resource)
    )
      return new Response(null, {
        status: 307,
        headers: { Location: alternate },
      });
    return new Response(privileges.replace(calendar, url), { status: 207 });
  });
  const apple = new Apple("synthetic@example.invalid", "synthetic");
  await assert.rejects(
    apple.focusObjectRequest(calendar, id, "PUT", {
      create: true,
      body: "synthetic",
    }),
    /incomplete_directory/,
  );
  assert.ok(calls.every((call) => call.method === "PROPFIND"));
  calls.length = 0;
  redirectCollection = false;
  await assert.rejects(
    apple.focusObjectRequest(calendar, id, "PUT", {
      etag: '"v1"',
      body: "synthetic",
    }),
    /incomplete_directory/,
  );
  assert.ok(calls.every((call) => call.method === "PROPFIND"));
});

test("Apple rejects conflicting duplicate privilege properties for collection and object", async (t) => {
  const all = ["read", "bind", "unbind", "write-content"]
    .map(privilege)
    .join("");
  const duplicated = (href: string) =>
    xml(privilege("read"))
      .replace(calendar, href)
      .replace(
        "</d:response>",
        `<d:propstat><d:prop><d:current-user-privilege-set>${all}</d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      );
  let duplicateCollection = true;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(String(init.method));
    const body =
      duplicateCollection || url.endsWith(".ics")
        ? duplicated(url)
        : xml(all).replace(calendar, url);
    return new Response(body, { status: 207 });
  });
  const apple = new Apple("synthetic@example.invalid", "synthetic");
  const id = "abcd1234-abcd-1234";
  await assert.rejects(
    apple.focusObjectRequest(calendar, id, "PUT", {
      create: true,
      body: "synthetic",
    }),
    /incomplete_directory/,
  );
  duplicateCollection = false;
  await assert.rejects(
    apple.focusObjectRequest(calendar, id, "DELETE", { etag: '"v1"' }),
    /incomplete_directory/,
  );
  assert.ok(calls.every((method) => method === "PROPFIND"));
});

test("lost Apple create response is observed without creating a duplicate resource", async (t) => {
  const { AppleFocus, verifiesAppleFocus } =
    await import("../src/providers/focus-apple");
  const permissions = xml(
    ["read", "bind", "unbind", "write-content"].map(privilege).join(""),
  );
  let body = "";
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.method === "PROPFIND")
      return new Response(permissions.replace(calendar, url), { status: 207 });
    if (init.method === "GET")
      return body
        ? new Response(body, { status: 200, headers: { ETag: '"v1"' } })
        : new Response(null, { status: 404 });
    if (init.method === "PUT") {
      writes++;
      if (body) return new Response(null, { status: 412 });
      body = String(init.body);
      throw new Error("synthetic response lost");
    }
    throw new Error("unexpected method");
  });
  const adapter = new AppleFocus(
    new Apple("synthetic@example.invalid", "synthetic"),
  );
  const intent = {
    resource: "abcd1234-abcd-1234",
    block: "block",
    operation: "create",
    calendar,
    start: Date.parse("2026-03-23T09:00:00Z"),
    duration: 30,
    title: "Focus",
    objective: "",
    created: Date.parse("2026-03-20T00:00:00Z"),
    etag: "",
  };
  await assert.rejects(
    adapter.write("create", intent),
    /synthetic response lost/,
  );
  assert.equal(verifiesAppleFocus(await adapter.observe(intent), intent), true);
  await assert.rejects(adapter.write("create", intent), /prior_event_changed/);
  assert.equal(writes, 2);
});

test("Apple focus coverage excludes only the recorded resource with the same ETag", async (t) => {
  const resource = "abcd1234-abcd-1234";
  const start = Date.parse("2026-03-23T09:00:00Z"),
    end = start + 45 * 60000;
  const data = (uid: string) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      `UID:${uid}`,
      "DTSTART:20260323T090000Z",
      "DTEND:20260323T094500Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
  const row = (name: string, etag: string) =>
    `<d:response><d:href>/synthetic/${name}.ics</d:href><d:propstat><d:prop><d:getetag>${etag}</d:getetag><c:calendar-data>${data(name)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  let body = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${row(resource, '"v1"')}${row("other-event", '"v2"')}</d:multistatus>`;
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(body, { status: 207 }),
  );
  const apple = new Apple("synthetic@example.invalid", "synthetic");
  assert.deepEqual(
    await apple.busy([calendar], [start, end], "UTC", {
      calendar,
      resource,
      etag: '"v1"',
    }),
    [[start, end]],
  );
  body = body.replace('"v1"', '"changed"');
  await assert.rejects(
    apple.busy([calendar], [start, end], "UTC", {
      calendar,
      resource,
      etag: '"v1"',
    }),
    /incomplete_busy/,
  );
});

test("Apple 503 write outcomes remain uncertain with or without Retry-After", async (t) => {
  const { AppleFocus } = await import("../src/providers/focus-apple");
  const { ProviderThrottle, RejectedWrite } =
    await import("../src/providers/calendar");
  const permissions = xml(
    ["read", "bind", "unbind", "write-content"].map(privilege).join(""),
  );
  let retry = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) =>
    init.method === "PROPFIND"
      ? new Response(permissions.replace(calendar, url), { status: 207 })
      : new Response(null, {
          status: 503,
          headers: retry ? { "Retry-After": "60" } : {},
        }),
  );
  const adapter = new AppleFocus(
    new Apple("synthetic@example.invalid", "synthetic"),
  );
  const intent = {
    resource: "abcd1234-abcd-1234",
    block: "block",
    operation: "create",
    calendar,
    start: Date.parse("2026-03-23T09:00:00Z"),
    duration: 30,
    title: "Focus",
    objective: "",
    created: Date.parse("2026-03-20T00:00:00Z"),
    etag: "",
  };
  await assert.rejects(
    adapter.write("create", intent),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof RejectedWrite) &&
      error.message === "write_uncertain",
  );
  retry = true;
  await assert.rejects(
    adapter.write("create", intent),
    (error: unknown) =>
      error instanceof ProviderThrottle && error.retryAt > Date.now(),
  );
});
