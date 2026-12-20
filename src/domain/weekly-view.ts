/** A visual part retains the address of the original, unmodified window. */
export type WeeklyPart = {
  day: number;
  start: number;
  end: number;
  sourceDay: number;
  sourceIndex: number;
};

export type WeeklyWindows = [number, number][][];

/** Split overnight windows for display, including the Sunday-to-Monday edge. */
export function weeklyParts(week: WeeklyWindows): WeeklyPart[] {
  const parts: WeeklyPart[] = [];
  week.forEach((windows, sourceDay) => {
    windows.forEach(([start, end], sourceIndex) => {
      const source = { sourceDay, sourceIndex };
      if (start < end) {
        parts.push({ ...source, day: sourceDay, start, end });
      } else {
        parts.push({ ...source, day: sourceDay, start, end: 1440 });
        parts.push({ ...source, day: (sourceDay + 1) % 7, start: 0, end });
      }
    });
  });
  return parts;
}

/** Partition a link part against the union of host parts, without changing either. */
export function partitionByHost(part: WeeklyPart, host: WeeklyPart[]) {
  const boundaries = new Set([part.start, part.end]);
  const relevant = host.filter(
    (h) => h.day === part.day && h.start < part.end && part.start < h.end,
  );
  for (const h of relevant) {
    boundaries.add(Math.max(part.start, h.start));
    boundaries.add(Math.min(part.end, h.end));
  }
  const points = [...boundaries].sort((a, b) => a - b);
  return points.slice(0, -1).map((start, index) => ({
    ...part,
    start,
    end: points[index + 1],
    withinHost: relevant.some(
      (h) => h.start <= start && h.end >= points[index + 1],
    ),
  }));
}
