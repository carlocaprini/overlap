import { catalog } from "../src/mcp/tools";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support";
import { Connections } from "../src/runtime/connections";
import { Ledger } from "../src/runtime/bookings";
import { scopes } from "../src/providers/calendar";
import { random } from "../src/runtime/security";
const ok = () => {};
test("selected Google and Apple sources protect display and commit; historical destinations remain authoritative", async (t) => {
  const { db, id, input } = fixture();
  db.run("DELETE FROM connections");
  const env = {
    PUBLIC_ORIGIN: "https://example.invalid",
    CAPABILITY_KEY: random(),
    CREDENTIAL_KEY: random(),
    GOOGLE_CLIENT_ID: "sample-client",
    GOOGLE_CLIENT_SECRET: "sample-secret",
  };
  const service = new Connections(db, env, (destination) =>
      ledger.requiredSourceFailed(destination),
    ),
    google = ["original", "new", "shared"].map((id) => ({
      id,
      label: id,
      owner: id !== "shared",
    }));
  const sources = ["selected", "idle"].map((id) => ({
    id: "https://caldav.icloud.com/" + id + "/",
    label: id,
    owner: false,
  }));
  const ledger = new Ledger(
    db,
    env.CAPABILITY_KEY,
    env.PUBLIC_ORIGIN,
    (d) => service.provider(d),
    async () => {},
  );

  await service.connect(
    "google",
    "account",
    { write: true, access: "synthetic", expires: Date.now() + 3600000 },
    google,
    0,
    ok,
  );

  await service.connect(
    "icloud",
    "sample@example.invalid",
    { password: "synthetic" },
    sources,
    0,
    ok,
  );
  const local = (provider: string, label: string) =>
    service
      .list()
      .find((row) => row.provider === provider)!
      .sources.find((s) => s.label === label)!.id;
  const { file, revision } = db.config();
  file.host.calendars = {
    destination: local("google", "original"),
    google: [local("google", "shared")],
    icloud: [local("icloud", "selected")],
  };
  db.save(file, revision, "owner", "select");
  const m = input(),
    start = m.start!,
    stamp = (n: number) =>
      new Date(n)
        .toISOString()
        .replaceAll("-", "")
        .replaceAll(":", "")
        .replace(".000", "");
  let directoryGate: (() => Promise<void>) | undefined;
  let firstFreeBusy: (() => Promise<void>) | undefined;
  let blockApple: (() => Promise<void>) | undefined;
  let appleCalls = 0,
    appleMode = "free",
    ownsDestination = true,
    googlePartial = false,
    wholeGoogleFailure = false,
    switched = false,
    missingOriginal = false,
    denyWrite = false,
    eventNew: Record<string, unknown> | null = null,
    event: Record<string, unknown> | null = null;
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const u = new URL(raw);
    if (u.hostname === "oauth2.googleapis.com")
      return Response.json({
        scope: scopes(true).join(" "),
        refresh_token: "sample",
        access_token: "new",
        expires_in: 3600,
      });
    if (u.hostname === "openidconnect.googleapis.com")
      return Response.json({ sub: "account" });
    if (u.hostname === "caldav.icloud.com") {
      assert.equal(u.pathname, "/selected/");
      assert.equal(init.method, "REPORT");
      appleCalls++;
      await blockApple?.();
      if (appleMode === "slow")
        return new Response(null, {
          status: 503,
          headers: { "Retry-After": "120" },
        });
      if (appleMode === "bad namespace")
        return new Response('<x:multistatus xmlns:x="urn:irrelevant"/>', {
          status: 207,
        });
      if (appleMode === "revoked") return new Response(null, { status: 401 });
      if (appleMode === "failure") return new Response(null, { status: 503 });
      const data = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:synthetic",
        "DTSTART:" + stamp(start),
        "DTEND:" + stamp(start + 30 * 60000),
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
      const item =
        appleMode === "busy"
          ? "<d:response><d:href>/selected/item</d:href><d:propstat><d:prop><c:calendar-data>" +
            data +
            "</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
          : "";
      return new Response(
        '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
          item +
          "</d:multistatus>",
        { status: 207 },
      );
    }
    assert.equal(u.hostname, "www.googleapis.com");
    if (u.pathname.endsWith("/calendarList/original"))
      return Response.json({
        id: "original",
        accessRole: ownsDestination ? "owner" : "reader",
      });
    if (u.pathname.endsWith("/calendarList")) {
      const page = Response.json({
        items: google.map((v) => ({
          id: v.id,
          summary: v.label,
          accessRole:
            v.owner && (v.id !== "original" || ownsDestination)
              ? "owner"
              : "reader",
        })),
      });
      await directoryGate?.();
      return page;
    }
    if (u.pathname.endsWith("/freeBusy")) {
      const wait = firstFreeBusy;
      firstFreeBusy = undefined;
      await wait?.();
      if (wholeGoogleFailure) return new Response(null, { status: 503 });
      const body = JSON.parse(String(init.body));
      const requested = body.items.map((v: { id: string }) => v.id).sort();
      if (switched)
        assert.ok(
          JSON.stringify(requested) ===
            JSON.stringify(["new", "original", "shared"]) ||
            JSON.stringify(requested) === JSON.stringify(["new", "shared"]),
        );
      else assert.deepEqual(requested, ["original", "shared"]);
      return Response.json({
        ...body,
        calendars: {
          original: missingOriginal
            ? { errors: [{ reason: "notFound" }] }
            : {
                busy: switched
                  ? [{ start: body.timeMin, end: body.timeMax }]
                  : [],
              },
          new: { busy: [] },
          shared: googlePartial ? { errors: [{}] } : { busy: [] },
        },
      });
    }
    if (u.pathname.includes("/calendars/new/events")) {
      if (init.method === "POST") {
        eventNew = {
          ...JSON.parse(String(init.body)),
          etag: "new-v1",
          status: "confirmed",
        };
        writes.push("new insert");
      }
      return Response.json(eventNew);
    }
    assert.ok(u.pathname.includes("/calendars/original/events"));
    if (init.method === "POST") {
      if (denyWrite)
        return Response.json(
          { error: { errors: [{ reason: "forbidden" }] } },
          { status: 403 },
        );
      event = {
        ...JSON.parse(String(init.body)),
        etag: "v1",
        status: "confirmed",
      };
      writes.push("insert");
    }
    if (init.method === "DELETE") {
      event = { id: event!.id, status: "cancelled", etag: "v2" };
      writes.push("delete");
      return new Response(null, { status: 204 });
    }
    return Response.json(event);
  });
  const range: [number, number] = [start, start + 1];
  assert.deepEqual((await ledger.available(id, range)).slots, [start]);
  appleMode = "busy";
  assert.equal(
    (await ledger.submit(m, "guest", "status", ok)).error,
    "slot_changed",
  );
  assert.deepEqual((await ledger.available(id, range)).slots, []);
  appleMode = "failure";
  // An owner health probe bypasses the display cache.
  await assert.rejects(
    (await service.provider(file.host.calendars.destination!)).busy(range),
  );
  await assert.rejects(ledger.available(id, range));
  const status = (p: string, label: string) =>
    service
      .list()
      .find((c) => c.provider === p)!
      .sources.find((c) => c.label === label)!.health;
  assert.equal(status("icloud", "selected"), "unavailable");
  assert.equal(status("icloud", "idle"), "unknown");
  assert.equal(
    (
      await ledger.submit(
        { ...m, request: crypto.randomUUID() },
        "guest",
        "status",
        ok,
      )
    ).error,
    "booking_unavailable",
  );
  assert.equal(service.row("icloud")?.health, "unavailable");
  appleMode = "bad namespace";
  await assert.rejects(ledger.available(id, range));
  assert.equal(
    (await ledger.submit(input(), "guest", "status", ok)).error,
    "booking_unavailable",
  );
  assert.deepEqual(writes, []);
  appleMode = "slow";
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await assert.rejects(ledger.available(id, range));
  const until = service
    .list()
    .find((row) => row.provider === "icloud")?.nextRetry;
  assert.equal(until, now + 120000);
  const seen = appleCalls;
  const restarted = new Connections(db, env);
  await assert.rejects(
    (await restarted.provider(file.host.calendars.destination!)).busy(range),
  );
  assert.equal(appleCalls, seen);
  now += 120001;
  appleMode = "revoked";
  await assert.rejects(ledger.available(id, range));
  assert.equal(service.row("icloud")?.health, "reauth_required");
  googlePartial = true;
  await assert.rejects(ledger.available(id, range));
  assert.equal(status("google", "shared"), "unavailable");
  assert.equal(status("google", "original"), "verified");
  appleMode = "free";
  googlePartial = false;
  // Directory success must not erase a later failed full-set read.
  const checkCoverage = async () =>
    (await service.provider(file.host.calendars.destination!)).busy(range);
  const storedHealth = async () => {
    const owner = service.list().find((row) => row.provider === "google")!;
    const agent = (
      (await catalog(
        db,
        service,
        ledger,
        { id: "owner", allow: ok, canReadLinks: () => true },
        env.PUBLIC_ORIGIN,
      ).get_integration_health.call({})) as {
        provider: string;
        health: string;
        lastSuccess: number;
      }[]
    ).find((row) => row.provider === "google")!;
    assert.deepEqual(
      [agent.health, agent.lastSuccess],
      [owner.health, owner.lastSuccess],
    );
    return [owner.health, owner.lastSuccess];
  };
  await checkCoverage();
  const successfulAt = now;
  now += 1000;
  wholeGoogleFailure = true;
  await assert.rejects(checkCoverage());
  assert.deepEqual(await storedHealth(), ["unavailable", successfulAt]);
  now += 1000;
  await service.discover("google", ok);
  assert.deepEqual(await storedHealth(), ["unavailable", successfulAt]);
  const renewed = await service.start("owner", true);
  await service.exchange(
    new URL(renewed.url).searchParams.get("state")!,
    "code",
    "owner",
    ok,
  );
  assert.deepEqual(await storedHealth(), ["unavailable", successfulAt]);
  db.migrate();
  wholeGoogleFailure = false;
  now += 1000;
  await checkCoverage();
  assert.deepEqual(await storedHealth(), ["verified", now]);
  const lastGood = service
    .list()
    .find((row) => row.provider === "google")!.lastSuccess;
  now += 1000;
  ownsDestination = false;
  const reconnectState = await service.start("owner", true);
  await service.exchange(
    new URL(reconnectState.url).searchParams.get("state")!,
    "code",
    "owner",
    ok,
  );
  const readonly = service.list().find((row) => row.provider === "google")!;
  assert.equal(readonly.health, "permission_lost");
  assert.equal(readonly.lastSuccess, lastGood);
  assert.equal(readonly.checked, now);
  const destinationHealth = readonly.sources.find(
    (source) => source.id === file.host.calendars.destination,
  )!;
  assert.equal(destinationHealth.health, "permission_lost");
  assert.ok(destinationHealth.lastSuccess! < now);
  await service.discover("google", ok);
  await assert.rejects(ledger.available(id, range), /destination_not_owned/);
  assert.equal(
    (
      await ledger.submit(
        { ...m, revision: db.config().revision, request: crypto.randomUUID() },
        "guest",
        "status",
        ok,
      )
    ).error,
    "booking_unavailable",
  );
  assert.deepEqual(writes, []);
  ownsDestination = true;
  await service.discover("google", ok);
  m.revision = db.config().revision;
  assert.deepEqual((await ledger.available(id, range)).slots, [start]);
  const healthy = service.list().find((row) => row.provider === "google")!;
  assert.equal(healthy.health, "verified");
  assert.equal(
    healthy.sources.find(
      (source) => source.id === file.host.calendars.destination,
    )!.health,
    "verified",
  );
  // A fresh denied Google read overtakes the earlier successful Google portion
  // of a create while its Apple portion is still in flight.
  let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>((r) => (entered = r));
  const gate = new Promise<void>((r) => (release = r));
  blockApple = async () => {
    entered();
    await gate;
  };
  const racing = ledger.submit(
    { ...m, request: crypto.randomUUID() },
    "guest",
    "status",
    ok,
  );
  await waiting;
  googlePartial = true;
  await assert.rejects(
    (await service.provider(file.host.calendars.destination!)).busy(range),
  );
  release();
  assert.equal((await racing).error, "booking_unavailable");
  assert.deepEqual(writes, []);
  googlePartial = false;
  blockApple = undefined;
  let announceStart!: () => void, releaseResponse!: () => void;
  const directoryStarted = new Promise<void>(
      (resolve) => (announceStart = resolve),
    ),
    finishDirectory = new Promise<void>(
      (resolve) => (releaseResponse = resolve),
    );
  directoryGate = async () => {
    announceStart();
    await finishDirectory;
  };
  // An OAuth reconnect can also overlap the same loss of write permission.
  const secondDirectory = new Promise<void>((resolve) => {
    const original = directoryGate!;
    let calls = 0;
    directoryGate = async () => {
      if (++calls === 2) resolve();
      await original();
    };
  });
  const auth = await service.start("owner", true);
  const oldDirectory = service.discover("google", ok);
  const reconnect = service.exchange(
    new URL(auth.url).searchParams.get("state")!,
    "code",
    "owner",
    ok,
  );
  await secondDirectory;
  await directoryStarted;
  let enteredDisplay!: () => void, releaseDisplay!: () => void;
  const displayStarted = new Promise<void>(
    (resolve) => (enteredDisplay = resolve),
  );
  const displayReply = new Promise<void>(
    (resolve) => (releaseDisplay = resolve),
  );
  firstFreeBusy = async () => {
    enteredDisplay();
    await displayReply;
  };
  const display = ledger.available(id, [start - 1, start + 2]);
  await displayStarted;
  denyWrite = true;
  ownsDestination = false;
  const denied = await ledger.submit(
    { ...m, request: crypto.randomUUID() },
    "guest",
    "status",
    ok,
  );
  assert.equal(denied.phase, "failed");
  const defaultHealth = async () =>
    (await catalog(
      db,
      service,
      ledger,
      { id: "owner", allow: ok, canReadLinks: () => true },
      env.PUBLIC_ORIGIN,
    ).get_integration_health.call({})) as {
      provider: string;
      health: string;
      lastSuccess: number;
      sources: { id: string; health: string; lastSuccess: number }[];
    }[];
  const requiredHealth = async () => {
    const owner = service.list().find((row) => row.provider === "google")!;
    const agent = (await defaultHealth()).find(
      (row) => row.provider === "google",
    )!;
    const calendar = file.host.calendars.destination;
    const ownerSource = owner.sources.find((source) => source.id === calendar)!;
    const agentSource = agent.sources.find((source) => source.id === calendar)!;
    assert.deepEqual(
      [
        agent.health,
        agent.lastSuccess,
        agentSource.health,
        agentSource.lastSuccess,
      ],
      [
        owner.health,
        owner.lastSuccess,
        ownerSource.health,
        ownerSource.lastSuccess,
      ],
    );
    return [
      owner.health,
      owner.lastSuccess,
      ownerSource.health,
      ownerSource.lastSuccess,
    ];
  };
  const atDenial = await requiredHealth();
  assert.equal(atDenial[0], "permission_lost");
  assert.equal(atDenial[2], "permission_lost");
  now += 1000;
  releaseDisplay();
  await assert.rejects(display, /stale_revision/);
  assert.deepEqual(await requiredHealth(), atDenial);
  releaseResponse();
  await Promise.all([
    assert.rejects(oldDirectory, /stale_grant/),
    assert.rejects(reconnect, /stale_grant/),
  ]);
  directoryGate = undefined;
  assert.equal(service.row("google")?.health, "permission_lost");
  await assert.rejects(
    ledger.available(id, range),
    /destination_permission_lost/,
  );
  assert.equal(
    service
      .list()
      .find((row) => row.provider === "google")!
      .sources.find((s) => s.id === file.host.calendars.destination)?.health,
    "permission_lost",
  );
  assert.deepEqual(writes, []);
  ownsDestination = true;
  denyWrite = false;
  assert.deepEqual((await ledger.available(id, range)).slots, [start]);
  assert.deepEqual(await requiredHealth(), ["verified", now, "verified", now]);
  const created = await ledger.submit(
    { ...m, request: crypto.randomUUID() },
    "guest",
    "status",
    ok,
  );
  assert.equal(created.phase, "done");
  const b = ledger.booking(created.id)!;
  const next = db.config();
  next.file.host.calendars.destination = local("google", "new");
  db.save(next.file, next.revision, "owner", "switch");
  switched = true;
  const target = start + 90 * 60000;
  assert.deepEqual(
    (await ledger.available(id, [target, target + 1], b.id)).slots,
    [],
  );
  const moved = await ledger.submit(
    { ...input(90), kind: "move", booking: b.id, version: b.version },
    "owner",
    "",
    ok,
  );
  assert.equal(moved.error, "slot_changed");
  assert.equal(ledger.booking(b.id)?.start, start);
  assert.deepEqual(writes, ["insert"]);
  // Focus coverage includes the protected old destination without degrading
  // the current guest calendar when only the old source is unavailable.
  missingOriginal = true;
  await assert.rejects(
    service.focusBusy([target, target + 60000]),
    /incomplete_busy/,
  );
  assert.equal(service.row("google")?.health, "verified");
  assert.deepEqual(
    (await ledger.available(id, [target + 60000, target + 60001])).slots,
    [],
  );
  missingOriginal = false;
  let enteredNew!: () => void, releaseNew!: () => void;
  const enteredGate = new Promise<void>((r) => (enteredNew = r)),
    doneGate = new Promise<void>((r) => (releaseNew = r));
  blockApple = async () => {
    enteredNew();
    await doneGate;
  };
  const normal = ledger.submit(input(180), "guest", "status", ok);
  await enteredGate;
  missingOriginal = true;
  await assert.rejects(
    ledger.available(id, [target + 60000, target + 60001], b.id),
    /incomplete_busy/,
  );
  releaseNew();
  assert.equal((await normal).phase, "done");
  assert.equal(writes.filter((w) => w === "new insert").length, 1);
  blockApple = undefined;
  appleMode = "failure";
  const cancel = await ledger.submit(
    {
      kind: "cancel",
      request: crypto.randomUUID(),
      link: id,
      revision: db.config().revision,
      booking: b.id,
      version: b.version,
      confirmed: true,
    },
    "owner",
    "",
    ok,
  );
  assert.equal(cancel.phase, "done");
  assert.deepEqual(writes, ["insert", "new insert", "delete"]);
});

test("Google quota denials preserve ownership, reject unwritten events and defer reads across restart", async (t) => {
  const { db, id, input } = fixture();
  db.run("DELETE FROM connections");
  const env = {
    PUBLIC_ORIGIN: "https://example.invalid",
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: random(),
  };
  const connections = new Connections(db, env);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await connections.connect(
    "google",
    "sample-account",
    {
      write: true,
      access: "synthetic",
      expires: now + 3600000,
    },
    [{ id: "studio", label: "Studio", owner: true }],
    0,
    ok,
  );
  const destination = connections.list()[0].sources[0].id;
  const { file, revision } = db.config();
  file.host.calendars.destination = destination;
  db.save(file, revision, "owner", "select");
  const ledger = new Ledger(
    db,
    env.CAPABILITY_KEY,
    env.PUBLIC_ORIGIN,
    (d) => connections.provider(d),
    async () => {},
  );
  let calls = 0,
    denyRead = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    const freeBusy = new URL(url).pathname.endsWith("/freeBusy");
    if (freeBusy && !denyRead) {
      const { timeMin, timeMax } = JSON.parse(String(init.body));
      return Response.json({
        timeMin,
        timeMax,
        calendars: { studio: { busy: [] } },
      });
    }
    assert.ok(
      freeBusy ||
        (init.method === "POST" && new URL(url).pathname.endsWith("/events")),
    );
    return Response.json(
      {
        error: {
          errors: [
            {
              reason: freeBusy ? "rateLimitExceeded" : "userRateLimitExceeded",
            },
          ],
        },
      },
      {
        status: 403,
        headers: {
          "Retry-After": freeBusy ? new Date(now + 60000).toUTCString() : "120",
        },
      },
    );
  });
  const create = input();
  const result = await ledger.submit(create, "guest", "status", ok);
  assert.equal(result.phase, "failed");
  assert.equal(db.rows("SELECT * FROM holds").length, 0);
  assert.equal(calls, 2);
  const recovered = new Connections(db, env);
  const assertCooldown = (until: number) => {
    const row = recovered.list()[0];
    assert.equal(row.nextRetry, until);
    assert.equal(row.health, "unavailable");
    assert.equal(row.sources[0].owner, true);
  };
  assertCooldown(now + 120000);
  const provider = await recovered.provider(destination);
  const range: [number, number] = [create.start!, create.start! + 1];
  await assert.rejects(provider.busy(range));
  assert.equal(
    (await ledger.submit(input(), "guest", "status", ok)).error,
    "booking_unavailable",
  );
  assert.equal(calls, 2);
  now += 121000;
  denyRead = true;
  await assert.rejects(provider.busy(range));
  const readDeadline = Math.floor((now + 60000) / 1000) * 1000;
  assertCooldown(readDeadline);
  await assert.rejects(provider.busy(range));
  assert.equal(calls, 3);
  now = readDeadline + 1;
  denyRead = false;
  assert.deepEqual((await ledger.available(id, range)).slots, [create.start]);
  assert.equal(calls, 4);
  assert.equal(recovered.list()[0].nextRetry, null);
});
