import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  partitionByHost,
  weeklyParts,
  type WeeklyWindows,
} from "../src/domain/weekly-view";

const emptyWeek = (): WeeklyWindows => Array.from({ length: 7 }, () => []);

test("overnight display parts retain the original Sunday interval", () => {
  const week = emptyWeek();
  week[6].push([1390, 70]);
  const before = structuredClone(week);
  assert.deepEqual(weeklyParts(week), [
    { day: 6, start: 1390, end: 1440, sourceDay: 6, sourceIndex: 0 },
    { day: 0, start: 0, end: 70, sourceDay: 6, sourceIndex: 0 },
  ]);
  assert.deepEqual(week, before);
});

test("end-of-day and adjacent windows retain their original identities", () => {
  const week = emptyWeek();
  week[0].push([550, 610], [610, 1440]);
  assert.deepEqual(weeklyParts(week), [
    { day: 0, start: 550, end: 610, sourceDay: 0, sourceIndex: 0 },
    { day: 0, start: 610, end: 1440, sourceDay: 0, sourceIndex: 1 },
  ]);
});

test("host union partitions link hours without dropping off-grid minutes", () => {
  const host = emptyWeek();
  host[0].push([540, 720], [660, 1020]);
  const link = emptyWeek();
  link[0].push([910, 1150]);
  const original = weeklyParts(link)[0];
  const result = partitionByHost(original, weeklyParts(host));
  assert.deepEqual(
    result.map(({ start, end, withinHost }) => [start, end, withinHost]),
    [
      [910, 1020, true],
      [1020, 1150, false],
    ],
  );
  assert.deepEqual(link[0], [[910, 1150]]);
});

test("overlapping and adjacent host windows are treated as coverage", () => {
  const host = emptyWeek();
  host[0].push([540, 720], [660, 780], [780, 840]);
  const link = emptyWeek();
  link[0].push([530, 850]);
  const parts = partitionByHost(weeklyParts(link)[0], weeklyParts(host));
  assert.deepEqual(
    parts.map(({ start, end, withinHost }) => [start, end, withinHost]),
    [
      [530, 540, false],
      [540, 660, true],
      [660, 720, true],
      [720, 780, true],
      [780, 840, true],
      [840, 850, false],
    ],
  );
});
