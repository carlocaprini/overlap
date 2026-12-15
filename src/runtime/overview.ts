import { localDate } from "../domain/config";
import { midnight } from "../domain/availability";
import type { Store } from "./db";

export interface AgendaItem {
  id: string;
  title: string;
  start: number;
  duration: number;
  state: string;
}

export function overviewAgenda(db: Store, now: number, zone: string) {
  const day = localDate(now, zone);
  const from = midnight(day, zone);
  const until = midnight(day.add({ days: 1 }), zone);
  const appointments = `SELECT id, json_extract(snapshot,'$.title') AS title, start, duration, state
    FROM bookings WHERE state IN ('confirmed','pending','needs_review')`;
  // The ledger caps elapsed duration at 60 minutes. Include carry-in meetings
  // without scanning historical records or counting an end exactly at midnight.
  const today = db.rows<AgendaItem>(
    appointments +
      " AND start>? AND start<? AND start+duration*60000>? ORDER BY start,id",
    from - 60 * 60000,
    until,
    from,
  );
  const next =
    db.one<AgendaItem>(
      appointments + " AND start>=? ORDER BY start,id LIMIT 1",
      until,
    ) ?? null;
  const review = db.one<{ count: number }>(
    "SELECT count(*) count FROM ops WHERE phase='review'",
  )!.count;
  const firstReview =
    db.one<{ booking: string }>(
      "SELECT booking FROM ops WHERE phase='review' ORDER BY due,id LIMIT 1",
    )?.booking ?? null;
  const missingMeet =
    db.one<{ id: string }>(
      `
    SELECT b.id FROM bookings b JOIN conference c ON c.booking=b.id
    WHERE b.state='confirmed' AND b.start>? AND b.start+b.duration*60000>?
      AND b.meet='' AND c.state='failed'
      AND NOT EXISTS (SELECT 1 FROM ops o WHERE o.booking=b.id AND o.phase NOT IN ('done','failed'))
    ORDER BY b.start,b.id LIMIT 1`,
      now - 60 * 60000,
      now,
    )?.id ?? null;
  return { asOf: now, until, today, next, review, firstReview, missingMeet };
}
