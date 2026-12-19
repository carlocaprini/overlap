import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support";
import { eventTitleTemplate, renderEventTitle } from "../src/domain/config";
import { catalog } from "../src/mcp/tools";
import type { Connections } from "../src/runtime/connections";
import { Google } from "../src/providers/calendar";
import type { Mutation } from "../src/runtime/bookings";

const ok = () => {};

test("event title templates accept only bounded literal placeholders", () => {
  for (const value of [
    "Hello {{guest.name}}",
    "{{host.name}} / {{guest.name}}",
    "",
  ]) {
    assert.equal(eventTitleTemplate.safeParse(value).success, true);
  }
  for (const value of [
    "Hello {{guest.email}}",
    "{{guest.name}",
    "unsafe\nheader",
    "{{guest.name}}".repeat(12),
  ]) {
    assert.equal(eventTitleTemplate.safeParse(value).success, false);
  }
  assert.equal(
    renderEventTitle(
      "{{guest.name}} / {{host.name}}",
      "{{guest.name}}",
      "<Guest>",
    ),
    "<Guest> / {{guest.name}}",
  );
});

for (const language of ["en", "it"] as const) {
  test(
    "calendar title snapshots per link and language: " + language,
    async (t) => {
      const { db, ledger, provider, input, id } = fixture();
      const summaries: string[] = [];
      t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        summaries.push(JSON.parse(String(init?.body)).summary);
        return new Response(null, { status: 204 });
      });
      const google = new Google("synthetic");
      const { file, revision } = db.config();
      file.host.profile.name = "Sample Host";
      file.links[0].config.eventTitle = {
        en: "Session {{host.name}} & {{guest.name}}",
        it: "Incontro {{guest.name}}",
      };
      db.save(file, revision, "owner", "edit");
      const titles: string[] = [];
      const write = provider.write.bind(provider);
      provider.write = async (kind, intent) => {
        titles.push(intent.title);
        if (kind !== "cancel") await google.write(kind, intent);
        return write(kind, intent);
      };
      const m = input();
      m.guest!.name = "Guest {{host.name}}";
      m.guest!.locale = language;
      const created = await ledger.submit(m, "guest", "status", ok);
      const expected =
        language === "it"
          ? "Incontro Guest {{host.name}}"
          : "Session Sample Host & Guest {{host.name}}";
      assert.equal(titles[0], expected);
      assert.equal(summaries[0], expected);
      const saved = ledger.booking(created.id)!;
      assert.equal(
        JSON.parse(saved.snapshot).title,
        language === "it" ? "Incontro" : "Meeting",
      );
      assert.equal(JSON.parse(saved.guest).eventTitle, expected);
      const edit = db.config();
      edit.file.links[0].config.eventTitle = { en: "Changed", it: "" };
      db.save(edit.file, edit.revision, "owner", "edit");
      const move: Mutation = {
        kind: "move",
        booking: saved.id,
        link: id,
        version: saved.version,
        revision: db.config().revision,
        request: crypto.randomUUID(),
        confirmed: true,
        start: saved.start + 120 * 60000,
      };
      const moved = await ledger.submit(move, "guest", "status", ok);
      assert.equal(moved.phase, "done");
      assert.equal(titles[1], expected);
      const current = ledger.booking(saved.id)!;
      const cancel: Mutation = {
        kind: "cancel",
        booking: saved.id,
        link: id,
        version: current.version,
        revision: db.config().revision,
        request: crypto.randomUUID(),
        confirmed: true,
      };
      assert.equal(
        (await ledger.submit(cancel, "guest", "status", ok)).phase,
        "done",
      );
      ledger.redact(saved.id, "owner");
      assert.equal(
        JSON.parse(ledger.booking(saved.id)!.guest).eventTitle,
        undefined,
      );
    },
  );
}

test("localized fallback, legacy default, separate links and MCP patches", async (t) => {
  const { db, ledger, input, provider } = fixture();
  const summaries: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    summaries.push(JSON.parse(String(init?.body)).summary);
    return new Response(null, { status: 204 });
  });
  const google = new Google("synthetic");
  const { file, revision } = db.config();
  file.links[0].config.eventTitle = { en: "English {{guest.name}}", it: "" };
  const other = crypto.randomUUID();
  file.links.push({
    id: other,
    config: {
      ...structuredClone(file.links[0].config),
      slug: "other",
      eventTitle: { en: "", it: "Altro" },
    },
  });
  db.save(file, revision, "owner", "edit");
  const actor = { id: "owner", canReadLinks: () => true, allow: () => {} };
  const tools = catalog(
    db,
    {} as Connections,
    ledger,
    actor,
    "https://example.invalid",
  );
  const cfg = db.config();
  await tools.update_booking_link.call({
    id: other,
    revision: cfg.revision,
    request: crypto.randomUUID(),
    patch: { eventTitle: { it: "Secondo" } },
  });
  assert.equal(
    db.config().file.links.find((l) => l.id === other)!.config.eventTitle!.it,
    "Secondo",
  );
  const titles: string[] = [];
  const write = provider.write.bind(provider);
  provider.write = async (kind, intent) => {
    titles.push(intent.title);
    if (kind !== "cancel") await google.write(kind, intent);
    return write(kind, intent);
  };
  const first = input();
  first.guest!.locale = "it";
  assert.equal(
    (await ledger.submit(first, "guest", "status", ok)).phase,
    "done",
  );
  const second = input(120);
  second.link = other;
  second.guest!.locale = "it";
  assert.equal(
    (await ledger.submit(second, "guest", "status", ok)).phase,
    "done",
  );
  assert.deepEqual(titles, ["English Sample Guest", "Secondo"]);
  assert.deepEqual(summaries, titles);
  const legacy = db.config();
  delete legacy.file.links[0].config.eventTitle;
  db.save(legacy.file, legacy.revision, "owner", "edit");
  const third = input(240);
  assert.equal(
    (await ledger.submit(third, "guest", "status", ok)).phase,
    "done",
  );
  assert.equal(titles[2], "Meeting");
  assert.equal(summaries[2], "Meeting");
});

test("MCP can initialize a language on legacy links and explicitly clear both", async () => {
  const { db, ledger, input, id } = fixture();
  const actor = { id: "owner", canReadLinks: () => true, allow: () => {} };
  const tools = catalog(
    db,
    {} as Connections,
    ledger,
    actor,
    "https://example.invalid",
  );
  await tools.update_booking_link.call({
    id,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    patch: { eventTitle: { en: "Configured" } },
  });
  assert.deepEqual(db.config().file.links[0].config.eventTitle, {
    en: "Configured",
    it: "",
  });
  await tools.update_booking_link.call({
    id,
    revision: db.config().revision,
    request: crypto.randomUUID(),
    patch: { eventTitle: { en: "", it: "" } },
  });
  assert.deepEqual(db.config().file.links[0].config.eventTitle, {
    en: "",
    it: "",
  });
  const result = await ledger.submit(input(), "guest", "status", ok);
  const title = (
    await ledger.intent(
      ledger.booking(result.id)!,
      ledger.operation(result.operation)!,
    )
  ).title;
  assert.equal(title, "Meeting");
});

test("uncertain create retries retain the original rendered calendar title", async () => {
  const { db, ledger, provider, input } = fixture();
  const cfg = db.config();
  cfg.file.links[0].config.eventTitle = {
    en: "Original {{guest.name}}",
    it: "",
  };
  db.save(cfg.file, cfg.revision, "owner", "edit");
  provider.afterWrite = async () => { throw Error("response lost"); };
  const result = await ledger.submit(input(), "guest", "status", ok);
  assert.equal(result.phase, "intent");
  const changed = db.config();
  changed.file.links[0].config.eventTitle = { en: "Changed", it: "" };
  db.save(changed.file, changed.revision, "owner", "edit");
  const observedTitles: string[] = [];
  const observe = provider.observe.bind(provider);
  provider.observe = async (intent) => {
    observedTitles.push(intent.title);
    return observe(intent);
  };
  provider.afterWrite = undefined;
  await ledger.reconcile(result.operation);
  assert.deepEqual(observedTitles, ["Original Sample Guest"]);
  assert.equal(provider.writes, 1);
  assert.equal(ledger.booking(result.id)!.state, "confirmed");
  assert.equal(
    (
      await ledger.intent(
        ledger.booking(result.id)!,
        ledger.operation(result.operation)!,
      )
    ).title,
    "Original Sample Guest",
  );
});
