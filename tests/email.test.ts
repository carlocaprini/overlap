import {
  actionableConfirmations,
  deliveryStatus,
} from "../src/runtime/confirmation-store";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emailTemplate,
  hostEmail,
  renderEmail,
  sampleEmail,
} from "../src/domain/email";
import { gmailScope, mailScopes, mime } from "../src/providers/gmail";
import { Connections } from "../src/runtime/connections";
import { Notifications } from "../src/runtime/notifications";
import { backupOperation } from "../src/runtime/backup";
import { random, seal, unseal } from "../src/runtime/security";
import type { TestContext } from "node:test";
import { catalog } from "../src/mcp/tools";
import { fixture, store } from "./support";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const allow = () => {};
const sender = "host@example.invalid";
const guest = "guest@example.invalid";
test("physical details remain plain text in both localized custom confirmations", () => {
  for (const lang of ["en", "it"] as const) {
    const message = renderEmail(
      emailTemplate(
        { enabled: true, body: { [lang]: "Custom message" } },
        undefined,
        lang,
      ),
      {
        lang,
        name: "Guest",
        host: "Host",
        title: "Meeting",
        zone: "UTC",
        start: Date.UTC(2030, 0, 1),
        duration: 30,
        manage: "https://example.invalid/manage#sample",
        meeting: {
          method: "in_person",
          source: "host_default",
          venue: "Example Hall",
          address: "1 Example Street",
          instructions: "Use <side> entrance\nRing once",
        },
      },
    );
    assert.match(message.text, /1 Example Street/);
    assert.match(message.text, /Use <side> entrance\nRing once/);
    assert.match(message.html, /&lt;side&gt;/);
    assert.doesNotMatch(
      message.text,
      /meeting link is unavailable|link per l’incontro non è disponibile/,
    );
  }
});
const env = () => ({
  PUBLIC_ORIGIN: "https://booking.example.invalid",
  CAPABILITY_KEY: random(),
  CREDENTIAL_KEY: random(),
  GOOGLE_CLIENT_ID: "fixture-client",
  GOOGLE_CLIENT_SECRET: "fixture-secret",
});
function unpack(raw: string) {
  const message = Buffer.from(raw, "base64url").toString();
  const parts = [
    ...message.matchAll(
      /Content-Transfer-Encoding: base64\r\n\r\n([\s\S]+?)\r\n--/g,
    ),
  ].map((m) => Buffer.from(m[1], "base64").toString());
  return { message, text: parts[0], html: parts[1] };
}
test("localized templates inherit, preserve explicit empty fields and keep required actions across DST", () => {
  const host = {
    enabled: true,
    body: { en: "Hello **{{guest.name}}**" },
    signature: "[Support](https://support.example.invalid/help?a=1&b=2)",
  };
  const it = emailTemplate(
    { ...host, signatures: { it: "" } },
    { enabled: true, body: { it: "" }, subject: { it: " " } },
    "it",
  );
  const sample = sampleEmail(it, "it", false);
  assert.equal(sample.subject, "Prenotazione confermata");
  assert.doesNotMatch(sample.text, /Hello|Support|Ciao/);
  assert.match(sample.text, /Gestisci prenotazione/);
  const msg = renderEmail(emailTemplate(host, undefined, "en"), {
    name: "A *B* & C",
    host: "Host",
    title: "Meeting",
    lang: "en",
    start: Date.UTC(2030, 2, 31, 0, 45),
    duration: 30,
    zone: "Europe/Rome",
    manage: "https://example.invalid/manage#sample",
  });
  assert.match(msg.html, /<strong>A \*B\* &amp; C<\/strong>/);
  assert.match(msg.html, /help\?a=1&amp;b=2/);
  assert.match(msg.text, /1:45.*3:15/);
  assert.match(msg.text, /Europe\/Rome/);
  for (const body of [
    "{{guest.email}}",
    "{{guest.firstName}}",
    "{{unfinished",
    "[example](http://example.invalid)",
    "text".repeat(1000),
  ])
    assert.equal(
      hostEmail.safeParse({ enabled: true, body: { en: body } }).success,
      false,
    );
  assert.equal(
    hostEmail.safeParse({ enabled: true, subject: { it: "two\nlines" } })
      .success,
    false,
  );
  assert.throws(() =>
    mime(
      sender,
      "Host",
      guest,
      { ...msg, subject: "two\nlines" },
      crypto.randomUUID(),
    ),
  );
});
test("send consent verifies same subject and refreshable scope without altering Calendar", async (t) => {
  const f = fixture(),
    c = new Connections(f.db, env()),
    previous = c.row("google")!;
  let subject = "synthetic",
    verified = true,
    scope = mailScopes.join(" "),
    refreshedScope = scope,
    offline = true,
    revoking = false;
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    if (raw.endsWith("userinfo"))
      return Response.json({
        sub: subject,
        email: sender,
        email_verified: verified,
      });
    assert.ok(raw.endsWith("/token"));
    const refresh =
      (init.body as URLSearchParams).get("grant_type") === "refresh_token";
    if (refresh && revoking)
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({
      access_token: "fixture-access",
      refresh_token: offline ? "fixture-refresh" : undefined,
      expires_in: 30,
      scope: refresh ? refreshedScope : scope,
    });
  });
  const start = async () => {
    const u = new URL((await c.start("owner", false, true)).url);
    assert.deepEqual(u.searchParams.get("scope")?.split(" "), [
      "openid",
      "email",
      gmailScope,
    ]);
    assert.equal(u.searchParams.get("access_type"), "offline");
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    return u.searchParams.get("state")!;
  };
  const connect = async () =>
    c.exchange(await start(), "sample", "owner", allow);
  await connect();
  const first = c.mailGrant();
  assert.equal(first?.email, sender);
  assert.ok(
    !JSON.stringify(f.db.one("SELECT secret FROM gmail_grant")).includes(
      "fixture-refresh",
    ),
  );
  verified = false;
  await assert.rejects(connect, /unverified_sender/);
  verified = true;
  subject = "elsewhere";
  await assert.rejects(connect, /account_conflict/);
  subject = "synthetic";
  scope = "openid email";
  await assert.rejects(connect, /insufficient_grant/);
  scope = mailScopes.join(" ");
  refreshedScope = "openid email";
  await assert.rejects(connect, /insufficient_grant/);
  refreshedScope = scope;
  offline = false;
  await assert.rejects(connect, /offline_grant_required/);
  offline = true;
  assert.deepEqual(c.mailGrant(), first);
  const stale = await start();
  await connect();
  await assert.rejects(
    c.exchange(stale, "sample", "owner", allow),
    /stale_grant/,
  );
  revoking = true;
  await assert.rejects(c.mailAccess(), /invalid_grant/);
  assert.equal(c.mailGrant()?.health, "reauth_required");
  assert.deepEqual(c.row("google"), previous);
});
async function mailFixture(t: TestContext, f = fixture()) {
  const settings = env(),
    c = new Connections(f.db, settings);
  const { file, revision } = f.db.config();
  file.host.confirmationEmail = {
    enabled: true,
    signature: "Original closing",
  };
  file.links[0].config.confirmationEmail = { enabled: true };
  f.db.save(file, revision, "owner", "setup");
  const secret = await seal(settings.CREDENTIAL_KEY, "gmail:synthetic", {
    access: "fixture-access",
    refresh: "fixture-refresh",
    expires: Date.now() + 3600000,
  });
  f.db.run(
    "INSERT INTO gmail_grant VALUES(1,'synthetic',?,1,?,'verified')",
    sender,
    secret,
  );
  f.db.run("INSERT INTO connection_epochs VALUES('gmail',1)");
  const messages: string[] = [];
  let response: () => Response | Promise<Response> = () =>
    Response.json({ id: "message" });
  const handler = t.mock.method(
    globalThis,
    "fetch",
    async (raw: string, init: RequestInit) => {
      assert.equal(
        raw,
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      );
      assert.equal(init.method, "POST");
      messages.push(JSON.parse(String(init.body)).raw);
      return response();
    },
  );
  const mail = new Notifications(f.db, f.ledger, c);
  return {
    ...f,
    mail,
    c,
    settings,
    messages,
    handler,
    setResponse: (fn: typeof response) => {
      response = fn;
    },
    status: (id: string) => deliveryStatus(f.db, id),
  };
}
test("confirmed create enqueues once, uses the frozen template and latest verified move, with a durable MIME envelope", async (t) => {
  const f = await mailFixture(t),
    input = f.input();
  const first = await f.ledger.submit(input, "guest", "status", allow);
  assert.equal(f.status(first.id).state, "queued");
  assert.equal(f.messages.length, 0);
  await f.ledger.submit(input, "guest", "status", allow);
  const { file, revision } = f.db.config();
  file.host.confirmationEmail!.signature = "New closing";
  f.db.save(file, revision, "owner", "edit");
  const target = input.start! + 3600000;
  await f.ledger.submit(
    {
      kind: "move",
      link: f.id,
      booking: first.id,
      start: target,
      confirmed: true,
      version: f.ledger.booking(first.id)!.version,
      revision: f.db.config().revision,
      request: crypto.randomUUID(),
    },
    "owner",
    "",
    allow,
  );
  await Promise.all([
    f.mail.drain(),
    new Notifications(f.db, f.ledger, f.c).drain(),
  ]);
  assert.equal(f.messages.length, 1);
  assert.equal(f.status(first.id).state, "accepted");
  const payload = unpack(f.messages[0]);
  assert.match(payload.message, /multipart\/alternative/);
  assert.match(payload.message, /To: guest@example.invalid\r\n/);
  assert.match(payload.message, /<host@example.invalid>/);
  assert.match(payload.text, /Original closing/);
  assert.doesNotMatch(payload.text, /New closing/);
  assert.match(payload.text, /11:00/);
  assert.match(payload.html, /manage#/);
  assert.equal(f.ledger.booking(first.id)?.state, "confirmed");
  await f.mail.drain();
  assert.equal(f.messages.length, 1);
});
test("only definite throttling retries; ambiguous responses survive restart and manual resends require acknowledgment and idempotency", async (t) => {
  const f = await mailFixture(t);
  const { id } = await f.ledger.submit(f.input(), "guest", "status", allow);
  f.setResponse(
    () =>
      new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
  );
  const now = Date.now();
  await f.mail.drain();
  assert.equal(f.status(id).state, "queued");
  assert.ok(f.mail.next()! >= now + 120000);
  const deadline = f.mail.next()!;
  t.mock.method(Date, "now", () => deadline);
  f.setResponse(() => {
    throw Error("lost response");
  });
  await f.mail.drain();
  assert.equal(f.status(id).state, "uncertain");
  await new Notifications(f.db, f.ledger, f.c).drain();
  assert.equal(f.messages.length, 2);
  const rev = f.status(id).revision,
    request = crypto.randomUUID();
  await assert.rejects(
    f.mail.resend(id, rev, request, false, allow),
    /confirm_duplicate_risk/,
  );
  await f.mail.resend(id, rev, request, true, allow);
  await f.mail.resend(id, rev, request, true, allow);
  f.setResponse(() => new Response(null, { status: 400 }));
  await f.mail.drain();
  assert.equal(f.status(id).state, "failed");
  assert.equal(f.messages.length, 3);
  f.db.run("UPDATE confirmation_jobs SET state='sending',due=0");
  await f.mail.drain();
  assert.equal(f.status(id).state, "uncertain");
  assert.equal(f.messages.length, 3);
});
test("missing consent, later opt-in, disabled links, redaction and isolated restore never backfill", async (t) => {
  const f = await mailFixture(t);
  f.c.removeMail();
  const { id } = await f.ledger.submit(f.input(), "guest", "hash", allow);
  assert.equal(f.status(id).reason, "setup_required");
  const config = f.db.config();
  config.file.host.confirmationEmail = { enabled: false };
  f.db.save(config.file, config.revision, "owner", "disable");
  const second = await f.ledger.submit(f.input(60), "guest", "hash2", allow);
  assert.equal(f.status(second.id).state, "not_scheduled");
  const saved = (await backupOperation(
    f.db,
    f.settings,
    "/admin/backup",
    {},
    allow,
  )) as { envelope: string };
  const data = await unseal<{ snapshot: Record<string, unknown> }>(
    f.settings.CREDENTIAL_KEY,
    "overlap-backup-v2",
    saved.envelope,
  );
  assert.equal(data.snapshot.gmail_grant, undefined);
  assert.equal(data.snapshot.confirmation_jobs, undefined);
  const target = store();
  await backupOperation(
    target,
    f.settings,
    "/admin/restore",
    { envelope: saved.envelope, confirmIsolation: true },
    allow,
  );
  assert.equal(deliveryStatus(target, id).state, "not_scheduled");
  assert.throws(() => target.writable(), /restore_quarantine/);
  f.db.run("UPDATE bookings SET state='cancelled' WHERE id=?", id);
  f.ledger.redact(id, "owner");
  assert.equal(f.status(id).state, "not_scheduled");
  assert.equal(f.messages.length, 0);
});
test("global disable, sender reconnect, cancellation and dispatch budget suppress pending confirmations", async (t) => {
  const f = await mailFixture(t);
  const create = async (offset: number) =>
    (await f.ledger.submit(f.input(offset), "guest", "hash", allow)).id;
  const disabled = await create(0);
  const cfg = f.db.config();
  cfg.file.links[0].config.confirmationEmail = { enabled: false };
  f.db.save(cfg.file, cfg.revision, "owner", "disable");
  assert.equal(f.status(disabled).state, "suppressed");
  cfg.file.links[0].config.confirmationEmail = { enabled: true };
  f.db.save(cfg.file, cfg.revision + 1, "owner", "enable");
  const cancelled = await create(60);
  await f.ledger.submit(
    {
      kind: "cancel",
      revision: f.db.config().revision,
      link: f.id,
      booking: cancelled,
      version: f.ledger.booking(cancelled)!.version,
      confirmed: true,
      request: crypto.randomUUID(),
    },
    "owner",
    "",
    allow,
  );
  const limited = await create(120);
  f.db.run(
    "INSERT INTO budgets VALUES('mail:host',?,100)",
    Date.now() + 86400000,
  );
  await f.mail.drain();
  assert.equal(f.status(limited).reason, "send_limit");
  const stale = await create(180);
  f.db.run("UPDATE gmail_grant SET generation=2");
  await f.mail.drain();
  assert.equal(f.status(stale).reason, "sender_changed");
  assert.equal(f.messages.length, 0);
});
test("test mail uses synthetic details, only the verified recipient and a separate test budget", async (t) => {
  const f = await mailFixture(t),
    rev = f.db.config().revision;
  for (let i = 0; i < 3; i++)
    assert.equal(
      (await f.mail.test("it", f.id, rev, crypto.randomUUID(), allow)).state,
      "accepted",
    );
  await assert.rejects(
    f.mail.test("it", undefined, rev, crypto.randomUUID(), allow),
    /rate_limited/,
  );
  const { message, text } = unpack(f.messages[0]);
  assert.match(message, /To: host@example.invalid/);
  assert.match(text, /example.invalid\/manage#sample/);
  assert.match(text, /Alex Green/);
  assert.equal(f.messages.length, 3);
});

test("recovered Google creation schedules once, using the originally verified sender and an external meeting link", async (t) => {
  const f = await mailFixture(t),
    cfg = f.db.config();
  cfg.file.links[0].config.meeting = {
    method: "custom_url",
    url: "https://room.example.invalid/recovery",
    allowGuestOverride: false,
  };
  f.db.save(cfg.file, cfg.revision, "owner", "meeting");
  f.provider.afterWrite = async () => {
    throw Error("Lost Calendar acknowledgment");
  };
  const r = await f.ledger.submit(f.input(), "guest", "status", allow);
  assert.equal(f.status(r.id).state, "prepared");
  await f.mail.drain();
  assert.equal(f.messages.length, 0);
  f.provider.afterWrite = undefined;
  await f.ledger.execute(r.operation);
  assert.equal(f.status(r.id).state, "queued");
  await f.mail.drain();
  assert.match(unpack(f.messages[0]).html, /room.example.invalid\/recovery/);
  await f.ledger.execute(r.operation);
  await f.mail.drain();
  assert.equal(f.messages.length, 1);
});
test("expired appointments, uncertain moves and erased capabilities keep pending jobs from sending", async (t) => {
  const f = await mailFixture(t);
  const a = await f.ledger.submit(f.input(), "guest", "hash", allow);
  f.db.run("UPDATE bookings SET start=0 WHERE id=?", a.id);
  await f.mail.drain();
  assert.equal(f.status(a.id).reason, "ineligible");
  const b = await f.ledger.submit(f.input(60), "guest", "hash", allow);
  f.db.run("UPDATE bookings SET manage='' WHERE id=?", b.id);
  await f.mail.drain();
  assert.equal(f.status(b.id).reason, "ineligible");
  const d = await f.ledger.submit(f.input(120), "guest", "hash", allow);
  f.provider.uncertain = true;
  await f.ledger.submit(
    {
      kind: "move",
      link: f.id,
      booking: d.id,
      version: f.ledger.booking(d.id)!.version,
      revision: f.db.config().revision,
      start: f.input(180).start,
      confirmed: true,
      request: crypto.randomUUID(),
    },
    "owner",
    "",
    allow,
  );
  await f.mail.drain();
  assert.equal(f.status(d.id).reason, "operation_pending");
  assert.equal(f.messages.length, 0);
});

test("host settings preserve profile and enforce scoped reads, idempotency and expected revision", async (t) => {
  const f = await mailFixture(t);
  const permissions = new Set(["settings:write"]);
  const tools = catalog(
    f.db,
    f.c,
    f.ledger,
    {
      id: "fixture-owner",
      canReadLinks: () => false,
      allow: (s) => {
        if (!permissions.has(s)) throw Error("forbidden");
      },
    },
    f.settings.PUBLIC_ORIGIN,
  );
  const original = f.db.config();
  const update = {
    revision: original.revision,
    request: crypto.randomUUID(),
    confirmationEmail: { enabled: true, signature: "Sample closing" },
  };
  const applied = await tools.update_host_settings.call(update);
  assert.deepEqual(await tools.update_host_settings.call(update), applied);
  await assert.rejects(
    tools.update_host_settings.call({
      ...update,
      confirmationEmail: { enabled: false },
    }),
    /request_conflict/,
  );
  await assert.rejects(
    tools.update_host_settings.call({
      ...update,
      request: crypto.randomUUID(),
    }),
    /stale_revision/,
  );
  await assert.rejects(tools.get_host_settings.call({}), /forbidden/);
  permissions.add("settings:read");
  assert.deepEqual(await tools.get_host_settings.call({}), {
    revision: original.revision + 1,
    confirmationEmail: update.confirmationEmail,
    profile: original.file.host.profile,
  });
  assert.equal(
    Object.keys(tools).some((v) => /send|gmail/.test(v)),
    false,
  );
});

test("pre-feature ledger migration and opt-in preserve historical creates without backfill", async (t) => {
  const legacy = fixture();
  const confirmed = await legacy.ledger.submit(
    legacy.input(),
    "guest",
    "old1",
    allow,
  );
  legacy.provider.afterWrite = async () => {
    throw Error("Lost Calendar acknowledgment");
  };
  const pending = await legacy.ledger.submit(
    legacy.input(60),
    "guest",
    "old2",
    allow,
  );
  assert.equal(pending.phase, "intent");
  // These two optional tables are absent in the pre-feature version-3 schema.
  legacy.db.run("DROP TABLE gmail_grant");
  legacy.db.run("DROP TABLE confirmation_jobs");
  assert.equal(legacy.db.config().file.host.confirmationEmail, undefined);
  legacy.db.migrate();
  const f = await mailFixture(t, legacy);
  f.provider.afterWrite = undefined;
  await f.ledger.execute(pending.operation);
  await f.mail.drain();
  for (const old of [confirmed, pending]) {
    assert.equal(f.ledger.booking(old.id)?.state, "confirmed");
    assert.equal(f.status(old.id).state, "not_scheduled");
  }
  assert.equal(f.messages.length, 0);
  const fresh = await f.ledger.submit(f.input(120), "guest", "new", allow);
  await f.mail.drain();
  assert.equal(f.status(fresh.id).state, "accepted");
  assert.equal(f.messages.length, 1);
});
test("outbox migrates existing confirmations and keeps notification kinds isolated", async (t) => {
  const f = await mailFixture(t);
  const booking = await f.ledger.submit(f.input(), "guest", "status", allow);
  const original = f.status(booking.id);
  f.db.run("ALTER TABLE confirmation_jobs RENAME TO new_jobs");
  f.db.run(
    "CREATE TABLE confirmation_jobs(booking TEXT PRIMARY KEY,template TEXT NOT NULL,subject TEXT NOT NULL,sender TEXT NOT NULL,generation INTEGER NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,reason TEXT NOT NULL DEFAULT '')",
  );
  f.db.run(
    "INSERT INTO confirmation_jobs SELECT booking,template,subject,sender,generation,state,due,attempt,revision,reason FROM new_jobs",
  );
  f.db.run("DROP TABLE new_jobs");
  f.db.migrate();
  assert.deepEqual(f.status(booking.id), original);
  f.db.run(
    "INSERT INTO confirmation_jobs(booking,kind,template,subject,sender,generation,state,due) VALUES(?,'other','','','',0,'queued',0)",
    booking.id,
  );
  await f.mail.drain();
  assert.equal(f.status(booking.id).state, "accepted");
  assert.equal(f.messages.length, 1);
  assert.equal(
    f.db.one<{ state: string }>(
      "SELECT state FROM confirmation_jobs WHERE booking=? AND kind='other'",
      booking.id,
    )?.state,
    "queued",
  );
  f.db.migrate();
  assert.equal(f.status(booking.id).state, "accepted");
});
test("daily per-recipient limit normalizes addresses and leaves other confirmed guests independent", async (t) => {
  const f = await mailFixture(t);
  for (let i = 0; i < 7; i++) {
    const input = f.input(i * 60);
    input.guest!.email =
      i === 6
        ? "second@example.invalid"
        : i === 5
          ? guest.toUpperCase()
          : guest;
    const r = await f.ledger.submit(input, "guest", "status", allow);
    await f.mail.drain();
    assert.equal(f.ledger.booking(r.id)?.state, "confirmed");
    assert.equal(f.status(r.id).state, i === 5 ? "suppressed" : "accepted");
    if (i === 5) assert.equal(f.status(r.id).reason, "send_limit");
  }
  assert.equal(f.messages.length, 6);
  assert.match(unpack(f.messages[5]).message, /To: second@example.invalid/);
});
test("throttled token refresh respects the provider deadline; revoked access gives actionable status", async (t) => {
  const f = await mailFixture(t),
    r = await f.ledger.submit(f.input(), "guest", "status", allow);
  const expired = await seal(f.settings.CREDENTIAL_KEY, "gmail:synthetic", {
    refresh: "fixture-refresh",
    expires: 0,
  });
  f.db.run("UPDATE gmail_grant SET secret=?", expired);
  let calls = 0,
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (raw: string) => {
    assert.ok(raw.endsWith("/token"));
    calls++;
    if (calls === 1)
      return new Response(null, {
        status: 429,
        headers: { "Retry-After": "3600" },
      });
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  });
  await f.mail.drain();
  assert.equal(f.mail.next(), now + 3600000);
  now += 3599999;
  await f.mail.drain();
  assert.equal(calls, 1);
  now++;
  await f.mail.drain();
  assert.equal(f.status(r.id).reason, "reauth_required");
  assert.equal(f.status(r.id).state, "suppressed");
  assert.equal(f.messages.length, 0);
});
for (const stage of ["refresh", "send"] as const) {
  test(
    "Gmail " +
      stage +
      " cooldown is shared across bookings and owner tests through restart",
    async (t) => {
      const f = await mailFixture(t);
      const first = await f.ledger.submit(f.input(), "guest", "status", allow);
      const second = await f.ledger.submit(
        f.input(60),
        "guest",
        "status2",
        allow,
      );
      let now = Date.now(),
        refreshes = 0,
        submissions = 0;
      t.mock.method(Date, "now", () => now);
      if (stage === "refresh") {
        const expired = await seal(
          f.settings.CREDENTIAL_KEY,
          "gmail:synthetic",
          {
            refresh: "fixture-refresh",
            expires: 0,
          },
        );
        f.db.run("UPDATE gmail_grant SET secret=?", expired);
      }
      const limited = () =>
        new Response(null, { status: 429, headers: { "Retry-After": "120" } });
      t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.endsWith("/token")) {
          refreshes++;
          if (stage === "refresh" && refreshes === 1) return limited();
          return Response.json({
            access_token: "new-access",
            expires_in: 3600,
            scope: mailScopes.join(" "),
          });
        }
        if (url.endsWith("/userinfo"))
          return Response.json({
            sub: "synthetic",
            email: sender,
            email_verified: true,
          });
        assert.ok(url.endsWith("/messages/send"));
        submissions++;
        if (stage === "send" && submissions === 1) return limited();
        return Response.json({ id: "message" });
      });
      const deadline = now + 120000;
      await f.mail.drain();
      const counts = () =>
        f.db
          .rows<{ attempt: number; due: number }>(
            "SELECT attempt,due FROM confirmation_jobs ORDER BY attempt",
          )
          .map(({ attempt, due }) => [attempt, due]);
      assert.deepEqual(counts(), [
        [0, deadline],
        [1, deadline],
      ]);
      const calls = [refreshes, submissions];
      assert.deepEqual(calls, stage === "refresh" ? [1, 0] : [0, 1]);
      const connections = new Connections(f.db, f.settings);
      const restarted = new Notifications(f.db, f.ledger, connections);
      assert.equal(connections.retryAt("google", f.c.epoch("google")), 0);
      now = deadline - 1;
      await restarted.drain();
      await assert.rejects(
        restarted.test(
          "en",
          undefined,
          f.db.config().revision,
          crypto.randomUUID(),
          allow,
        ),
        /provider_unavailable|rate_limited/,
      );
      assert.deepEqual([refreshes, submissions], calls);
      assert.deepEqual(counts(), [
        [0, deadline],
        [1, deadline],
      ]);
      now = deadline;
      await restarted.drain();
      for (const { id } of [first, second]) {
        assert.equal(f.status(id).state, "accepted");
        assert.equal(f.ledger.booking(id)!.state, "confirmed");
      }
      assert.equal(submissions, stage === "send" ? 3 : 2);
      assert.equal(refreshes, stage === "refresh" ? 2 : 0);
    },
  );
}
test("move completion preserves a concurrent token refresh cooldown across restart", async (t) => {
  const f = await mailFixture(t);
  const booking = await f.ledger.submit(f.input(), "guest", "status", allow);
  const expired = await seal(f.settings.CREDENTIAL_KEY, "gmail:synthetic", {
    refresh: "fixture-refresh",
    expires: 0,
  });
  f.db.run("UPDATE gmail_grant SET secret=?", expired);
  let now = Date.now(),
    tokenCalls = 0;
  t.mock.method(Date, "now", () => now);
  const tokenStarted = deferred<void>(),
    tokenReply = deferred<Response>();
  t.mock.method(globalThis, "fetch", async (raw: string) => {
    assert.ok(raw.endsWith("/token"));
    tokenCalls++;
    tokenStarted.resolve();
    return tokenReply.promise;
  });
  const drain = f.mail.drain();
  await tokenStarted.promise;
  const moveStarted = deferred<void>(),
    finishMove = deferred<void>();
  f.provider.afterWrite = async () => {
    moveStarted.resolve();
    await finishMove.promise;
  };
  const target = f.input(120).start;
  const move = f.ledger.submit(
    {
      kind: "move",
      link: f.id,
      booking: booking.id,
      start: target,
      version: f.ledger.booking(booking.id)!.version,
      revision: f.db.config().revision,
      confirmed: true,
      request: crypto.randomUUID(),
    },
    "owner",
    "",
    allow,
  );
  await moveStarted.promise;
  tokenReply.resolve(
    new Response(null, { status: 429, headers: { "Retry-After": "3600" } }),
  );
  await drain;
  const retry = () =>
    f.db.one<{ state: string; reason: string; due: number; attempt: number }>(
      "SELECT state,reason,due,attempt FROM confirmation_jobs WHERE booking=?",
      booking.id,
    );
  const expected = {
    state: "queued",
    reason: "token_unavailable",
    due: now + 3600000,
    attempt: 1,
  };
  assert.deepEqual({ ...retry() }, expected);
  finishMove.resolve();
  await move;
  assert.equal(f.ledger.booking(booking.id)!.start, target);
  assert.deepEqual({ ...retry() }, expected);
  now = expected.due - 1;
  await new Notifications(f.db, f.ledger, f.c).drain();
  assert.equal(tokenCalls, 1);
  assert.equal(f.messages.length, 0);
  assert.deepEqual({ ...retry() }, expected);
});
test("reviewing a move parks mail until the verified new time or appointment expiry", async (t) => {
  const f = await mailFixture(t),
    r = await f.ledger.submit(f.input(), "guest", "status", allow);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  f.provider.afterWrite = async () => {
    throw Error("Calendar response lost");
  };
  const move = await f.ledger.submit(
    {
      kind: "move",
      link: f.id,
      booking: r.id,
      version: f.ledger.booking(r.id)!.version,
      revision: f.db.config().revision,
      start: f.input(120).start,
      confirmed: true,
      request: crypto.randomUUID(),
    },
    "owner",
    "",
    allow,
  );
  f.db.run("UPDATE ops SET phase='review' WHERE id=?", move.operation);
  f.db.run("UPDATE bookings SET state='needs_review' WHERE id=?", r.id);
  await f.mail.drain();
  const parked = f.status(r.id);
  assert.equal(parked.reason, "operation_pending");
  assert.ok(f.mail.next()! > now + 4 * 3600000);
  now += 30 * 60000;
  await f.mail.drain();
  assert.deepEqual(f.status(r.id), parked);
  assert.equal(f.messages.length, 0);
  f.provider.afterWrite = undefined;
  await f.ledger.reconcile(move.operation);
  await f.mail.drain();
  assert.equal(f.status(r.id).state, "accepted");
  assert.equal(f.messages.length, 1);
  assert.match(unpack(f.messages[0]).text, /12:00/);
});
for (const scope of ["host", "link"] as const) {
  test(
    scope +
      " disable spanning an in-flight throttle suppresses further automatic attempts",
    async (t) => {
      const f = await mailFixture(t),
        r = await f.ledger.submit(f.input(), "guest", "status", allow);
      const entered = deferred<void>(),
        response = deferred<Response>();
      f.setResponse(() => {
        entered.resolve();
        return response.promise;
      });
      const sending = f.mail.drain();
      await entered.promise;
      const toggle = (enabled: boolean) => {
        const cfg = f.db.config();
        (scope === "host"
          ? cfg.file.host
          : cfg.file.links[0].config
        ).confirmationEmail!.enabled = enabled;
        f.db.save(cfg.file, cfg.revision, "owner", "toggle");
      };
      toggle(false);
      if (scope === "host") toggle(true);
      response.resolve(new Response(null, { status: 429 }));
      await sending;
      if (scope === "link") toggle(true);
      assert.equal(f.status(r.id).reason, "disabled");
      assert.equal(f.status(r.id).state, "suppressed");
      await new Notifications(f.db, f.ledger, f.c).drain();
      assert.equal(f.messages.length, 1);
    },
  );
}
test("setup suppression is historical once the verified sender is restored", async (t) => {
  const f = await mailFixture(t);
  f.db.run("UPDATE gmail_grant SET health='reauth_required'");
  const r = await f.ledger.submit(f.input(), "guest", "status", allow);
  assert.equal(actionableConfirmations(f.db), 1);
  f.db.run("UPDATE gmail_grant SET health='verified'");
  assert.equal(actionableConfirmations(f.db), 0);
  assert.equal(f.status(r.id).reason, "setup_required");
  await f.mail.drain();
  assert.equal(f.messages.length, 0);
});
test("owner test-send intents deduplicate concurrent calls, interrupted responses and changed payloads", async (t) => {
  const f = await mailFixture(t),
    request = crypto.randomUUID(),
    rev = f.db.config().revision;
  const entered = deferred<void>(),
    response = deferred<Response>();
  f.setResponse(() => {
    entered.resolve();
    return response.promise;
  });
  const send = () => f.mail.test("it", f.id, rev, request, allow);
  const first = send();
  await entered.promise;
  assert.equal((await send()).state, "sending");
  await assert.rejects(
    f.mail.test("en", f.id, rev, request, allow),
    /request_conflict/,
  );
  response.resolve(Response.json({ id: "accepted" }));
  await first;
  assert.equal(
    (
      await new Notifications(f.db, f.ledger, f.c).test(
        "it",
        f.id,
        rev,
        request,
        allow,
      )
    ).state,
    "accepted",
  );
  assert.equal(f.messages.length, 1);
  f.setResponse(() => {
    throw Error("lost response");
  });
  const another = crypto.randomUUID();
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await f.mail.test("it", f.id, rev, another, allow)).state,
      "uncertain",
    );
  assert.equal(f.messages.length, 2);
  f.db.run(
    "UPDATE requests SET result=? WHERE id=?",
    JSON.stringify({ state: "sending", started: 0 }),
    request,
  );
  assert.equal((await send()).state, "uncertain");
  assert.equal(f.messages.length, 2);
});

test("verified guest cancellation records statistics and suppresses queued confirmation", async (t) => {
  const f = await mailFixture(t);
  const created = await f.ledger.submit(f.input(), "guest", "status", allow);
  assert.equal(f.status(created.id).state, "queued");
  const recorded = () =>
    f.db.one<{ stat_confirmed: string | null; stat_cancelled: string | null }>(
      "SELECT stat_confirmed,stat_cancelled FROM bookings WHERE id=?",
      created.id,
    )!;
  assert.ok(recorded().stat_confirmed);
  await f.ledger.submit(
    {
      kind: "cancel",
      request: crypto.randomUUID(),
      booking: created.id,
      version: f.ledger.booking(created.id)!.version,
      link: f.id,
      revision: f.db.config().revision,
      confirmed: true,
    },
    "guest",
    "status",
    allow,
  );
  assert.equal(f.ledger.booking(created.id)?.state, "cancelled");
  assert.ok(recorded().stat_cancelled);
  assert.equal(f.status(created.id).state, "suppressed");
  await f.mail.drain();
  assert.equal(f.messages.length, 0);
});

test("confirmation uses the invitation title rather than the separate calendar event title", async (t) => {
  const f = await mailFixture(t);
  const current = f.db.config();
  current.file.links[0].config.text.en.title = "Public appointment";
  current.file.links[0].config.eventTitle = {
    en: "Private calendar title",
    it: "",
  };
  current.file.host.confirmationEmail!.body = {
    en: "Your appointment: {{booking.title}}",
  };
  f.db.save(current.file, current.revision, "owner", "edit");
  await f.ledger.submit(f.input(), "guest", "status", allow);
  await f.mail.drain();
  assert.equal(f.messages.length, 1);
  const mail = unpack(f.messages[0]);
  assert.match(mail.text, /Your appointment: Public appointment/);
  assert.doesNotMatch(mail.text, /Private calendar title/);
});
