import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { Temporal } from "@js-temporal/polyfill";
import {
  slots,
  midnight,
  MIN,
  hasUpcomingHostHours,
  type Hold,
} from "../src/domain/availability";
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

test("seeded busy and capacity restrictions agree with a UTC oracle and cannot add slots", () => {
  const now = ms("2026-06-07T00:00Z"); // Sunday and Monday straddle two ISO weeks.
  const dayNumber = (start: number) => Math.floor(start / day);
  const isoWeek = (start: number) => Math.floor((dayNumber(start) + 3) / 7);
  const interval = fc.record({
    offset: fc.integer({ min: 0, max: 1 }),
    minute: fc.integer({ min: 510, max: 890 }),
    length: fc.integer({ min: 1, max: 90 }),
  });
  const held = fc.record({
    offset: fc.integer({ min: -1, max: 1 }),
    minute: fc.integer({ min: 510, max: 890 }),
    duration: fc.constantFrom(15, 30, 45),
    other: fc.boolean(),
  });
  fc.assert(
    fc.property(
      fc.array(interval, { maxLength: 4 }),
      interval,
      fc.array(held, { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      fc.constantFrom("dayCount", "weekCount", "dayMinutes", "weekMinutes"),
      fc.integer({ min: 1, max: 6 }),
      fc.integer({ min: 1, max: 4 }),
      (original, extra, reservations, global, field, units, difference) => {
        const { host, l } = setup();
        l.duration = 30;
        l.step = 15;
        l.before = 5;
        l.after = 5;
        const toInterval = (v: typeof extra): [number, number] => {
          const start = now + v.offset * day + v.minute * MIN;
          return [start, start + v.length * MIN];
        };
        const busy = original.map(toInterval);
        const expanded = [...busy, toInterval(extra)];
        const holds: Hold[] = reservations.map((r, i) => ({
          booking: String(i),
          link: r.other ? "other" : "selected",
          start: now + r.offset * day + r.minute * MIN,
          duration: r.duration,
          before: 5,
          after: 5,
        }));
        const tighter = units * (field.endsWith("Minutes") ? 30 : 1);
        const looser =
          tighter + difference * (field.endsWith("Minutes") ? 30 : 1);
        const limits = global ? host.schedule.limits : l.schedule.limits;
        // The opposite scope stays constrained as the selected limit changes.
        (global ? l : host).schedule.limits.dayCount = 3;
        function oracle(intervals: [number, number][], cap: number) {
          const result: number[] = [];
          for (const date of [now, now + day]) {
            const period = field.startsWith("week") ? isoWeek : dayNumber;
            const relevant = holds.filter(
              (h) =>
                (global || h.link === "selected") &&
                period(h.start) === period(date),
            );
            const otherScopeDay = holds.filter(
              (h) =>
                (!global || h.link === "selected") &&
                dayNumber(h.start) === dayNumber(date),
            );
            if (otherScopeDay.length + 1 > 3) continue;
            const usage = field.endsWith("Minutes")
              ? 30 + relevant.reduce((n, h) => n + h.duration, 0)
              : 1 + relevant.length;
            if (usage > cap) continue;
            for (let offset = 540; offset < 900; offset += 15) {
              if (offset - 5 < 540 || offset + 35 > 900) continue;
              const start = date + offset * MIN,
                a = start - 5 * MIN,
                b = start + 35 * MIN;
              if (intervals.some(([from, to]) => a < to && from < b)) continue;
              if (
                holds.some(
                  (h) =>
                    a < h.start + (h.duration + 5) * MIN &&
                    h.start - 5 * MIN < b,
                )
              )
                continue;
              result.push(start);
            }
          }
          return result;
        }
        function evaluate(intervals: [number, number][], cap: number) {
          limits[field] = cap;
          const actual = slots(
            host,
            l,
            "selected",
            now,
            [now, now + 2 * day],
            intervals,
            holds,
          );
          assert.deepEqual(actual, oracle(intervals, cap));
          assert.equal(new Set(actual).size, actual.length);
          return new Set(actual);
        }
        const baseline = evaluate(busy, looser);
        for (const value of evaluate(expanded, looser))
          assert.ok(baseline.has(value));
        for (const value of evaluate(busy, tighter))
          assert.ok(baseline.has(value));
      },
    ),
    { seed: 309751, numRuns: 160 },
  );
});

test("host and link exact dates override ranges independently before their windows intersect", () => {
  const { host, l } = setup();
  l.duration = l.step = 30;
  l.schedule.weekly = Array.from({ length: 7 }, () => [[570, 780]]);
  host.schedule.overrides = [
    { from: "2026-03-24", through: "2026-03-27", windows: [[600, 840]] },
    { from: "2026-03-25", through: "2026-03-25", windows: [] },
    { from: "2026-03-26", through: "2026-03-26", windows: [[720, 900]] },
  ];
  l.schedule.overrides = [
    { from: "2026-03-24", through: "2026-03-27", windows: [[540, 720]] },
    { from: "2026-03-25", through: "2026-03-25", windows: [[480, 1020]] },
    { from: "2026-03-26", through: "2026-03-26", windows: [[780, 960]] },
    { from: "2026-03-27", through: "2026-03-27", windows: [] },
  ];
  const weekly = [
    "09:30",
    "10:00",
    "10:30",
    "11:00",
    "11:30",
    "12:00",
    "12:30",
  ];
  const expected: Record<string, string[]> = {
    "2026-03-23": weekly,
    "2026-03-24": ["10:00", "10:30", "11:00", "11:30"],
    "2026-03-25": [],
    "2026-03-26": ["13:00", "13:30", "14:00", "14:30"],
    "2026-03-27": [],
    "2026-03-28": weekly,
  };
  const now = ms("2026-03-23T00:00Z");
  for (const hostOrder of [
    host.schedule.overrides,
    host.schedule.overrides.toReversed(),
  ]) {
    host.schedule.overrides = hostOrder;
    for (const linkOrder of [
      l.schedule.overrides,
      l.schedule.overrides.toReversed(),
    ]) {
      l.schedule.overrides = linkOrder;
      for (const [date, times] of Object.entries(expected)) {
        const from = ms(date + "T00:00Z");
        assert.deepEqual(
          slots(host, l, "l", now, [from, from + day], [], []),
          times.map((time) => ms(date + "T" + time + "Z")),
          date,
        );
      }
    }
  }
});

test("owner overview counts only remaining host hours within the enabled booking horizon", () => {
  const { host } = emptyConfig();
  host.profile.zone = "Europe/Rome";
  host.schedule.overrides = [
    { from: "2027-10-31", through: "2027-10-31", windows: [[120, 150]] },
  ];
  // Rome's 02:00–02:30 interval occurs twice when daylight saving time ends.
  assert.equal(hasUpcomingHostHours(host, ms("2027-10-31T00:50Z"), 1), true);
  assert.equal(hasUpcomingHostHours(host, ms("2027-10-31T01:30Z"), 1), false);
  assert.equal(hasUpcomingHostHours(host, ms("2027-10-29T12:00Z"), 1), false);
});
