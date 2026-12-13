import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { Temporal } from "@js-temporal/polyfill";
import { slots, midnight, MIN, type Hold } from "../src/domain/availability";
import {
  defaultLink,
  emptyConfig,
  fileSchema,
  linkSchema,
  mergePatch,
} from "../src/domain/config";
const ms = Date.parse;
function setup() {
  const host = emptyConfig().host,
    l = defaultLink();
  host.paused = false;
  host.schedule.weekly = Array.from({ length: 7 }, () => [
    [540, 720],
    [720, 900],
  ]);
  l.enabled = true;
  l.notice = 0;
  return { host, l };
}
test("effective windows, overrides, notice, half-open buffers and patch invariants", () => {
  const { host, l } = setup(),
    now = ms("2026-03-25T00:00Z"),
    start = now + 9 * 60 * MIN;
  l.schedule.weekly = Array.from({ length: 7 }, () => [[540, 960]]);
  l.before = 5;
  l.after = 10;
  l.duration = 55;
  let got = slots(
    host,
    l,
    "l",
    now,
    [start, start + 6 * 60 * MIN],
    [[start + 65 * MIN, start + 70 * MIN]],
    [],
  );
  assert.ok(!got.includes(start));
  assert.ok(!got.includes(start + 15 * MIN));
  assert.ok(got.includes(start + 75 * MIN));
  host.schedule.overrides = [
    { from: "2026-03-25", through: "2026-03-25", windows: [] },
  ];
  assert.deepEqual(slots(host, l, "l", now, [start, start + day], [], []), []);
  host.schedule.overrides = [];
  l.notice = 600;
  l.horizon = 1;
  got = slots(host, l, "l", now, [start, start + 2 * day], [], []);
  assert.equal(got[0], now + 600 * MIN);
  assert.ok(got.at(-1)! < now + day);
  const merged = linkSchema.parse(
    mergePatch(l, {
      text: { it: { title: "Salve" } },
      schedule: { limits: { dayCount: 1 } },
    }),
  );
  assert.equal(merged.text.en.title, l.text.en.title);
  assert.equal(merged.text.it.title, "Salve");
  assert.equal(merged.schedule.limits.dayMinutes, null);
  assert.throws(() => linkSchema.parse({ ...l, duration: 61 }));
  assert.throws(() => linkSchema.parse({ ...l, unexpected: true }));
});
const day = 86400000;
test("Rome fold emits both 02:30 instants, gap omits them, date boundaries use the host zone", () => {
  const { host, l } = setup();
  host.profile.zone = "Europe/Rome";
  host.schedule.weekly = Array.from({ length: 7 }, () => [[60, 240]]);
  l.duration = 15;
  for (const [date, expected] of [
    ["2026-03-29", 0],
    ["2026-10-25", 2],
  ] as const) {
    const d = Temporal.PlainDate.from(date),
      from = midnight(d, host.profile.zone),
      through = midnight(d.add({ days: 1 }), host.profile.zone);
    const all = slots(host, l, "l", from, [from, through], [], []);
    const occurrences = all
      .map((ms) =>
        Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(
          host.profile.zone,
        ),
      )
      .filter((t) => t.hour === 2 && t.minute === 30);
    assert.equal(occurrences.length, expected);
    assert.equal(new Set(all).size, all.length);
  }
});
test("overnight windows normalize to separate dates and do not cross midnight", () => {
  const { host, l } = setup();
  host.schedule.weekly = [[[1320, 120]], [], [], [], [], [], []];
  l.duration = 60;
  const now = ms("2026-03-23T00:00Z"),
    all = slots(host, l, "l", now, [now, now + 2 * day], [], []);
  assert.ok(all.includes(now + 23 * 60 * MIN));
  assert.ok(!all.includes(now + 23.5 * 60 * MIN));
  assert.ok(all.includes(now + 25 * 60 * MIN));
});
test("period attribution and same-period moves at or above lowered capacity", () => {
  const { host, l } = setup();
  host.schedule.limits.dayCount = 1;
  host.schedule.limits.weekMinutes = 30;
  const now = ms("2026-12-28T00:00Z"),
    holds: Hold[] = [
      {
        booking: "old",
        link: "l",
        start: now + 9 * 60 * MIN,
        duration: 30,
        before: 0,
        after: 0,
      },
    ];
  assert.equal(slots(host, l, "l", now, [now, now + day], [], holds).length, 0);
  assert.ok(
    slots(host, l, "l", now, [now, now + day], [], holds, "old").includes(
      now + 11 * 60 * MIN,
    ),
  );
  holds.push({ ...holds[0], start: now + day + 9 * 60 * MIN });
  assert.equal(
    slots(host, l, "l", now, [now + day, now + 2 * day], [], holds).length,
    0,
  );
  assert.ok(
    slots(host, l, "l", now, [now + 7 * day, now + 8 * day], [], holds).length,
  );
});
test("seeded UTC oracle for policy grid, capacity and busy intervals", () => {
  const now = ms("2026-06-01T00:00Z");
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 60 }),
      fc.integer({ min: 1, max: 30 }),
      fc.integer({ min: 540, max: 899 }),
      fc.integer({ min: 0, max: 20 }),
      (duration, step, busy, before) => {
        const { host, l } = setup();
        Object.assign(l, { duration, step, before, after: 5 });
        const result = slots(
          host,
          l,
          "l",
          now,
          [now, now + day],
          [[now + busy * MIN, now + (busy + 30) * MIN]],
          [],
        );
        const expected: number[] = [];
        for (let m = 540; m < 900; m += step)
          if (
            m - before >= 540 &&
            m + duration + 5 <= 900 &&
            (m + duration + 5 <= busy || m - before >= busy + 30)
          )
            expected.push(now + m * MIN);
        assert.deepEqual(result, expected);
      },
    ),
    { numRuns: 70, seed: 736541 },
  );
});
test("overlapping same-specificity overrides fail validation", () => {
  const f = emptyConfig();
  f.host.schedule.overrides = [
    { from: "2026-12-01", through: "2026-12-04", windows: [] },
    { from: "2026-12-03", through: "2026-12-06", windows: [] },
  ];
  assert.equal(fileSchema.safeParse(f).success, false);
});
