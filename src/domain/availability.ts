import { Temporal } from "@js-temporal/polyfill";
import {
  localDate,
  type FocusPolicy,
  type Host,
  type Link,
  type Schedule,
} from "./config";
export const MIN = 60000;
export type Interval = [number, number];
export type Hold = {
  booking: string;
  link: string;
  start: number;
  duration: number;
  before: number;
  after: number;
};
export const overlaps = (a: Interval, b: Interval) =>
  a[0] < b[1] && b[0] < a[1];
export function envelope(
  h: Pick<Hold, "start" | "duration" | "before" | "after">,
): Interval {
  return [h.start - h.before * MIN, h.start + (h.duration + h.after) * MIN];
}
function normalize(rows: Interval[]) {
  const result: Interval[] = [];
  for (const [a, b] of rows.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else result.push([a, b]);
  }
  return result;
}
function windows(s: Schedule, d: Temporal.PlainDate): Interval[] {
  const key = d.toString(),
    match =
      s.overrides.find((r) => r.from === key && r.through === key) ??
      s.overrides.find((r) => r.from <= key && r.through >= key);
  if (match) return normalize([...match.windows]);
  if (!s.weekly) return [[0, 1440]];
  return normalize([
    ...s.weekly[d.dayOfWeek - 1].map(([a, b]): Interval => [
      a,
      b < a ? 1440 : b,
    ]),
    ...s.weekly[(d.dayOfWeek + 5) % 7]
      .filter(([a, b]) => a > b)
      .map(([, b]): Interval => [0, b]),
  ]);
}
export function midnight(d: Temporal.PlainDate, zone: string) {
  return d.toZonedDateTime(zone).epochMilliseconds;
}
// A civil day consists of a few UTC segments of constant offset. Mapping a
// wall-clock grid through each segment emits both folds and skips DST gaps.
function offsets(d: Temporal.PlainDate, zone: string) {
  const end = midnight(d.add({ days: 1 }), zone),
    base = midnight(d, "UTC");
  const segments: { from: number; to: number; wallZero: number }[] = [];
  let from = midnight(d, zone);
  while (from < end) {
    const instant =
      Temporal.Instant.fromEpochMilliseconds(from).toZonedDateTimeISO(zone);
    const transition =
      instant.getTimeZoneTransition("next")?.epochMilliseconds ?? end;
    const to = Math.min(end, transition);
    segments.push({
      from,
      to,
      wallZero: base - instant.offsetNanoseconds / 1000000,
    });
    from = to;
  }
  return segments;
}
// A configuration summary can establish host hours without reading any calendar.
export function hasUpcomingHostHours(host: Host, now: number, days: number) {
  const zone = host.profile.zone;
  let day = localDate(now, zone);
  for (let i = 0; i < days; i++, day = day.add({ days: 1 })) {
    const ranges = windows(host.schedule, day);
    if (!ranges.length) continue;
    for (const { from, to, wallZero } of offsets(day, zone)) {
      if (
        ranges.some(
          ([a, b]) =>
            Math.max(now, from, wallZero + a * MIN) <
            Math.min(to, wallZero + b * MIN),
        )
      )
        return true;
    }
  }
  return false;
}
function period(d: Temporal.PlainDate, weekly: boolean) {
  return (weekly ? d.subtract({ days: d.dayOfWeek - 1 }) : d).toString();
}
function withinCapacity(
  host: Host,
  link: Link,
  id: string,
  d: Temporal.PlainDate,
  holds: Hold[],
  moving?: string,
) {
  for (const weekly of [false, true]) {
    const p = period(d, weekly);
    for (const global of [true, false]) {
      const limits = (global ? host : link).schedule.limits;
      const count = weekly ? limits.weekCount : limits.dayCount,
        minutes = weekly ? limits.weekMinutes : limits.dayMinutes;
      if (count === null && minutes === null) continue;
      const charges = new Map<string, number>();
      for (const h of holds)
        if (
          (global || h.link === id) &&
          period(localDate(h.start, host.profile.zone), weekly) === p
        )
          charges.set(
            h.booking,
            Math.max(charges.get(h.booking) ?? 0, h.duration),
          );
      const prior = moving ? charges.get(moving) : undefined;
      const used = [...charges.values()].reduce((a, b) => a + b, 0);
      if (!prior && count !== null && charges.size + 1 > count) return false;
      if (
        (!prior || link.duration > prior) &&
        minutes !== null &&
        used + link.duration - (prior ?? 0) > minutes
      )
        return false;
    }
  }
  return true;
}
export type Exclusion =
  | "paused"
  | "disabled"
  | "capacity"
  | "window"
  | "notice"
  | "horizon"
  | "busy"
  | "reserved";
export function horizonEnd(now: number, zone: string, days: number) {
  return midnight(localDate(now, zone).add({ days }), zone);
}
interface GridPolicy {
  zone: string;
  schedules: [Schedule, Schedule];
  duration: number;
  before: number;
  after: number;
  step: number;
  notice: number;
  horizon: number;
}
function slotGrid(
  policy: GridPolicy,
  now: number,
  range: Interval,
  busy: Interval[],
  holds: Hold[],
  capacity: (date: Temporal.PlainDate) => boolean,
  excluded?: (reason: Exclusion) => void,
): number[] {
  if (!Number.isInteger(policy.step) || policy.step < 1 || range[0] >= range[1])
    return [];
  const zone = policy.zone;
  const horizon = horizonEnd(now, zone, policy.horizon),
    stop = Math.min(range[1], horizon);
  if (range[0] >= horizon) {
    excluded?.("horizon");
    return [];
  }
  const result = new Set<number>(),
    external = normalize([...busy]),
    reservations = normalize(holds.map(envelope));
  for (
    let d = localDate(Math.max(now, range[0]), zone);
    midnight(d, zone) < stop;
    d = d.add({ days: 1 })
  ) {
    if (!capacity(d)) {
      excluded?.("capacity");
      continue;
    }
    const restricted = windows(policy.schedules[1], d),
      segments = offsets(d, zone);
    for (const h of windows(policy.schedules[0], d))
      for (const l of restricted) {
        const first = Math.max(h[0], l[0]),
          last = Math.min(h[1], l[1]);
        if (first >= last) {
          excluded?.("window");
          continue;
        }
        const allowed = normalize(
          segments
            .map(({ from, to, wallZero }): Interval => [
              Math.max(from, wallZero + first * MIN),
              Math.min(to, wallZero + last * MIN),
            ])
            .filter(([a, b]) => a < b),
        );
        for (const { wallZero, from, to } of segments) {
          const floor = Math.max(from, range[0], wallZero + first * MIN);
          const firstStep = Math.max(
            0,
            Math.ceil((floor - wallZero - first * MIN) / (policy.step * MIN)),
          );
          for (
            let m = first + firstStep * policy.step;
            m < last;
            m += policy.step
          ) {
            const start = wallZero + m * MIN;
            if (start >= to || start >= stop) break;
            if (start < now + policy.notice * MIN) {
              excluded?.("notice");
              continue;
            }
            const span = envelope({ ...policy, start });
            if (!allowed.some(([a, b]) => a <= span[0] && span[1] <= b)) {
              excluded?.("window");
              continue;
            }
            if (external.some((b) => overlaps(b, span))) {
              excluded?.("busy");
              continue;
            }
            if (reservations.some((b) => overlaps(b, span))) {
              excluded?.("reserved");
              continue;
            }
            result.add(start);
          }
        }
      }
  }
  return [...result].sort((a, b) => a - b);
}

// Physical reservations are shared, while capacity belongs to the scheduling policy.
export function slots(
  host: Host,
  link: Link,
  id: string,
  now: number,
  range: Interval,
  busy: Interval[],
  holds: Hold[],
  moving?: string,
  excluded?: (reason: Exclusion) => void,
  capacityHolds: Hold[] = holds,
): number[] {
  if (host.paused || !link.enabled) {
    excluded?.(host.paused ? "paused" : "disabled");
    return [];
  }
  return slotGrid(
    {
      ...link,
      zone: host.profile.zone,
      schedules: [host.schedule, link.schedule],
    },
    now,
    range,
    busy,
    holds,
    (date) => withinCapacity(host, link, id, date, capacityHolds, moving),
    excluded,
  );
}

export type FocusSchedule = Omit<FocusPolicy, "destination">;

// focusHolds charge focus capacity; every hold, including guest holds, blocks time.
export function focusSlots(
  zone: string,
  policy: FocusSchedule,
  duration: 30 | 45 | 60,
  now: number,
  range: Interval,
  busy: Interval[],
  allHolds: Hold[],
  focusHolds: Hold[],
  moving?: string,
  excluded?: (reason: Exclusion) => void,
): number[] {
  if (!policy.enabled) {
    excluded?.("disabled");
    return [];
  }
  const schedule: Schedule = {
    weekly: policy.weekly,
    overrides: policy.overrides,
    limits: {
      dayCount: null,
      dayMinutes: null,
      weekCount: null,
      weekMinutes: null,
    },
  };
  const unrestricted: Schedule = { ...schedule, weekly: null, overrides: [] };
  return slotGrid(
    {
      ...policy,
      zone,
      schedules: [schedule, unrestricted],
      duration,
      step: 15,
    },
    now,
    range,
    busy,
    allHolds,
    (date) => {
      const day = date.toString();
      const charged = new Set(
        focusHolds
          .filter((h) => localDate(h.start, zone).toString() === day)
          .map((h) => h.booking),
      );
      return (
        (moving !== undefined && charged.has(moving)) ||
        charged.size < policy.dayCount
      );
    },
    excluded,
  );
}
