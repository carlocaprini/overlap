import { test } from "node:test";
import assert from "node:assert/strict";
import { Connections } from "../src/runtime/connections";
import { scopes } from "../src/providers/calendar";
import { random } from "../src/runtime/security";
import { store } from "./support";
test("OAuth binds role, session and PKCE; refusals preserve the existing grant", async (t) => {
  const db = store(),
    env = {
      PUBLIC_ORIGIN: "https://example.invalid",
      CAPABILITY_KEY: random(),
      CREDENTIAL_KEY: random(),
      GOOGLE_CLIENT_ID: "fixture-client",
      GOOGLE_CLIENT_SECRET: "fixture-secret",
    };
  const c = new Connections(db, env);
  let sub = "test-sub",
    grantScopes = scopes(true),
    access = "test-access",
    refresh: string | undefined = "test-refresh",
    verifier = "";
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const u = new URL(raw);
    if (u.pathname === "/token") {
      verifier = (init.body as URLSearchParams).get("code_verifier") ?? "";
      return Response.json({
        access_token: access,
        scope: grantScopes.join(" "),
        refresh_token: refresh,
        expires_in: 3600,
      });
    }
    if (u.pathname === "/v1/userinfo") return Response.json({ sub });
    if (u.pathname.endsWith("/calendarList"))
      return Response.json({
        items: [
          { id: "synthetic-source", summary: "Sample", accessRole: "owner" },
        ],
      });
    throw Error("Unexpected request");
  });
  const start = async (write = true) =>
    new URL((await c.start("owner-session", write)).url);
  const u = await start();
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("access_type"), "offline");
  const state = u.searchParams.get("state")!;
  await assert.rejects(
    c.exchange(state, "code", "different-session", () => {}),
    /invalid_grant/,
  );
  await c.exchange(state, "code", "owner-session", () => {});
  assert.equal(verifier.length, 43);
  await assert.rejects(
    c.exchange(state, "code", "owner-session", () => {}),
    /invalid_grant/,
  );
  const first = c.row("google")!;
  assert.equal((await c.credentials(first)).refresh, refresh);
  assert.ok(!first.secret.includes(refresh));
  sub = "another-sub";
  await assert.rejects(
    c.exchange(
      (await start()).searchParams.get("state")!,
      "code",
      "owner-session",
      () => {},
    ),
    /account_conflict/,
  );
  sub = first.identity;
  grantScopes = scopes(false);
  await assert.rejects(
    c.exchange(
      (await start()).searchParams.get("state")!,
      "code",
      "owner-session",
      () => {},
    ),
    /insufficient_grant/,
  );
  refresh = undefined;
  access = "next-access";
  const readonly = await start(false);
  assert.ok(!readonly.searchParams.get("scope")!.includes("events.owned"));
  await c.exchange(
    readonly.searchParams.get("state")!,
    "code",
    "owner-session",
    () => {},
  );
  assert.equal((await c.credentials(c.row("google")!)).refresh, "test-refresh");
  assert.equal(c.list()[0].sources[0].owner, false);
});
test("refresh is coalesced, preserves omitted refresh token and unchanged generation", async (t) => {
  const db = store(),
    c = new Connections(db, {
      PUBLIC_ORIGIN: "https://example.invalid",
      CAPABILITY_KEY: random(),
      CREDENTIAL_KEY: random(),
    });
  let calls = 0;
  await c.connect(
    "google",
    "one",
    { refresh: "original", write: true },
    [],
    0,
    () => {},
  );
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ access_token: "new", expires_in: 3600 });
  });
  const got = await Promise.all([c.google(), c.google(), c.google()]);
  assert.equal(calls, 1);
  assert.equal(got[0].token, "new");
  assert.equal(c.row("google")!.generation, 1);
  assert.equal((await c.credentials(c.row("google")!)).refresh, "original");
});

test("read-only reconnect preserves the existing write grant while an expired operation is unresolved", async () => {
  const { fixture } = await import("./support");
  const { db, ledger, provider, input } = fixture();
  provider.uncertain = true;
  const r = await ledger.submit(input(), "g", "s", () => {});
  db.run("UPDATE ops SET phase='review' WHERE id=?", r.operation);
  db.run("UPDATE bookings SET state='needs_review',start=1 WHERE id=?", r.id);
  const config = db.config();
  config.file.host.calendars.destination = null;
  db.save(config.file, config.revision, "owner", "switch");
  const service = new Connections(db, {
    PUBLIC_ORIGIN: "https://example.invalid",
    CAPABILITY_KEY: random(),
    CREDENTIAL_KEY: random(),
  });
  const previous = service.row("google")!;
  await assert.rejects(
    service.connect(
      "google",
      previous.identity,
      { write: false },
      [],
      service.epoch("google"),
      () => {},
    ),
    /destination_dependencies/,
  );
  assert.equal(service.row("google")!.secret, previous.secret);
});
test("transient refresh outages preserve grant health and retry deadlines; invalid_grant requires consent", async (t) => {
  const db = store(),
    env = {
      PUBLIC_ORIGIN: "https://example.invalid",
      CAPABILITY_KEY: random(),
      CREDENTIAL_KEY: random(),
    };
  const service = new Connections(db, env);
  await service.connect(
    "google",
    "account",
    { refresh: "original", write: true },
    [],
    0,
    () => {},
  );
  let calls = 0,
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () =>
    ++calls === 1
      ? new Response(null, { status: 503, headers: { "Retry-After": "120" } })
      : Response.json({ error: "invalid_grant" }, { status: 400 }),
  );
  await assert.rejects(service.google(), /provider_unavailable/);
  assert.equal(service.row("google")?.health, "unavailable");
  const fresh = new Connections(db, env);
  await assert.rejects(fresh.google(), /provider_unavailable/);
  assert.equal(calls, 1);
  now += 120001;
  await assert.rejects(fresh.google(), /invalid_grant/);
  assert.equal(fresh.row("google")?.health, "reauth_required");
  assert.equal(calls, 2);
});
