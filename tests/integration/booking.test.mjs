import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { defaultLink } from "../../src/domain/config.ts";
import { scopes } from "../../src/providers/calendar.ts";

test("the protected Worker verifies fresh proofs, recovers exact creates, and fences disabled invitations", async (t) => {
  const origin = "https://booking.example.invalid",
    salt = randomBytes(16),
    password = randomBytes(24).toString("base64url");
  const proofs = new Set(),
    events = new Map();
  let writes = 0,
    unavailable = true;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: {},
      modules: true,
      scriptPath: ".build/worker.js",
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
        const u = new URL(req.url);
        if (
          u.href === "https://challenges.cloudflare.com/turnstile/v0/siteverify"
        ) {
          const body = new URLSearchParams(await req.text()),
            token = body.get("response");
          assert.equal(body.get("secret"), "synthetic");
          const success = Boolean(token && !proofs.has(token));
          proofs.add(token);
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
        const observed = events.get(u.pathname.split("/").pop());
        if (observed) return Response.json(observed);
        throw Error("Unexpected synthetic transport");
      },
    }),
  );
  t.after(() => mf.dispose());
  function send(path, body, session = {}) {
    return mf.dispatchFetch(origin + "/api/v1" + path, {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        Origin: origin,
        ...(session.cookie && { Cookie: session.cookie }),
        ...(session.csrf && { "X-CSRF": session.csrf }),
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
  const state = () => json("/admin/state", undefined, owner);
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
  const path =
    "/invites/" + snapshot.links.find((row) => row.id === id).key + "/book";
  const draft = await session("/draft", {});
  const start = new Date();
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
  const success = await book(retry, "proof-two");
  assert.equal(success.status, 201);
  const accepted = await success.json();
  assert.equal(writes, 1);
  assert.equal(proofs.size, 2);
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
  assert.equal(proofs.size, 2);
  assert.equal(writes, 1);

  file.links[0].config.enabled = true;
  const secondId = crypto.randomUUID(),
    secondConfig = structuredClone(file.links[0].config);
  secondConfig.duration = 15;
  file.links.push({ id: secondId, config: secondConfig });
  const guest2 = await session("/draft", {});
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
    for (const result of results) await result.body?.cancel();
  }
});
