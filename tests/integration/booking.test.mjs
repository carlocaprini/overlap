import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes, scryptSync } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { defaultLink } from "../../src/domain/config.ts";
import { scopes } from "../../src/providers/calendar.ts";

test("the protected Worker verifies fresh proofs, recovers exact creates, and fences disabled invitations", async (t) => {
  const origin = "https://booking.example.invalid",
    salt = randomBytes(16),
    password = randomBytes(24).toString("base64url");
  // The host clock is fixed. Keep scheduled work beyond the real alarm clock
  // so this scenario advances recovery only through the explicit owner calls.
  const now = Date.now() + 86400000;
  const proofs = new Set(),
    events = new Map();
  let verificationGate;
  let enteredLookup;
  let resumeLookup;
  let overlapping = 0;
  const bothLookups = new Promise((resolve) => {
    enteredLookup = resolve;
  });
  const lookupGate = new Promise((resolve) => {
    resumeLookup = resolve;
  });
  const verificationKeys = new Map();
  let outbound = 0;
  let writes = 0,
    unavailable = true,
    oversized = false,
    conditionalCancellation = false;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: {},
      modules: true,
      serviceBindings: {
        OWNER_LOOKUP: async () => {
          if (++overlapping === 2) enteredLookup();
          await lookupGate;
          return new Response(null, { status: 204 });
        },
        ASSETS: () =>
          new Response(
            '<html lang="en"><head><!--overlap-meta--><title>Overlap</title><!--end-meta--></head><body></body></html>',
            { headers: { "Content-Type": "text/html" } },
          ),
      },
      name: "booking",
      unsafeInspectDurableObjects: true,
      script:
        "Date.now = () => " +
        now +
        ";\n" +
        (await readFile(".build/worker.js", "utf8")) +
        // Hold both owner-session reads at the same point in this test Worker.
        `
const originalSession = HostObject.prototype.session;
        HostObject.prototype.session = async function(request, kind, ...rest) {
          if (kind === "owner" && request.headers.has("X-Test-Lookup"))
            await this.env.OWNER_LOOKUP.fetch("https://lookup.example.invalid/");
          return originalSession.call(this, request, kind, ...rest);
        };`,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: { HOST: { className: "HostObject", useSQLite: true } },
      bindings: {
        PUBLIC_ORIGIN: origin,
        OWNER_VERIFIER: [
          "scrypt1",
          salt.toString("base64url"),
          scryptSync(password, salt, 32, {
            N: 32768,
            r: 8,
            p: 3,
            maxmem: 67108864,
          }).toString("base64url"),
        ].join("."),
        CAPABILITY_KEY: randomBytes(32).toString("base64url"),
        CREDENTIAL_KEY: randomBytes(32).toString("base64url"),
        GOOGLE_CLIENT_ID: "sample-client",
        GOOGLE_CLIENT_SECRET: "sample-secret",
        TURNSTILE_SECRET: "synthetic",
        TURNSTILE_SITE_KEY: "sample-key",
      },
      outboundService: async (req) => {
        outbound++;
        const u = new URL(req.url);
        if (
          u.href === "https://challenges.cloudflare.com/turnstile/v0/siteverify"
        ) {
          const body = new URLSearchParams(await req.text()),
            token = body.get("response");
          assert.equal(body.get("secret"), "synthetic");
          assert.match(body.get("idempotency_key"), /^[0-9a-f-]{36}$/);
          const keys = verificationKeys.get(token) ?? [];
          keys.push(body.get("idempotency_key"));
          verificationKeys.set(token, keys);
          if (token === "proof-two") await verificationGate?.();

          const success = Boolean(
            token && keys[0] === body.get("idempotency_key"),
          );
          proofs.add(token);
          if (token === "proof-transport" && keys.length === 1)
            return new Response("Unavailable", { status: 503 });
          return Response.json({
            success,
            action: "book",
            hostname: new URL(origin).hostname,
          });
        }
        if (u.href === "https://oauth2.googleapis.com/token")
          return Response.json({
            scope: scopes(true).join(" "),
            refresh_token: "sample",
            access_token: "sample-access",
            expires_in: 3600,
          });
        if (
          u.hostname === "openidconnect.googleapis.com" &&
          u.pathname === "/v1/userinfo"
        )
          return Response.json({ sub: "synthetic-account" });
        assert.equal(u.hostname, "www.googleapis.com");
        if (u.pathname.endsWith("/calendarList"))
          return Response.json({
            items: [{ id: "sample", summary: "Sample", accessRole: "owner" }],
          });
        if (u.pathname.endsWith("/freeBusy")) {
          if (oversized) return new Response(" ".repeat(512001));
          if (unavailable) return new Response(null, { status: 503 });
          const query = await req.json();
          return Response.json({
            ...query,
            calendars: { sample: { busy: [] } },
          });
        }
        if (req.method === "POST" && u.pathname.endsWith("/sample/events")) {
          writes++;
          const input = await req.json();
          const event = { ...input, etag: "test-v1", status: "confirmed" };
          events.set(input.id, event);
          return Response.json(event);
        }
        if (req.method === "DELETE" && conditionalCancellation)
          return new Response(null, { status: 412 });
        if (req.method === "DELETE")
          return new Response(null, {
            status: 503,
            headers: { "Retry-After": "120" },
          });
        const observed = events.get(u.pathname.split("/").pop());
        if (observed) return Response.json(observed);
        throw Error("Unexpected synthetic transport");
      },
    }),
  );
  t.after(() => mf.dispose());
  // Even static assets pass the origin gate before reaching the asset binding.
  const foreignAsset = await mf.dispatchFetch("https://preview.example.invalid/assets/synthetic.js");
  assert.equal(foreignAsset.status, 421);
  const allowedAsset = await mf.dispatchFetch(origin + "/assets/synthetic.js");
  assert.equal(allowedAsset.status, 200);
  const db = await mf.unsafeGetDurableObjectStorage("booking", "HostObject", {
    name: "installation",
  });
  function send(path, body, session = {}) {
    return mf.dispatchFetch(origin + "/api/v1" + path, {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        Origin: origin,
        ...(session.cookie && { Cookie: session.cookie }),
        ...(session.csrf && { "X-CSRF": session.csrf }),
        ...(session.lookup && { "X-Test-Lookup": "1" }),
        ...(session.ip && { "CF-Connecting-IP": session.ip }),
        ...(session.bot && { "User-Agent": "synthetic-bot" }),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function json(path, body, session) {
    const r = await send(path, body, session);
    const data = await r.json();
    assert.ok(r.ok, path + " " + r.status + " " + JSON.stringify(data));
    return data;
  }
  async function session(path, body) {
    const r = await send(path, body);
    assert.equal(r.status, 200);
    return {
      cookie: r.headers.get("set-cookie").split(";")[0],
      csrf: (await r.json()).csrf,
    };
  }
  const owner = await session("/login", { password });
  async function connectGoogle() {
    const auth = await json("/admin/google", { write: true }, owner);
    const stateParam = new URL(auth.url).searchParams.get("state");
    assert.equal(
      (
        await send(
          "/google/callback?state=" + stateParam + "&code=sample",
          undefined,
          owner,
        )
      ).status,
      303,
    );
  }
  await connectGoogle();
  const state = () => json("/admin/state", undefined, owner);
  const revisions = [];
  const stamp = async (action) =>
    revisions.push([action, "google", String((await state()).revision)]);
  await stamp("connect");
  for (let n = 0; n < 2; n++) {
    await json("/admin/discover", { provider: "google" }, owner);
    await stamp("discover");
  }
  const revisionBeforeDisconnect = (await state()).revision;
  assert.equal(
    (
      await send(
        "/admin/disconnect",
        { provider: "google", revision: revisionBeforeDisconnect - 1 },
        owner,
      )
    ).status,
    409,
  );
  await json(
    "/admin/disconnect",
    { provider: "google", revision: revisionBeforeDisconnect },
    owner,
  );
  await stamp("disconnect");
  await connectGoogle();
  await stamp("connect");
  const calendarActivity = (
    await json("/admin/activity?actor=owner", undefined, owner)
  )
    .filter((row) => ["connect", "discover", "disconnect"].includes(row.action))
    .reverse();
  assert.deepEqual(
    calendarActivity.map((row) => [row.action, row.resource, row.correlation]),
    revisions,
  );
  assert.equal(new Set(revisions.map((row) => row[2])).size, revisions.length);
  let snapshot = await state();
  const file = await json("/admin/export", undefined, owner);
  file.host.paused = false;
  file.host.calendars.destination = snapshot.health[0].sources[0].id;
  file.host.schedule.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
  const link = defaultLink();
  link.enabled = true;
  link.notice = 0;
  link.horizon = 10;
  const id = crypto.randomUUID();
  file.links.push({ id, config: link });
  await json(
    "/admin/config",
    { file, revision: snapshot.revision, dry: false },
    owner,
  );
  snapshot = await state();
  // Weekly edits are committed and replayed as one revision, without changing
  // other configuration or the invitation identity.
  const weeklyBefore = await json("/admin/export", undefined, owner);
  const weeklyKey = snapshot.links.find((row) => row.id === id).key;
  const activityBody = {
    visit: crypto.randomUUID(),
    step: "visit",
    generation: 1,
  };
  for (let i = 0; i < 60; i++)
    assert.equal(
      (
        await send(`/invites/${weeklyKey}/activity`, activityBody, {
          ip: "192.0.2.10",
          bot: true,
        })
      ).status,
      204,
    );
  assert.equal(
    (
      await send(`/invites/${weeklyKey}/activity`, activityBody, {
        ip: "192.0.2.10",
      })
    ).status,
    429,
  );
  assert.equal(
    (
      await send(`/invites/${weeklyKey}/activity`, activityBody, {
        ip: "192.0.2.11",
        bot: true,
      })
    ).status,
    204,
  );
  assert.equal(
    (await db.exec("SELECT count FROM budgets WHERE key='stat-ingestion'"))[0]
      .count,
    61,
  );
  const visitorBudgetCount = async () =>
    (
      await db.exec(
        "SELECT count(*) AS count FROM budgets WHERE key LIKE 'stat-visitor:%'",
      )
    )[0].count;
  const beforeUnknown = await visitorBudgetCount();
  const absentKey = "a".repeat(43);
  for (let i = 0; i < 121; i++)
    assert.equal(
      (
        await send(`/invites/${absentKey}/activity`, activityBody, {
          ip: `198.51.100.${i}`,
        })
      ).status,
      i < 120 ? 204 : 429,
    );
  assert.equal(await visitorBudgetCount(), beforeUnknown);
  await db.exec("UPDATE budgets SET count=120 WHERE key='stat-ingestion'");
  assert.equal(
    (
      await send(`/invites/${weeklyKey}/activity`, activityBody, {
        ip: "203.0.113.1",
      })
    ).status,
    429,
  );
  assert.equal(await visitorBudgetCount(), beforeUnknown);
  await db.exec("UPDATE budgets SET until=? WHERE key='stat-ingestion'", now);
  assert.equal(
    (
      await send(`/invites/${weeklyKey}/activity`, activityBody, {
        ip: "203.0.113.1",
        bot: true,
      })
    ).status,
    204,
  );
  assert.equal(await visitorBudgetCount(), beforeUnknown + 1);
  await db.exec("DELETE FROM budgets WHERE key='stat-ingestion'");
  const changedHost = structuredClone(weeklyBefore.host.schedule.weekly);
  changedHost[0] = [[550, 1020]];
  const changedLink = Array.from({ length: 7 }, () => []);
  changedLink[0] = [[600, 1140]];
  const weeklyRequest = {
    revision: snapshot.revision,
    request: crypto.randomUUID(),
    host: changedHost,
    links: [{ id, weekly: changedLink }],
  };
  async function weeklyStatus(body, session) {
    const response = await send("/admin/weekly", body, session);
    await response.arrayBuffer();
    return response.status;
  }
  // Fail after db.save has updated configuration but before the request receipt
  // is inserted. SQLite must roll back both the configuration and its revision.
  await db.exec(
    "CREATE TRIGGER weekly_test_abort BEFORE INSERT ON requests BEGIN SELECT RAISE(ABORT, 'synthetic rollback'); END",
  );
  const interruptedWeekly = await send("/admin/weekly", weeklyRequest, owner);
  assert.equal(interruptedWeekly.status, 503);
  await interruptedWeekly.arrayBuffer();
  await db.exec("DROP TRIGGER weekly_test_abort");
  assert.deepEqual(await json("/admin/export", undefined, owner), weeklyBefore);
  assert.equal((await state()).revision, snapshot.revision);
  assert.equal(
    (await db.exec("SELECT id FROM requests WHERE id=?", weeklyRequest.request))
      .length,
    0,
  );

  // Race duplicate delivery against a different intent at the same revision.
  // Whichever wins, a duplicate replay must return its original result and the
  // losing intent must never replace it or commit a partial configuration.
  const competing = {
    ...weeklyRequest,
    request: crypto.randomUUID(),
    host: weeklyBefore.host.schedule.weekly,
  };
  const raced = await Promise.all([
    send("/admin/weekly", weeklyRequest, owner),
    send("/admin/weekly", weeklyRequest, owner),
    send("/admin/weekly", competing, owner),
  ]);
  const raceStatus = raced.map((response) => response.status);
  const raceBodies = await Promise.all(
    raced.map((response) => response.json()),
  );
  const duplicateWon = raceStatus[0] === 200;
  assert.deepEqual(
    raceStatus,
    duplicateWon ? [200, 200, 409] : [409, 409, 200],
  );
  if (duplicateWon) assert.deepEqual(raceBodies[0], raceBodies[1]);
  const winner = duplicateWon ? weeklyRequest : competing;
  const loser = duplicateWon ? competing : weeklyRequest;
  const winnerResult = duplicateWon ? raceBodies[0] : raceBodies[2];
  assert.deepEqual(await json("/admin/weekly", winner, owner), winnerResult);
  assert.equal(await weeklyStatus(loser, owner), 409);
  assert.equal(
    (await db.exec("SELECT id FROM requests WHERE id=?", winner.request))
      .length,
    1,
  );
  assert.equal(
    (await db.exec("SELECT id FROM requests WHERE id=?", loser.request)).length,
    0,
  );
  const raceExpected = structuredClone(weeklyBefore);
  raceExpected.host.schedule.weekly = winner.host;
  raceExpected.links.find((row) => row.id === id).config.schedule.weekly =
    winner.links[0].weekly;
  assert.deepEqual(await json("/admin/export", undefined, owner), raceExpected);
  assert.equal((await state()).revision, snapshot.revision + 1);
  assert.equal(
    (await state()).links.find((row) => row.id === id).key,
    weeklyKey,
  );
  await json(
    "/admin/config",
    { file: weeklyBefore, revision: snapshot.revision + 1, dry: false },
    owner,
  );
  snapshot = await state();
  weeklyRequest.revision = snapshot.revision;
  weeklyRequest.request = crypto.randomUUID();
  assert.equal(await weeklyStatus(weeklyRequest), 401);
  const savedWeekly = await json("/admin/weekly", weeklyRequest, owner);
  assert.equal(savedWeekly.revision, snapshot.revision + 1);
  assert.deepEqual(
    await json("/admin/weekly", weeklyRequest, owner),
    savedWeekly,
  );
  assert.equal((await state()).revision, savedWeekly.revision);
  assert.equal(
    await weeklyStatus(
      { ...weeklyRequest, host: weeklyBefore.host.schedule.weekly },
      owner,
    ),
    409,
  );
  assert.equal(
    await weeklyStatus(
      { ...weeklyRequest, request: crypto.randomUUID() },
      owner,
    ),
    409,
  );
  const weeklyAfter = await json("/admin/export", undefined, owner);
  const expectedWeekly = structuredClone(weeklyBefore);
  expectedWeekly.host.schedule.weekly = changedHost;
  expectedWeekly.links.find((row) => row.id === id).config.schedule.weekly =
    changedLink;
  assert.deepEqual(weeklyAfter, expectedWeekly);
  assert.equal(
    (await state()).links.find((row) => row.id === id).key,
    weeklyKey,
  );
  assert.equal(
    await weeklyStatus(
      {
        revision: savedWeekly.revision,
        request: crypto.randomUUID(),
        host: changedHost,
        links: [{ id: crypto.randomUUID(), weekly: changedLink }],
      },
      owner,
    ),
    404,
  );
  assert.deepEqual(
    await json("/admin/export", undefined, owner),
    expectedWeekly,
  );
  assert.equal(
    await weeklyStatus(
      {
        ...weeklyRequest,
        revision: savedWeekly.revision,
        request: crypto.randomUUID(),
        host: [[[540, 540]], ...changedHost.slice(1)],
      },
      owner,
    ),
    422,
  );
  const concurrentFile = structuredClone(expectedWeekly);
  concurrentFile.links[0].config.notice = 1;
  const concurrent = await json(
    "/admin/config",
    {
      file: concurrentFile,
      revision: savedWeekly.revision,
      dry: false,
    },
    owner,
  );
  // Simulate a lost response: replay the same request after an intervening write.
  assert.deepEqual(
    await json("/admin/weekly", weeklyRequest, owner),
    savedWeekly,
  );
  assert.deepEqual(
    await json("/admin/export", undefined, owner),
    concurrentFile,
  );
  await json(
    "/admin/weekly",
    {
      revision: concurrent.revision,
      request: crypto.randomUUID(),
      host: weeklyBefore.host.schedule.weekly,
      links: [
        {
          id,
          weekly: weeklyBefore.links.find((row) => row.id === id).config
            .schedule.weekly,
        },
      ],
    },
    owner,
  );
  const restored = await state();
  await json(
    "/admin/config",
    { file: weeklyBefore, revision: restored.revision, dry: false },
    owner,
  );
  snapshot = await state();
  // A weekly edit must round-trip through the shared configuration export and
  // constrain real guest availability, including the Sunday-to-Monday spill.
  const overnightHost = Array.from({ length: 7 }, () => []);
  const overnightLink = Array.from({ length: 7 }, () => []);
  overnightHost[6] = [[1380, 30]];
  overnightLink[6] = [[1410, 45]];
  const overnightSaved = await json(
    "/admin/weekly",
    {
      revision: snapshot.revision,
      request: crypto.randomUUID(),
      host: overnightHost,
      links: [{ id, weekly: overnightLink }],
    },
    owner,
  );
  const overnightExpected = structuredClone(weeklyBefore);
  overnightExpected.host.schedule.weekly = overnightHost;
  overnightExpected.links.find((row) => row.id === id).config.schedule.weekly =
    overnightLink;
  assert.deepEqual(
    await json("/admin/export", undefined, owner),
    overnightExpected,
  );
  const sunday = new Date(now + 86400000);
  sunday.setUTCHours(0, 0, 0, 0);
  sunday.setUTCDate(sunday.getUTCDate() + ((7 - sunday.getUTCDay()) % 7));
  const sundayStart = sunday.getTime();
  unavailable = false;
  const overnightSlots = await json(
    "/invites/" +
      weeklyKey +
      "/slots?zone=UTC&date=" +
      sunday.toISOString().slice(0, 10),
  );
  assert.deepEqual(overnightSlots.slots, [
    sundayStart + (23 * 60 + 30) * 60000,
    sundayStart + 24 * 60 * 60000,
  ]);
  unavailable = true;
  await json(
    "/admin/weekly",
    {
      revision: overnightSaved.revision,
      request: crypto.randomUUID(),
      host: weeklyBefore.host.schedule.weekly,
      links: [
        {
          id,
          weekly: weeklyBefore.links.find((row) => row.id === id).config
            .schedule.weekly,
        },
      ],
    },
    owner,
  );
  assert.deepEqual(await json("/admin/export", undefined, owner), weeklyBefore);
  snapshot = await state();
  const path =
    "/invites/" + snapshot.links.find((row) => row.id === id).key + "/book";
  const activityPath = path.replace(/book$/, "activity");
  const generation = (await json(path.replace(/\/book$/, ""))).statistics;
  const signal = { visit: crypto.randomUUID(), step: "visit", generation };
  await db.exec("DELETE FROM budgets WHERE key='stat-ingestion'");
  for (let i = 0; i < 120; i++)
    assert.equal(
      (
        await send(activityPath, signal, {
          ip: i < 60 ? "192.0.2.20" : "192.0.2.21",
        })
      ).status,
      204,
    );
  assert.equal(
    (await send(activityPath, signal, { ip: "192.0.2.22" })).status,
    429,
  );
  const draft = await session("/draft", {});
  oversized = true;
  const dense = await send(path.replace(/book$/, "slots") + "?zone=UTC");
  assert.equal(dense.status, 503);
  assert.deepEqual(await dense.json(), { error: "unavailable" });
  oversized = false;
  const oversizedGuest = await send(
    path,
    { padding: "x".repeat(513000) },
    draft,
  );
  assert.equal(oversizedGuest.status, 413);
  assert.deepEqual(await oversizedGuest.json(), { error: "too_large" });

  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() + 1);
  start.setUTCHours(12, 0, 0, 0);
  const m = {
    kind: "create",
    link: id,
    revision: snapshot.revision,
    start: start.getTime(),
    request: crypto.randomUUID(),
    confirmed: true,
    guest: {
      name: "Sample",
      email: "sample@example.invalid",
      note: "",
      zone: "UTC",
      locale: "en",
    },
  };
  for (const endpoint of ["/manage/exchange", path]) {
    for (const invalid of [null, [], "value", 1]) {
      const malformed = await send(endpoint, invalid, draft);
      assert.equal(malformed.status, 422);
      assert.deepEqual(await malformed.json(), { error: "invalid_input" });
    }
  }
  const missing = await send("/status?attempt=" + m.request, undefined, draft);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "status_unavailable");
  const book = (input, challenge) => send(path, { ...input, challenge }, draft);
  const rejected = await book(m, "proof-one");
  assert.equal(rejected.status, 503);
  assert.equal((await rejected.json()).error, "booking_unavailable");
  assert.equal(writes, 0);
  unavailable = false;
  const retry = { ...m, request: crypto.randomUUID() };
  assert.equal((await book(retry, "proof-one")).status, 403);
  let startProof, releaseProof;
  const reachedProof = new Promise((resolve) => {
    startProof = resolve;
  });
  const waitingProof = new Promise((resolve) => {
    releaseProof = resolve;
  });
  verificationGate = async () => {
    startProof();
    await waitingProof;
  };
  const duringOwnerLookup = {
    ...draft,
    cookie: draft.cookie + "; " + owner.cookie,
    lookup: true,
  };
  const firstCreate = send(
    path,
    { ...retry, challenge: "proof-two" },
    duringOwnerLookup,
  );
  const concurrentCreate = send(
    path,
    { ...retry, challenge: "proof-two" },
    duringOwnerLookup,
  );
  await bothLookups;
  resumeLookup();
  await reachedProof;
  try {
    assert.equal(
      (await book({ ...retry, start: retry.start + 3600000 }, "proof-two"))
        .status,
      409,
    );
    const unrelatedDraft = await session("/draft", {});
    assert.equal(
      (await send(path, { ...retry, challenge: "proof-two" }, unrelatedDraft))
        .status,
      409,
    );
  } finally {
    releaseProof();
  }
  const [success, secondResponse] = await Promise.all([
    firstCreate,
    concurrentCreate,
  ]);
  verificationGate = undefined;
  assert.equal(verificationKeys.get("proof-two").length, 1);
  assert.equal(secondResponse.status, 201);
  assert.equal(success.status, 201);
  const accepted = await success.json();
  assert.deepEqual(await secondResponse.json(), accepted);
  assert.equal(
    (await book({ ...retry, request: crypto.randomUUID() }, "proof-two"))
      .status,
    403,
  );
  assert.equal(verificationKeys.get("proof-two").length, 1);
  assert.equal(writes, 1);
  assert.equal(proofs.size, 2);
  const interrupted = { ...retry, request: crypto.randomUUID() };
  const lost = await book(interrupted, "proof-transport");
  assert.equal(lost.status, 503);
  assert.deepEqual(await lost.json(), { error: "unavailable" });
  assert.equal(
    (await send("/status?attempt=" + interrupted.request, undefined, draft))
      .status,
    404,
  );
  // Verification succeeds on retry, then the ledger detects the occupied slot.
  assert.equal((await book(interrupted, "proof-transport")).status, 409);
  const transportKeys = verificationKeys.get("proof-transport");
  assert.equal(transportKeys.length, 2);
  assert.equal(transportKeys[1], transportKeys[0]);
  assert.equal(writes, 1);
  file.links[0].config.enabled = false;
  await json(
    "/admin/config",
    { file, revision: snapshot.revision, dry: false },
    owner,
  );
  assert.deepEqual(await (await book(retry, "unused")).json(), accepted);
  assert.equal(
    (await book({ ...retry, start: m.start + 3600000 }, "unused")).status,
    409,
  );
  assert.equal(
    (await book({ ...retry, request: crypto.randomUUID() }, "unused")).status,
    404,
  );
  const receipt = await json(
    "/status?attempt=" + retry.request,
    undefined,
    draft,
  );
  assert.equal(receipt.state, "confirmed");
  assert.equal(receipt.id, accepted.id);
  assert.equal(proofs.size, 3);
  assert.equal(writes, 1);

  file.links[0].config.enabled = true;
  const secondId = crypto.randomUUID(),
    secondConfig = structuredClone(file.links[0].config);
  secondConfig.duration = 15;
  file.links.push({ id: secondId, config: secondConfig });
  const guest2 = await session("/draft", {});
  let secondReceipt;
  for (const [index, [gap, buffer, capped, expected]] of [
    [15, 0, false, 1],
    [30, 15, false, 1],
    [30, 0, false, 2],
    [60, 0, true, 1],
  ].entries()) {
    snapshot = await state();
    const before = writes;
    file.host.schedule.limits.weekCount = capped ? before + 1 : null;
    file.links[0].config.after = buffer;
    await json(
      "/admin/config",
      { file, revision: snapshot.revision, dry: false },
      owner,
    );
    if (index === 0) {
      const beforeMulti = await json("/admin/export", undefined, owner);
      const multiState = await state();
      const hostHours = structuredClone(beforeMulti.host.schedule.weekly);
      hostHours[1] = [[550, 1020]];
      const firstHours = Array.from({ length: 7 }, () => []);
      const secondHours = Array.from({ length: 7 }, () => []);
      firstHours[1] = [[600, 720]];
      secondHours[1] = [[660, 960]];
      const multi = await json(
        "/admin/weekly",
        {
          revision: multiState.revision,
          request: crypto.randomUUID(),
          host: hostHours,
          links: [
            { id, weekly: firstHours },
            { id: secondId, weekly: secondHours },
          ],
        },
        owner,
      );
      const expected = structuredClone(beforeMulti);
      expected.host.schedule.weekly = hostHours;
      expected.links[0].config.schedule.weekly = firstHours;
      expected.links[1].config.schedule.weekly = secondHours;
      assert.deepEqual(await json("/admin/export", undefined, owner), expected);
      await json(
        "/admin/config",
        { file: beforeMulti, revision: multi.revision, dry: false },
        owner,
      );
    }
    snapshot = await state();
    const candidates = [id, secondId].map((link, n) => {
      const key = snapshot.links.find((row) => row.id === link).key;
      const body = {
        ...m,
        link,
        revision: snapshot.revision,
        request: crypto.randomUUID(),
        challenge: crypto.randomUUID(),
        start: m.start + (120 + index * 120 + gap * n) * 60000,
      };
      return send("/invites/" + key + "/book", body, n === 0 ? draft : guest2);
    });
    const results = await Promise.all(candidates);
    assert.deepEqual(
      results.map((r) => r.status).sort(),
      expected === 2 ? [201, 201] : [201, 409],
    );
    assert.equal(writes - before, expected);
    for (const [guestIndex, result] of results.entries()) {
      const row = await result.json();
      if (guestIndex === 1 && result.ok)
        secondReceipt = await json(
          "/status?attempt=" + row.operation,
          undefined,
          guest2,
        );
    }
  }

  assert.ok(secondReceipt?.management);
  await db.exec(
    "UPDATE budgets SET count=600,until=? WHERE key='host'",
    now + 60000,
  );
  const ownManagement = await session("/manage/exchange", {
    secret: receipt.management,
  });
  const otherManagement = await session("/manage/exchange", {
    secret: secondReceipt.management,
  });
  const scoped = async (booking, session) =>
    send("/manage/status?booking=" + booking, undefined, session);
  assert.equal((await scoped(receipt.id, ownManagement)).status, 200);
  await db.exec("UPDATE budgets SET count=1 WHERE key='host'");
  assert.equal(
    (await (await scoped(receipt.id, ownManagement)).json()).id,
    receipt.id,
  );
  assert.equal(
    (await (await scoped(secondReceipt.id, otherManagement)).json()).id,
    secondReceipt.id,
  );
  for (const [target, session] of [
    [receipt.id, otherManagement],
    [secondReceipt.id, ownManagement],
  ]) {
    const mismatch = await scoped(target, session);
    assert.equal(mismatch.status, 409);
    assert.deepEqual(await mismatch.json(), {
      error: "management_session_changed",
    });
  }
  const opBody = {
    kind: "cancel",
    confirmed: true,
    booking: receipt.id,
    request: crypto.randomUUID(),
    link: id,
    version: receipt.version,
    revision: (await state()).revision,
  };
  const action = await send("/manage/mutate", opBody, otherManagement);
  assert.equal(action.status, 403);
  assert.deepEqual(await action.json(), { error: "forbidden" });
  const unrelated = await send(
    "/status?attempt=" + retry.request,
    undefined,
    guest2,
  );
  assert.equal(unrelated.status, 404);
  assert.deepEqual(await unrelated.json(), { error: "status_unavailable" });
  assert.equal((await send("/status?attempt=" + retry.request)).status, 401);
  assert.equal(
    (
      await send("/manage/exchange", {
        secret: randomBytes(32).toString("base64url"),
      })
    ).status,
    401,
  );
  const storedState = async (booking) =>
    (
      await db.exec("SELECT state,version FROM bookings WHERE id=?", booking)
    )[0];
  assert.deepEqual(await storedState(receipt.id), {
    state: "confirmed",
    version: receipt.version,
  });
  assert.equal(
    (await db.exec("SELECT id FROM ops WHERE id=?", opBody.request)).length,
    0,
  );
  const edge = now - 7 * 86400000 - secondReceipt.duration * 60000;
  await db.exec(
    "UPDATE bookings SET start=? WHERE id=?",
    edge + 1,
    secondReceipt.id,
  );
  assert.equal(
    (await send("/manage/exchange", { secret: secondReceipt.management }))
      .status,
    200,
  );
  await db.exec(
    "UPDATE bookings SET start=? WHERE id=?",
    edge,
    secondReceipt.id,
  );
  assert.equal(
    (await send("/manage/exchange", { secret: secondReceipt.management }))
      .status,
    401,
  );
  assert.equal((await scoped(secondReceipt.id, otherManagement)).status, 401);

  // The last admitted booking and first rejected booking traverse the normal HTTP ingress.
  file.host.schedule.limits.weekCount = null;
  await json(
    "/admin/config",
    { file, revision: (await state()).revision, dry: false },
    owner,
  );
  const revisionAfter = (await state()).revision;
  const visitor = (
    await db.exec("SELECT key FROM budgets WHERE key LIKE 'visitor:guest:%'")
  )[0].key;
  await db.exec(
    "UPDATE budgets SET count=600,until=? WHERE key='host'",
    now + 60000,
  );
  let laterBooking;
  for (const [i, [key, limit]] of [
    [visitor, 150],
    ["host:guest", 600],
  ].entries()) {
    const request = (offset) => ({
      ...m,
      revision: revisionAfter,
      request: crypto.randomUUID(),
      start: m.start + (2 + i) * 86400000 + offset * 3600000,
      challenge: crypto.randomUUID(),
    });
    await db.exec(
      "UPDATE budgets SET count=1,until=? WHERE key IN (?,?)",
      now + 60000,
      visitor,
      "host:guest",
    );
    await db.exec(
      "UPDATE budgets SET count=?,until=? WHERE key=?",
      limit - 1,
      now + 23000,
      key,
    );
    const allowed = request(0),
      blocked = request(1);
    const ownTest = await send(path, allowed, {
      ...draft,
      cookie: draft.cookie + "; " + owner.cookie,
    });
    assert.equal(ownTest.status, 201);
    const ownId = (await ownTest.json()).id;
    const [measurement] = await db.exec(
      "SELECT stat_owner,stat_confirmed FROM bookings WHERE id=?",
      ownId,
    );
    assert.deepEqual(
      [measurement.stat_owner, measurement.stat_confirmed],
      [1, null],
    );
    const beforeOutbound = outbound;
    const rejected = await send(path, blocked, draft);
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get("Retry-After"), "23");
    assert.equal(outbound, beforeOutbound);
    assert.equal(
      (await db.exec("SELECT id FROM ops WHERE id=?", blocked.request)).length,
      0,
    );
    await db.exec("UPDATE budgets SET until=? WHERE key=?", now, key);
    const afterReset = await send(path, blocked, draft);
    assert.equal(afterReset.status, 201);
    laterBooking = (await afterReset.json()).id;
    assert.ok(outbound > beforeOutbound);
    assert.equal(
      (await db.exec("SELECT count FROM budgets WHERE key=?", key))[0].count,
      1,
    );
  }
  await db.exec("UPDATE budgets SET count=1 WHERE key='host'");
  const pending = await send(
    "/manage/mutate",
    { ...opBody, revision: revisionAfter },
    ownManagement,
  );
  assert.equal(pending.status, 202);
  assert.equal(pending.headers.get("Retry-After"), "5");
  const pendingBody = await pending.json();
  assert.notEqual(pendingBody.phase, "done");
  assert.deepEqual(Object.keys(pendingBody).sort(), [
    "id",
    "operation",
    "phase",
    "state",
  ]);
  const activity = async () =>
    await json("/admin/activity?action=cancel", undefined, owner);
  const operationLog = async () =>
    (await activity()).filter((r) => r.correlation === opBody.request);
  assert.deepEqual(
    (await operationLog()).map((r) => [r.outcome, r.error]),
    [
      ["pending", "provider_throttled"],
      ["intent", ""],
      ["prepared", ""],
    ],
  );
  await send(
    "/manage/mutate",
    { ...opBody, revision: revisionAfter },
    ownManagement,
  );
  assert.equal((await operationLog()).length, 3);
  assert.equal((await storedState(receipt.id)).state, "confirmed");

  const external = events.get(receipt.id.replaceAll("-", ""));
  external.status = "cancelled";
  await db.exec("UPDATE provider_backoff SET until=?", now);
  await db.exec("UPDATE ops SET due=? WHERE id=?", now, opBody.request);
  await json("/admin/reconcile", { id: opBody.request }, owner);
  await json("/admin/reconcile", { id: opBody.request }, owner);
  assert.deepEqual(
    (await operationLog()).map((r) => r.outcome),
    ["cancelled", "pending", "intent", "prepared"],
  );
  const redact = () => json("/admin/redact", { id: receipt.id }, owner);
  await redact();
  const versionAfterRemoval = (await storedState(receipt.id)).version;
  await redact();
  assert.equal((await storedState(receipt.id)).version, versionAfterRemoval);
  const removals = await json(
    "/admin/activity?action=redact",
    undefined,
    owner,
  );
  assert.deepEqual(
    removals
      .filter((row) => row.resource === receipt.id)
      .map((row) => [row.outcome, row.correlation]),
    [["success", String(versionAfterRemoval)]],
  );
  conditionalCancellation = true;
  const rejectedChange = {
    id: laterBooking,
    request: crypto.randomUUID(),
    version: (await storedState(laterBooking)).version,
    confirmed: true,
  };
  const drift = await json(
    "/admin/tools/cancel_booking",
    rejectedChange,
    owner,
  );
  assert.equal(drift.phase, "review");
  const diagnosis = async () =>
    (await activity()).filter(
      (row) =>
        row.correlation === rejectedChange.request && row.outcome === "review",
    );
  assert.deepEqual(
    (await diagnosis()).map((row) => [row.resource, row.error]),
    [[laterBooking, "prior_event_changed"]],
  );
  await json("/admin/reconcile", { id: rejectedChange.request }, owner);
  assert.deepEqual(
    (await diagnosis()).map((row) => row.error),
    ["prior_event_changed"],
  );
  // Crawlers fetch raw HTML and cards without a cookie, a browser or any calendar requests.
  const crawlerRequests = outbound;
  for (const [i, row] of file.links.entries()) {
    for (const lang of ["en", "it"])
      Object.assign(row.config.text[lang], {
        title: "Visit " + i + " " + lang,
        socialTitle: "Preview " + i + " " + lang + " <studio> & friends",
        socialDescription: "Details " + i + " " + lang + ' "today"',
        imageAlt: "Card " + i + " " + lang + " 'design'",
      });
  }
  await json(
    "/admin/config",
    { file, revision: (await state()).revision, dry: false },
    owner,
  );
  const previewState = await state();
  const keys = file.links.map(
    (row) => previewState.links.find((v) => v.id === row.id).key,
  );
  const head = async (key, lang) =>
    (await mf.dispatchFetch(origin + "/b/" + key + "?lang=" + lang)).text();
  const images = [];
  for (const [i, key] of keys.entries()) {
    for (const lang of ["en", "it"]) {
      const raw = await head(key, lang);
      const expectedTitle =
        "Preview " + i + " " + lang + " &lt;studio&gt; &amp; friends";
      const expectedDescription =
        "Details " + i + " " + lang + " &quot;today&quot;";
      const expectedAlt = "Card " + i + " " + lang + " &#39;design&#39;";
      for (const [field, expected] of Object.entries({
        "og:title": expectedTitle,
        "twitter:title": expectedTitle,
        "og:description": expectedDescription,
        "twitter:description": expectedDescription,
        "og:image:alt": expectedAlt,
        "twitter:image:alt": expectedAlt,
        "og:image:type": "image/png",
        "og:image:width": "600",
        "og:image:height": "315",
        "twitter:card": "summary_large_image",
        "og:locale": lang === "en" ? "en_US" : "it_IT",
      }))
        assert.ok(raw.includes(field + '" content="' + expected + '"'), field);
      assert.ok(!raw.includes("<studio>"));
      const escapedImage = raw.match(
        /property="og:image" content="([^"]+)"/,
      )[1];
      assert.ok(
        raw.includes('name="twitter:image" content="' + escapedImage + '"'),
      );
      const uri = escapedImage.replaceAll("&amp;", "&");
      assert.equal(new URL(uri).origin, origin);
      const image = await mf.dispatchFetch(uri);
      assert.equal(image.headers.get("Content-Type"), "image/png");
      const bytes = Buffer.from(await image.arrayBuffer());
      assert.equal(bytes.subarray(1, 4).toString(), "PNG");
      assert.deepEqual(
        [bytes.readUInt32BE(16), bytes.readUInt32BE(20)],
        [600, 315],
      );
      assert.deepEqual(
        Buffer.from(await (await mf.dispatchFetch(uri)).arrayBuffer()),
        bytes,
      );
      assert.ok(!images.some((previous) => previous.bytes.equals(bytes)));
      images.push({ uri, bytes });
    }
  }
  for (const path of [
    "/admin",
    "/manage?booking=" + receipt.id,
    "/status?attempt=" + retry.request,
  ]) {
    const res = await mf.dispatchFetch(origin + path);
    const raw = await res.text();
    assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
    assert.ok(res.headers.get("X-Robots-Tag").includes("noindex"));
    assert.ok(raw.includes("<title>Overlap</title>"));
    for (const marker of [
      receipt.id,
      retry.request,
      receipt.management,
      "Preview 0",
      "/card/",
      m.guest.email,
    ])
      assert.ok(!raw.includes(marker));
  }
  file.links[0].config.text.en.socialTitle = "";
  file.links[0].config.text.en.socialDescription = "";
  file.links[0].config.text.en.description = "Invitation summary";
  file.links[0].config.text.it.socialTitle = "Revised preview";
  file.links[1].config.enabled = false;
  await json(
    "/admin/config",
    { file, revision: previewState.revision, dry: false },
    owner,
  );
  assert.ok(
    (await head(keys[0], "it")).includes('og:title" content="Revised preview"'),
  );
  const fallback = await head(keys[0], "en");
  assert.ok(fallback.includes('og:title" content="Visit 0 en"'));
  assert.ok(
    fallback.includes('twitter:description" content="Invitation summary"'),
  );
  const disabled = await head(keys[1], "en");
  assert.ok(
    disabled.includes('og:image" content="' + origin + '/project.png"'),
  );
  assert.ok(!disabled.includes("Preview 1"));
  for (const { uri } of images) {
    const stale = await mf.dispatchFetch(uri, { redirect: "manual" });
    assert.equal(stale.status, 302);
    assert.equal(stale.headers.get("Location"), origin + "/project.png");
  }
  // Duplicating gives the replacement a new key. The withdrawn invitation stays generic.
  const newer = await state();
  const copy = await json(
    "/admin/tools/duplicate_booking_link",
    { id, revision: newer.revision, request: crypto.randomUUID() },
    owner,
  );
  const afterCopy = await state();
  const duplicate = afterCopy.links.find((row) => row.id === copy.data.id);
  assert.ok(duplicate && !keys.includes(duplicate.key));
  assert.ok((await head(duplicate.key, "it")).includes("/project.png"));
  await json(
    "/admin/tools/set_booking_link_status",
    {
      id: copy.data.id,
      enabled: true,
      revision: afterCopy.revision,
      request: crypto.randomUUID(),
    },
    owner,
  );
  const replacement = await head(duplicate.key, "it");
  assert.ok(replacement.includes('og:title" content="Revised preview"'));
  assert.ok(replacement.includes("/card/" + duplicate.key));
  assert.ok((await head(keys[1], "it")).includes("/project.png"));
  assert.equal(outbound, crawlerRequests);
});
