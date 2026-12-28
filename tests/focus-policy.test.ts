import { test } from "node:test";
import assert from "node:assert/strict";
import {
  focusSlots,
  type FocusSchedule,
  type Hold,
  MIN,
} from "../src/domain/availability";

const now = Date.parse("2026-03-23T00:00:00Z");
const at = (hours: number) => now + hours * 60 * MIN;
const policy: FocusSchedule = {
  enabled: true,
  weekly: Array.from({ length: 7 }, () => [[540, 720]]),
  overrides: [],
  dayCount: 1,
  horizon: 30,
  notice: 0,
  before: 0,
  after: 0,
};
const hold = (id: string, start: number): Hold => ({
  booking: id,
  link: id,
  start,
  duration: 30,
  before: 0,
  after: 0,
});

test("focus capacity is independent while guest and focus reservations both protect time", () => {
  const guest = hold("guest", at(9));
  const available = focusSlots(
    "UTC",
    policy,
    30,
    now,
    [at(9), at(12)],
    [],
    [guest],
    [],
  );
  assert.ok(!available.includes(at(9)));
  assert.ok(available.includes(at(9.5)));
  const focus = hold("focus", at(10));
  assert.deepEqual(
    focusSlots(
      "UTC",
      policy,
      30,
      now,
      [at(9), at(12)],
      [],
      [guest, focus],
      [focus],
    ),
    [],
  );
  const moved = focusSlots(
    "UTC",
    policy,
    30,
    now,
    [at(9), at(12)],
    [],
    [guest, focus],
    [focus],
    "focus",
  );
  assert.ok(moved.includes(at(9.5)));
  assert.ok(!moved.includes(at(10)));
});

test("focus respects disabled state, overrides, busy intervals and protected buffers", () => {
  assert.deepEqual(
    focusSlots(
      "UTC",
      { ...policy, enabled: false },
      30,
      now,
      [at(9), at(12)],
      [],
      [],
      [],
    ),
    [],
  );
  assert.deepEqual(
    focusSlots(
      "UTC",
      {
        ...policy,
        overrides: [{ from: "2026-03-23", through: "2026-03-23", windows: [] }],
      },
      30,
      now,
      [at(9), at(12)],
      [],
      [],
      [],
    ),
    [],
  );
  const available = focusSlots(
    "UTC",
    { ...policy, before: 15, after: 15 },
    30,
    now,
    [at(9), at(12)],
    [[at(10), at(10.5)]],
    [],
    [],
  );
  assert.ok(!available.includes(at(9)));
  assert.ok(!available.includes(at(9.5)));
  assert.ok(available.includes(at(10.75)));
});

test("focus configuration defaults closed and requires a selected destination", async () => {
  const { defaultFocusPolicy, focusPolicySchema, isSelectedFocusDestination } =
    await import("../src/domain/focus");
  const initial = defaultFocusPolicy();
  assert.equal(initial.enabled, false);
  assert.equal(initial.destination, null);
  assert.deepEqual(
    initial.weekly,
    Array.from({ length: 7 }, () => []),
  );
  assert.equal(
    focusPolicySchema.safeParse({ ...initial, weekly: null }).success,
    false,
  );
  assert.equal(
    focusPolicySchema.safeParse({ ...initial, dayCount: 0 }).success,
    false,
  );
  assert.equal(
    focusPolicySchema.safeParse({ ...initial, dayCount: 49 }).success,
    false,
  );
  assert.equal(
    focusPolicySchema.safeParse({ ...initial, enabled: true }).success,
    false,
  );
  const chosen = {
    ...initial,
    destination: { provider: "icloud" as const, id: "local-id" },
  };
  assert.equal(
    isSelectedFocusDestination(chosen, { google: [], icloud: [] }),
    false,
  );
  assert.equal(
    isSelectedFocusDestination(chosen, { google: [], icloud: ["local-id"] }),
    true,
  );
  assert.equal(
    focusPolicySchema.safeParse({ ...chosen, enabled: true }).success,
    false,
  );
  assert.equal(
    focusPolicySchema.safeParse({
      ...chosen,
      enabled: true,
      weekly: policy.weekly,
    }).success,
    true,
  );
});

test("a focus reservation blocks guest time without consuming guest capacity", async () => {
  const { slots } = await import("../src/domain/availability");
  const { defaultLink, emptyConfig } = await import("../src/domain/config");
  const host = emptyConfig().host;
  host.paused = false;
  host.schedule.weekly = Array.from({ length: 7 }, () => [[540, 720]]);
  host.schedule.limits.dayCount = 1;
  const link = defaultLink();
  link.enabled = true;
  link.notice = 0;
  const focus = hold("focus", at(9));
  const available = slots(
    host,
    link,
    "guest-link",
    now,
    [at(9), at(12)],
    [],
    [focus],
    undefined,
    undefined,
    [],
  );
  assert.ok(!available.includes(at(9)));
  assert.ok(available.includes(at(9.5)));
});

test("focus grid handles both daylight-saving folds and skips missing local time", async () => {
  const { Temporal } = await import("@js-temporal/polyfill");
  for (const [date, count] of [
    ["2026-03-29", 0],
    ["2026-10-25", 2],
  ] as const) {
    const zone = "Europe/Rome";
    const d = Temporal.PlainDate.from(date);
    const from = d.toZonedDateTime(zone).epochMilliseconds;
    const to = d.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
    const actual = focusSlots(
      zone,
      { ...policy, weekly: Array.from({ length: 7 }, () => [[60, 240]]) },
      30,
      from,
      [from, to],
      [],
      [],
      [],
    );
    const matches = actual.filter((start) => {
      const local =
        Temporal.Instant.fromEpochMilliseconds(start).toZonedDateTimeISO(zone);
      return local.hour === 2 && local.minute === 30;
    });
    assert.equal(matches.length, count);
  }
});

test("legacy configuration upgrades disabled and v2 requires an explicitly selected destination", async () => {
  const { emptyConfig } = await import("../src/domain/config");
  const { focusFileSchema, upgradeFocusConfig } =
    await import("../src/domain/focus");
  const current = emptyConfig();
  current.host.calendars.google = ["selected"];
  current.host.calendars.destination = "destination";
  const { focus: _focus, ...host } = current.host;
  const legacy = { schemaVersion: 1, host, links: current.links };
  const upgraded = upgradeFocusConfig(legacy);
  assert.equal(upgraded.schemaVersion, 2);
  assert.equal(upgraded.host.focus.enabled, false);
  assert.equal(upgraded.host.focus.destination, null);
  assert.deepEqual(upgraded.host.calendars, legacy.host.calendars);
  const selected = structuredClone(upgraded);
  selected.host.focus.destination = { provider: "google", id: "selected" };
  assert.equal(focusFileSchema.safeParse(selected).success, true);
  selected.host.focus.destination = { provider: "google", id: "destination" };
  assert.equal(focusFileSchema.safeParse(selected).success, false);
  assert.throws(() => upgradeFocusConfig({ ...legacy, schemaVersion: 3 }));
});
