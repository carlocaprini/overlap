import { strict as assert } from "node:assert";
import { test } from "node:test";
import { slots } from "../src/domain/availability";
import { defaultLink, emptyConfig } from "../src/domain/config";

test("homepage invitation examples match the scheduling engine", () => {
  const now = Date.parse("2027-02-01T08:00:00Z");
  const start = Date.parse("2027-02-02T10:00:00Z");
  const host = emptyConfig().host;
  host.paused = false;
  host.schedule.weekly = Array.from({ length: 7 }, () => [[600, 780]]);
  for (const [duration, step, after, count] of [
    [30, 30, 0, 5],
    [60, 15, 15, 8],
  ] as const) {
    const link = defaultLink();
    link.enabled = true;
    link.duration = duration;
    link.step = step;
    link.after = after;
    link.notice = 1440;
    const end = duration === 30 ? 750 : 780;
    link.schedule.weekly = [[], [[600, end]], [], [[600, end]], [], [], []];
    if (duration === 60) link.schedule.limits.dayCount = 3;
    const expected = [0, 2].flatMap((day) =>
      Array.from(
        { length: count },
        (_, i) => start + day * 86400000 + i * step * 60000,
      ),
    );
    assert.deepEqual(
      slots(
        host,
        link,
        "example",
        now,
        [now, Date.parse("2027-02-08T00:00:00Z")],
        [],
        [],
      ),
      expected,
    );
  }
});
