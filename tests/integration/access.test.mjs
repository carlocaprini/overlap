import { holdRangeQuery } from "../../src/runtime/bookings.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test("owner idle and absolute deadlines, verifier rotation and MCP expiry reject protected mutations", async (t) => {
  const origin = "https://access.example.invalid",
    now = Date.now(),
    salt = randomBytes(16),
    password = randomBytes(18).toString("base64url");
  const verifier = (value) =>
    [
      "scrypt1",
      salt.toString("base64url"),
      scryptSync(value, salt, 32, {
        N: 32768,
        r: 8,
        p: 3,
        maxmem: 67108864,
      }).toString("base64url"),
    ].join(".");
  const dir = await mkdtemp(join(tmpdir(), "overlap-auth-"));
  const worker = await readFile(".build/worker.js", "utf8");
  const options = (key) =>
    convertV4MiniflareOptions({
      name: "access",
      host: "127.0.0.1",
      port: 0,
      cf: {},
      modules: true,
      script: "Date.now = () => " + now + ";\n" + worker,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      unsafeInspectDurableObjects: true,
      durableObjectsPersist: dir,
      durableObjects: { HOST: { className: "HostObject", useSQLite: true } },
      bindings: {
        PUBLIC_ORIGIN: origin,
        OWNER_VERIFIER: key,
        CAPABILITY_KEY: "s".repeat(43),
        CREDENTIAL_KEY: "s".repeat(43),
      },
    });
  const mf = new Miniflare(options(verifier(password)));
  t.after(async () => {
    await mf.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  function send(path, body, session = {}) {
    return mf.dispatchFetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...session,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function login(value) {
    const res = await send("/api/v1/login", { password: value });
    assert.equal(res.status, 200);
    return {
      Cookie: res.headers.get("set-cookie").split(";")[0],
      "X-CSRF": (await res.json()).csrf,
    };
  }
  // Invalid requests from one visitor must not exhaust the shared password budget.
  for (let i = 0; i < 21; i++)
    await send(
      "/api/v1/login",
      { password: "incorrect" },
      { "CF-Connecting-IP": "192.0.2.1" },
    );
  const cleanLogin = await send(
    "/api/v1/login",
    { password },
    { "CF-Connecting-IP": "192.0.2.2" },
  );
  assert.equal(cleanLogin.status, 200);
  const owner = {
    Cookie: cleanLogin.headers.get("set-cookie").split(";")[0],
    "X-CSRF": (await cleanLogin.json()).csrf,
  };
  const ownerState = await (
    await send("/api/v1/admin/state", undefined, owner)
  ).json();
  // The real Worker rejects an arbitrary test-mail recipient before any send.
  const arbitraryRecipient = await send(
    "/api/v1/admin/email/test",
    {
      lang: "en",
      revision: ownerState.revision,
      request: crypto.randomUUID(),
      to: "another@example.invalid",
    },
    owner,
  );
  assert.equal(arbitraryRecipient.status, 422);
  const db = await mf.unsafeGetDurableObjectStorage("access", "HostObject", {
    name: "installation",
  });
  const issued = await send(
    "/api/v1/admin/token",
    { name: "Scheduling", scopes: ["availability:write"], days: 1 },
    owner,
  );
  assert.equal(issued.status, 200);
  const grant = await issued.json();
  // Exhausting the anonymous budget must not block an authenticated owner or MCP grant.
  await db.exec(
    "INSERT INTO budgets VALUES('host',?,600) ON CONFLICT(key) DO UPDATE SET until=excluded.until,count=excluded.count",
    now + 60000,
  );
  const publicVisitors = () =>
    db.exec(
      "SELECT count(*) AS count FROM budgets WHERE key LIKE 'visitor:%' AND instr(substr(key,9),':')=0",
    );
  const countBefore = (await publicVisitors())[0].count;
  assert.equal(
    (
      await send("/api/v1/unknown", undefined, {
        "CF-Connecting-IP": "198.51.100.3",
      })
    ).status,
    429,
  );
  assert.equal((await publicVisitors())[0].count, countBefore);
  assert.equal((await send("/api/v1/admin/state")).status, 429);
  assert.equal(
    (
      await send(
        "/api/v1/admin/logout",
        {},
        {
          Cookie: owner.Cookie,
          "X-CSRF": "invalid",
        },
      )
    ).status,
    429,
  );
  assert.equal(
    (await send("/api/v1/admin/state", undefined, owner)).status,
    200,
  );
  const listed = await send(
    "/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { Authorization: "Bearer " + grant.secret },
  );
  assert.equal(listed.status, 200);
  const mcpCount = (
    await db.exec("SELECT count FROM budgets WHERE key='host:mcp'")
  )[0].count;
  await db.exec("UPDATE budgets SET count=60 WHERE key=?", "token:" + grant.id);
  const overLimit = await send(
    "/mcp",
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { Authorization: "Bearer " + grant.secret },
  );
  assert.equal(overLimit.status, 429);
  assert.equal(
    (await db.exec("SELECT count FROM budgets WHERE key='host:mcp'"))[0].count,
    mcpCount,
  );
  await db.exec("UPDATE budgets SET count=1 WHERE key=?", "token:" + grant.id);
  await db.exec("DELETE FROM budgets WHERE key='host'");
  const state = () => db.exec("SELECT revision,body FROM config");
  // Exercise the real listing with an active grant older than a full legacy page.
  await db.exec(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<105) INSERT INTO tokens SELECT 'old-'||i,'Expired grant','digest-'||i,'[]',0,0,1,NULL FROM n",
  );
  let cursor = "",
    found = false;
  for (let page = 0; page < 6; page++) {
    const res = await send(
      "/api/v1/admin/tokens?limit=20" + cursor,
      undefined,
      owner,
    );
    assert.equal(res.status, 200);
    const rows = await res.json();
    if (page < 5) assert.equal(rows.length, 20);
    found ||= rows.some((row) => row.id === grant.id && !row.revoked);
    cursor = "&before=" + rows.at(-1).position;
  }
  assert.equal(found, true);
  async function seedBooking(id, status, at) {
    await db.exec(
      "INSERT INTO bookings(id,link,version,state,start,duration,before,after,destination,event,guest,snapshot,salt,manage,status,etag,meet,ended) VALUES(?, 'link', 1, ?, ?,30,0,0,'dest',?,'{}',?,'','','','','',NULL)",
      id,
      status,
      at,
      id,
      JSON.stringify({ name: "Studio Loop", title: "Meeting" }),
    );
  }
  for (let i = 0; i < 9; i++)
    await seedBooking(
      "past-outcome-" + i,
      i % 2 ? "failed" : "cancelled",
      now + (i + 1) * 60000,
    );
  const overview = async () =>
    (await (await send("/api/v1/admin/state", undefined, owner)).json())
      .upcoming;
  assert.deepEqual(await overview(), []);
  await seedBooking("scheduled", "confirmed", now + 86400000);
  assert.deepEqual(
    (await overview()).map((row) => row.id),
    ["scheduled"],
  );
  const mutation = (revision) => ({
    request: crypto.randomUUID(),
    revision,
    confirmed: true,
    paused: true,
  });
  const tool = (token, revision) =>
    send(
      "/mcp",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "set_booking_pause", arguments: mutation(revision) },
      },
      { Authorization: "Bearer " + token },
    );
  await db.exec("UPDATE tokens SET expires=? WHERE id=?", now + 1, grant.id);
  const first = (await state())[0].revision;
  const accepted = await tool(grant.secret, first);
  assert.equal(accepted.status, 200);
  assert.ok((await state())[0].revision > first);
  const snapshot = await state();
  await db.exec("UPDATE tokens SET expires=? WHERE id=?", now, grant.id);
  assert.equal((await tool(grant.secret, snapshot[0].revision)).status, 401);
  await tool(grant.secret, snapshot[0].revision);
  const knownDenials = () =>
    db.exec(
      "SELECT actor,action,resource FROM audit WHERE outcome='denied' AND actor=?",
      grant.id,
    );
  const expiredLogs = await knownDenials();
  assert.equal(expiredLogs.length, 1);
  assert.equal(expiredLogs[0].action, "token_authentication");
  await db.exec("UPDATE tokens SET expires=? WHERE id=?", now + 1000, grant.id);
  for (const id of [grant.id, grant.id, crypto.randomUUID()])
    assert.equal(
      (await send("/api/v1/admin/revoke", { id }, owner)).status,
      200,
    );
  assert.equal(
    (await db.exec("SELECT revoked FROM tokens WHERE id=?", grant.id))[0]
      .revoked,
    1,
  );
  const revocations = await (
    await send("/api/v1/admin/activity?action=revoke_token", undefined, owner)
  ).json();
  assert.deepEqual(
    revocations.map((row) => [row.resource, row.outcome]),
    [[grant.id, "success"]],
  );
  await db.exec(
    "UPDATE audit SET at=? WHERE actor=? AND outcome='denied'",
    now - 60001,
    grant.id,
  );
  assert.equal((await tool(grant.secret, snapshot[0].revision)).status, 401);
  assert.equal((await tool(grant.secret, snapshot[0].revision)).status, 401);
  assert.equal((await knownDenials()).length, 2);
  const logSize = async () =>
    (await db.exec("SELECT count(*) n FROM audit"))[0].n;
  const beforeUnknown = await logSize();
  assert.equal(
    (await tool(randomBytes(32).toString("base64url"), snapshot[0].revision))
      .status,
    401,
  );
  assert.equal(await logSize(), beforeUnknown);
  await db.exec("UPDATE sessions SET idle=? WHERE kind='owner'", now + 1);
  assert.equal(
    (await send("/api/v1/admin/state?refresh=passive", undefined, owner))
      .status,
    200,
  );
  assert.equal(
    (await db.exec("SELECT idle FROM sessions WHERE kind='owner'"))[0].idle,
    now + 1,
  );
  await db.exec("UPDATE sessions SET idle=? WHERE kind='owner'", now);
  assert.equal(
    (await send("/api/v1/admin/state?refresh=passive", undefined, owner))
      .status,
    401,
  );
  for (const field of ["idle", "expires"]) {
    await db.exec(
      "UPDATE sessions SET idle=?,expires=? WHERE kind='owner'",
      now + 86400000,
      now + 86400000,
    );
    await db.exec(
      "UPDATE sessions SET " + field + "=? WHERE kind='owner'",
      now + 1,
    );
    assert.equal(
      (await send("/api/v1/admin/state", undefined, owner)).status,
      200,
    );
    await db.exec(
      "UPDATE sessions SET " + field + "=? WHERE kind='owner'",
      now,
    );
    assert.equal(
      (
        await send(
          "/api/v1/admin/tools/set_booking_pause",
          mutation(snapshot[0].revision),
          owner,
        )
      ).status,
      401,
    );
    assert.deepEqual(await state(), snapshot);
  }
  await db.exec(
    "UPDATE sessions SET idle=?,expires=? WHERE kind='owner'",
    now + 86400000,
    now + 86400000,
  );
  assert.equal(
    (await send("/api/v1/admin/state", undefined, owner)).status,
    200,
  );
  await db.exec(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<400) INSERT INTO holds SELECT 'scheduled','link',?+i*60000,30,0,0 FROM n",
    now - 60 * 86400000,
  );
  await db.exec("INSERT INTO holds VALUES('scheduled','link',?,30,0,0)", now);
  for (const table of [
    "focus_intents",
    "focus_ops",
    "focus_holds",
    "focus_blocks",
  ])
    await db.exec("DROP TABLE " + table);
  await db.exec("DELETE FROM migrations WHERE version>=3");
  const replacement = randomBytes(18).toString("base64url");
  await mf.setOptions(options(verifier(replacement)));
  assert.equal(
    (
      await send(
        "/api/v1/admin/tools/set_booking_pause",
        mutation(snapshot[0].revision),
        owner,
      )
    ).status,
    401,
  );
  const current = await login(replacement);
  const reopened = await mf.unsafeGetDurableObjectStorage(
    "access",
    "HostObject",
    { name: "installation" },
  );
  const plan = await reopened.exec(
    "EXPLAIN QUERY PLAN " + holdRangeQuery,
    now - 60000,
    now + 60000,
  );
  assert.ok(
    plan.some((row) =>
      /SEARCH holds USING INDEX holds_start.*start>.*start</i.test(row.detail),
    ),
    JSON.stringify(plan),
  );
  assert.deepEqual(
    (await reopened.exec(holdRangeQuery, now - 60000, now + 60000)).map(
      (r) => r.start,
    ),
    [now],
  );
  const currentState = await send("/api/v1/admin/state", undefined, current);
  assert.equal(currentState.status, 200);
  assert.equal((await currentState.json()).revision, snapshot[0].revision);
});
