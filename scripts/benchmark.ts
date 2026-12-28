import { performance } from "node:perf_hooks";
import { scryptSync } from "node:crypto";
import { defaultLink, emptyConfig } from "../src/domain/config";
import { focusSlots, slots } from "../src/domain/availability";
import { card } from "../src/brand/card";
import { expandedBusy } from "../src/providers/calendar";
const host = emptyConfig().host,
  l = defaultLink();
host.paused = false;
host.profile.zone = "Europe/Rome";
host.schedule.weekly = Array.from({ length: 7 }, () => [[540, 1020]]);
l.enabled = true;
const from = Date.parse("2027-03-26T00:00Z");
function measure(name: string, fn: () => number, n = 10) {
  const values: number[] = [];
  let size = 0;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    size = fn();
    values.push(performance.now() - t);
  }
  values.sort((a, b) => a - b);
  console.log(
    name,
    JSON.stringify({
      samples: n,
      medianMs: Number(values[Math.floor(n / 2)].toFixed(2)),
      maximumMs: Number(values.at(-1)!.toFixed(2)),
      result: size,
    }),
  );
}
measure(
  "seven-day page (slots)",
  () =>
    slots(host, l, "sample", from, [from, from + 7 * 86400000], [], []).length,
);
host.focus.enabled = true;
host.focus.weekly = Array.from({ length: 7 }, () =>
  Array.from(
    { length: 8 },
    (_, i) => [i * 180, i * 180 + 165] as [number, number],
  ),
);
measure(
  "eight-day focus page, eight daily windows (slots)",
  () =>
    focusSlots(
      host.profile.zone,
      host.focus,
      30,
      from,
      [from, from + 8 * 86400000],
      [],
      [],
      [],
    ).length,
);
measure(
  "600x315 card (PNG bytes)",
  () => card("Design consultation", "Studio Loop", 30, "indigo", false).length,
);
measure(
  "CalDAV recurrence (intervals)",
  () =>
    expandedBusy(
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:fixture\r\nDTSTART:20270320T080000Z\r\nDTEND:20270320T090000Z\r\nRRULE:FREQ=DAILY;COUNT=16\r\nEND:VEVENT\r\nEND:VCALENDAR",
      "UTC",
      [from, from + 7 * 86400000],
    ).length,
);
measure(
  "owner verifier (derived bytes)",
  () =>
    scryptSync("synthetic-input", "benchmark-salt", 32, {
      N: 32768,
      r: 8,
      p: 3,
      maxmem: 64 * 1024 * 1024,
    }).length,
  3,
);
