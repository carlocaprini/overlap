import { z } from "zod";
import { localDate, translate } from "../domain/config";
import type { Store } from "./db";
import { check } from "./security";

export const period = z.enum(["7", "30", "all"]);
export type Period = z.infer<typeof period>;
const visitLifetime = 24 * 60 * 60 * 1000;

export function recordVisit(
  db: Store,
  link: string,
  token: string,
  details: boolean,
  zone: string,
  now: number,
) {
  return db.tx(() => {
    db.run("DELETE FROM stat_visits WHERE expires<=?", now);
    const bit = details ? 2 : 1;
    const old = db.one<{ steps: number }>(
      "SELECT steps FROM stat_visits WHERE link=? AND token=?",
      link,
      token,
    );
    if (old && (old.steps & bit) !== 0) return;
    const expires = Math.floor(now / 3600000) * 3600000 + visitLifetime;
    if (!old) {
      if (db.one("SELECT 1 FROM stat_capacity WHERE id=1 AND live>=4096"))
        return;
      // Coarse expiry avoids retaining precise visit times.
      db.run(
        "INSERT INTO stat_visits VALUES(?,?,?,?)",
        link,
        token,
        bit,
        expires,
      );
    } else
      db.run(
        "UPDATE stat_visits SET steps=steps|? WHERE link=? AND token=?",
        bit,
        link,
        token,
      );
    db.run(
      `INSERT INTO stat_days VALUES(?,?,?,?) ON CONFLICT(link,day) DO UPDATE SET visits=visits+excluded.visits,details=details+excluded.details`,
      link,
      localDate(now, zone).toString(),
      Number(!details),
      Number(details),
    );
    return old ? undefined : expires;
  });
}

// Dates committed with the verified ledger transitions survive retries, redaction and moves.
// A reporting read never participates in the calendar write path.
const daily = (
  linkFilter: string,
) => `WITH events(link,day,visits,details,confirmations,cancellations) AS (
  SELECT link,day,visits,details,0,0 FROM stat_days WHERE day BETWEEN ?1 AND ?2${linkFilter}
  UNION ALL SELECT link,stat_confirmed,0,0,count(*),0 FROM bookings WHERE stat_confirmed BETWEEN ?1 AND ?2${linkFilter} GROUP BY link,stat_confirmed
  UNION ALL SELECT link,stat_cancelled,0,0,0,count(*) FROM bookings WHERE stat_cancelled BETWEEN ?1 AND ?2${linkFilter} GROUP BY link,stat_cancelled)`;
const sums =
  "sum(visits) visits,sum(details) details,sum(confirmations) confirmations,sum(cancellations) cancellations";
type Counts = {
  visits: number;
  details: number;
  confirmations: number;
  cancellations: number;
};
function ratios(counts: Counts) {
  return {
    ...counts,
    visitToDetails: counts.visits ? counts.details / counts.visits : null,
    visitToConfirmation: counts.visits
      ? counts.confirmations / counts.visits
      : null,
  };
}
export function statistics(
  db: Store,
  range: Period,
  id?: string,
  before?: string,
  now = Date.now(),
) {
  const { file } = db.config();
  if (id)
    check(
      file.links.some((l) => l.id === id),
      "unknown_link",
      404,
    );
  const linkArg = id ? [id] : [];
  const scopedEvents = daily(id ? " AND link=?3" : "");
  const zone = file.host.profile.zone;
  const today = localDate(now, zone);
  const from =
    range === "all"
      ? "0000-01-01"
      : today.subtract({ days: Number(range) - 1 }).toString();
  const until = range === "all" ? null : today.toString();
  const endDay = until ?? "9999-12-31";
  const collecting = new Set(
    db
      .rows<{ link: string }>(
        "SELECT link FROM stat_windows WHERE end IS NULL" +
          (id ? " AND link=?" : ""),
        ...linkArg,
      )
      .map((r) => r.link),
  );
  const measuredIds = new Set(
    db
      .rows<{ link: string }>(
        "SELECT DISTINCT link FROM stat_windows WHERE first_day<=? AND (last_day IS NULL OR last_day>=?)" +
          (id ? " AND link=?" : ""),
        endDay,
        from,
        ...linkArg,
      )
      .map((r) => r.link),
  );
  const windows = id
    ? db.rows<{
        segment: number;
        start: number;
        end: number | null;
        zone: string;
      }>(
        "SELECT segment,start,end,zone FROM stat_windows WHERE link=? AND first_day<=? AND (last_day IS NULL OR last_day>=?) ORDER BY start DESC,segment DESC LIMIT 33",
        id,
        endDay,
        from,
      )
    : [];
  const firstMeasuredAt = id
    ? db.one<{ start: number | null }>(
        "SELECT min(start) start FROM stat_windows WHERE link=?",
        id,
      )!.start
    : null;
  const totals = new Map(
    db
      .rows<Counts & { link: string }>(
        scopedEvents + " SELECT link," + sums + " FROM events GROUP BY link",
        from,
        endDay,
        ...linkArg,
      )
      .map(({ link, ...counts }) => [link, counts]),
  );
  const active = new Map(
    db
      .rows<{ link: string; n: number }>(
        `SELECT link,count(*) n FROM bookings b WHERE stat_owner=0 AND state IN ('confirmed','needs_review') AND
    (state='confirmed' OR (state='needs_review' AND EXISTS(SELECT 1 FROM ops o WHERE o.booking=b.id AND o.kind='create' AND o.phase='done'))) ${id ? "AND b.link=?" : ""} GROUP BY link`,
        ...linkArg,
      )
      .map((r) => [r.link, r.n]),
  );
  const measured = id ? measuredIds.has(id) : measuredIds.size > 0;
  const links = file.links
    .filter((l) => !id || id === l.id)
    .map((l) => ({
      id: l.id,
      title: translate(l.config, "en").title || l.config.slug,
      active: active.get(l.id) ?? 0,
      enabled: collecting.has(l.id),
      ...(measuredIds.has(l.id)
        ? ratios(
            totals.get(l.id) ?? {
              visits: 0,
              details: 0,
              confirmations: 0,
              cancellations: 0,
            },
          )
        : {
            visits: null,
            details: null,
            confirmations: null,
            cancellations: null,
            visitToDetails: null,
            visitToConfirmation: null,
          }),
    }));
  const days =
    id && measured
      ? db.rows<Counts & { day: string }>(
          scopedEvents +
            " SELECT day," +
            sums +
            " FROM events WHERE link=?3 AND day<?4 GROUP BY day ORDER BY day DESC LIMIT 32",
          from,
          endDay,
          id,
          before ?? "9999-12-31",
        )
      : [];
  const next = days.length > 31 ? days[30].day : null;
  return {
    measured,
    zone,
    from: range === "all" ? null : from,
    until,
    firstMeasuredAt,
    windows: windows.slice(0, 32),
    moreWindows: windows.length > 32,
    links,
    days: days.slice(0, 31).map((r) => ({ ...r, ...ratios(r) })),
    next,
  };
}
