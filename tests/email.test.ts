import { deliveryStatus } from "../src/runtime/confirmation-store";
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

const allow = () => {};
const sender = "host@example.invalid";
const guest = "guest@example.invalid";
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
async function mailFixture(t: TestContext) {
  const f = fixture(),
    settings = env(),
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
  let response = () => Response.json({ id: "message" });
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
  f.db.run("UPDATE confirmation_jobs SET due=0");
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
    "overlap-backup-v1",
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
    assert.equal((await f.mail.test("it", f.id, rev, allow)).state, "accepted");
  await assert.rejects(
    f.mail.test("it", undefined, rev, allow),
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
