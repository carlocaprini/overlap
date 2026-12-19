import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support";
import { eventTitleTemplate, renderEventTitle } from "../src/domain/config";
import { catalog } from "../src/mcp/tools";
import type { Connections } from "../src/runtime/connections";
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
    async () => {
      const { db, ledger, provider, input, id } = fixture();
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

test("localized fallback, legacy default, separate links and MCP patches", async () => {
  const { db, ledger, input, provider } = fixture();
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
  const legacy = db.config();
  delete legacy.file.links[0].config.eventTitle;
  db.save(legacy.file, legacy.revision, "owner", "edit");
  const third = input(240);
  assert.equal(
    (await ledger.submit(third, "guest", "status", ok)).phase,
    "done",
  );
  assert.equal(titles[2], "Meeting");
});
