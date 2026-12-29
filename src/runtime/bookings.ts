import { captureConfirmation, wakeConfirmation } from "./confirmation-store";
import type { MeetingView } from "../domain/meeting";
import { guestDetails } from "../domain/guest";
import {
  type Locale,
  bookingPresentation,
  renderEventTitle,
  localDate,
  zone,
  locale,
} from "../domain/config";
import {
  slots,
  horizonEnd,
  envelope,
  MIN,
  type Hold,
  type Interval,
} from "../domain/availability";
import { z } from "zod";
import {
  RejectedWrite,
  ConditionalRejection,
  ProviderThrottle,
  type Provider,
  type EventIntent,
  type Guest,
  type Observation,
} from "../providers/calendar";
import {
  canonical,
  capability,
  capabilitySalt,
  check,
  digest,
} from "./security";
import type { Store } from "./db";
export const holdRangeQuery = "SELECT * FROM holds WHERE start BETWEEN ? AND ?";
const guestInput = guestDetails
  .extend({
    zone,
    locale,
  })
  .transform((guest) => {
    if (!guest.meetingUrl?.trim()) delete guest.meetingUrl;
    return guest;
  });
export const mutation = z.strictObject({
  kind: z.enum(["create", "move", "cancel", "repair"]),
  request: z.uuid(),
  link: z.uuid(),
  booking: z.uuid().optional(),
  start: z.number().int().nonnegative().optional(),
  revision: z.number().int().positive(),
  version: z.number().int().positive().optional(),
  guest: guestInput.optional(),
  confirmed: z.literal(true),
});
export type Mutation = z.infer<typeof mutation>;
export interface Booking extends Hold {
  id: string;
  state: string;
  version: number;
  destination: string;
  event: string;
  guest: string;
  snapshot: string;
  salt: string;
  manage: string;
  status: string;
  etag: string;
  meet: string;
  ended: number | null;
  stat_owner?: number;
}
// Meeting intent shares the private guest payload's retention and archive lifecycle.
function bookingDetails(b: Booking) {
  const { meeting, eventTitle, ...guest } = JSON.parse(b.guest) as Guest & {
    meeting?: MeetingView;
    eventTitle?: string;
  };
  return { guest, meeting, eventTitle };
}
export function bookingContact(b: Booking): {
  guest: Guest;
  meeting: MeetingView | undefined;
} {
  const { guest, meeting } = bookingDetails(b);
  if (!guest.email) return { guest, meeting: undefined };
  if (meeting?.method === "in_person")
    return {
      guest,
      meeting:
        b.state === "confirmed"
          ? {
              method: "in_person" as const,
              source: "host_default" as const,
              address: meeting.address,
              ...(meeting.venue ? { venue: meeting.venue } : {}),
              ...(meeting.instructions
                ? { instructions: meeting.instructions }
                : {}),
            }
          : undefined,
    };
  const url = b.state === "confirmed" ? meeting?.url || b.meet : undefined;
  return {
    guest,
    meeting: {
      method: meeting?.method ?? "google_meet",
      source: meeting?.source ?? "host_default",
      ...(url ? { url } : {}),
    } satisfies MeetingView,
  };
}
export interface Op {
  id: string;
  booking: string;
  kind: Mutation["kind"];
  actor: string;
  fingerprint: string;
  target: number;
  revision: number;
  phase: string;
  attempt: number;
  due: number;
  fence: number;
  dispatch_etag: string;
  delete_ack: number;
  stat_owner?: number;
  error: string;
}
const pendingConferences =
  "FROM conference JOIN bookings ON bookings.id=conference.booking WHERE conference.state='pending' AND bookings.state='confirmed'";
function retryDeadline(attempt: number, minimum = 0) {
  const backoff = Math.min(3600000, 15000 * 2 ** attempt);
  return (
    Math.max(minimum, Date.now() + backoff) +
    Math.floor(Math.random() * Math.min(30000, backoff / 4))
  );
}
export class Ledger {
  dueConferences(now: number) {
    return this.db.rows<{ booking: string }>(
      "SELECT booking " +
        pendingConferences +
        " AND due<=? ORDER BY due LIMIT 4",
      now,
    );
  }
  nextWork() {
    return this.db.one<{ due: number | null }>(
      "SELECT min(due) due FROM (SELECT due FROM ops WHERE phase IN ('prepared','intent') UNION ALL SELECT due " +
        pendingConferences +
        ")",
    )?.due;
  }
  cache = new Map<string, { expires: number; busy: Interval[] }>();
  loads = new Map<string, Promise<Interval[]>>();
  generation = 0;
  invalidate() {
    this.generation++;
    this.cache.clear();
  }
  sourceFailures = 0;
  private destinationFailures = new Map<string, number>();
  requiredSourceFailed(onlyDestination?: string) {
    if (onlyDestination) {
      this.destinationFailures.set(
        onlyDestination,
        (this.destinationFailures.get(onlyDestination) ?? 0) + 1,
      );
    } else {
      this.sourceFailures++;
      this.destinationFailures.clear();
      this.invalidate();
    }
  }
  private coverageVersion(destination: string) {
    return (
      this.sourceFailures +
      ":" +
      (this.destinationFailures.get(destination) ?? 0)
    );
  }
  preflights = new Set<string>();
  constructor(
    public db: Store,
    public key: string,
    public origin: string,
    public provider: (dest: string) => Promise<Provider>,
    public arm: (due: number) => Promise<void>,
  ) {}
  booking(id: string) {
    return this.db.one<Booking>("SELECT * FROM bookings WHERE id=?", id);
  }
  operation(id: string) {
    return this.db.one<Op>("SELECT * FROM ops WHERE id=?", id);
  }
  holds(from: number, to: number) {
    // Include the complete surrounding host weeks for capacity, plus both buffer margins.
    return this.db.rows<Hold>(
      holdRangeQuery,
      from - 9 * 86400000,
      to + 9 * 86400000,
    );
  }
  physicalHolds(from: number, to: number) {
    const guest = this.holds(from, to);
    const focus = this.db.rows<Hold>(
      "SELECT 'focus:'||block AS booking,'' AS link,start,duration,before,after FROM focus_holds WHERE start BETWEEN ? AND ?",
      from - 9 * 86400000,
      to + 9 * 86400000,
    );
    return { guest, all: [...guest, ...focus] };
  }
  async available(id: string, range: Interval, moving?: string) {
    this.db.writable();
    const { bookingRevision: revision, file } = this.db.config(),
      l = file.links.find((l) => l.id === id);
    check(l, "unavailable", 404);
    const b = moving ? this.booking(moving) : null;
    const link = b
      ? { ...l.config, duration: b.duration, before: b.before, after: b.after }
      : l.config;
    check(link.enabled && !file.host.paused, "paused", 409);
    const dest = b?.destination ?? file.host.calendars.destination;
    check(dest, "unavailable", 503);
    const window: Interval = [
      range[0] - link.before * MIN,
      range[1] + (link.duration + link.after) * MIN,
    ];
    const generation = this.generation;
    const coverage = this.coverageVersion(dest);
    const validCoverage = () =>
      this.generation === generation && this.coverageVersion(dest) === coverage;
    const key = [generation, coverage, revision, dest, ...window].join(":");
    const cached = this.cache.get(key);
    let busy: Interval[];
    if (cached && cached.expires > Date.now()) busy = cached.busy;
    else {
      let load = this.loads.get(key);
      if (!load) {
        check(this.loads.size < 4, "availability_busy", 429);
        load = this.provider(dest)
          .then((p) => p.busy(window))
          .then((result) => {
            check(validCoverage(), "stale_revision", 409);
            if (this.cache.size >= 16)
              this.cache.delete(this.cache.keys().next().value!);
            this.cache.set(key, { expires: Date.now() + 15000, busy: result });
            return result;
          })
          .finally(() => this.loads.delete(key));
        this.loads.set(key, load);
      }
      busy = await load;
    }
    check(
      validCoverage() && this.db.config().bookingRevision === revision,
      "stale_revision",
      409,
    );
    const now = Date.now(),
      holds = this.physicalHolds(...range);
    return {
      revision,
      until: horizonEnd(now, file.host.profile.zone, link.horizon),
      slots: slots(
        file.host,
        link,
        id,
        now,
        range,
        busy,
        holds.all,
        moving,
        undefined,
        holds.guest,
      ),
    };
  }
  async submit(
    input: Mutation,
    actor: string,
    statusHash: string,
    authorize: () => void,
    ownerVisit = actor === "owner",
  ) {
    this.db.writable();
    const m = mutation.parse(input);
    const fp = await digest(canonical(m)),
      id = m.booking ?? crypto.randomUUID(),
      salt = capabilitySalt(this.key);
    const manageHash =
      m.kind === "create"
        ? await digest(await capability(this.key, id, salt))
        : "";
    // Arm before committing a due operation. The alarm may fire harmlessly for a rejected request.
    await this.arm(Date.now() + 15000);
    const replay = this.db.tx(() => {
      authorize();
      const prev = this.operation(m.request);
      if (prev) {
        check(
          prev.actor === actor && prev.fingerprint === fp,
          "request_conflict",
          409,
        );
        return true;
      }
      check(
        !this.db.one(
          "SELECT 1 FROM requests WHERE id=? UNION ALL SELECT 1 FROM focus_ops WHERE id=? LIMIT 1",
          m.request,
          m.request,
        ),
        "request_conflict",
        409,
      );
      const { revision, bookingRevision, file } = this.db.config(),
        l = file.links.find((l) => l.id === m.link);
      check(l, "unavailable", 404);
      const old = m.kind === "create" ? undefined : this.booking(id);
      if (m.kind !== "create")
        check(
          old &&
            old.link === m.link &&
            old.state === "confirmed" &&
            old.version === m.version,
          "stale_booking",
          409,
        );
      check(
        !this.db.one(
          "SELECT 1 FROM ops WHERE booking=? AND phase NOT IN ('done','failed')",
          id,
        ),
        "operation_pending",
        409,
      );
      if (m.kind === "repair" && old)
        check(
          bookingContact(old).meeting?.method === "google_meet",
          "repair_not_applicable",
          409,
        );
      let target = old?.start ?? 0;
      const link = old
        ? {
            ...l.config,
            duration: old.duration,
            before: old.before,
            after: old.after,
          }
        : l.config;
      if (m.kind === "create" || m.kind === "move") {
        check(
          m.revision >= bookingRevision && m.revision <= revision,
          "stale_revision",
          409,
        );
        check(file.host.calendars.destination, "unavailable", 503);
        check(m.start && m.start % MIN === 0, "invalid_start");
        target = m.start;
        const holds = this.physicalHolds(target, target);
        check(
          slots(
            file.host,
            link,
            l.id,
            Date.now(),
            [target, target + 1],
            [],
            holds.all,
            old?.id,
            undefined,
            holds.guest,
          ).includes(target),
          "slot_changed",
          409,
        );
        this.db.run(
          "INSERT INTO holds VALUES(?,?,?,?,?,?)",
          id,
          l.id,
          target,
          link.duration,
          link.before,
          link.after,
        );
      }
      if (m.kind === "create") {
        check(
          !m.booking && m.guest && (link.note || !m.guest.note) && statusHash,
          "invalid_guest",
        );
        const { meetingUrl: override, ...guest } = m.guest;
        check(
          !override ||
            (link.meeting.method !== "in_person" &&
              link.meeting.allowGuestOverride),
          "override_not_allowed",
          403,
        );
        const url =
          override ??
          (link.meeting.method === "custom_url" ? link.meeting.url : undefined);
        const meeting: MeetingView | undefined =
          link.meeting.method === "in_person"
            ? { ...link.meeting, source: "host_default" }
            : url
              ? {
                  method: "custom_url",
                  source: override ? "guest_override" : "host_default",
                  url,
                }
              : undefined;
        this.db.rememberDestination(file.host.calendars.destination!);
        const titles = link.eventTitle;
        const template =
          titles?.[guest.locale] ||
          titles?.[guest.locale === "en" ? "it" : "en"];
        const eventTitle = template
          ? renderEventTitle(template, file.host.profile.name, guest.name)
          : undefined;
        this.db.run(
          "INSERT INTO bookings(id,link,version,state,start,duration,before,after,destination,event,guest,snapshot,salt,manage,status,etag,meet,ended,stat_owner) VALUES(?,?,1,'pending',?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)",
          id,
          l.id,
          target,
          link.duration,
          link.before,
          link.after,
          file.host.calendars.destination,
          id.replace(/-/g, ""),
          JSON.stringify({ ...guest, meeting, eventTitle }),
          JSON.stringify(
            bookingPresentation(link, file.host.profile.name, m.guest.locale),
          ),
          salt,
          manageHash,
          statusHash,
          "",
          "",
          Number(ownerVisit),
        );
        captureConfirmation(this.db, id, file.host, link, m.guest.locale);
      }
      this.db.run(
        "INSERT INTO ops(id,booking,kind,actor,fingerprint,target,revision,phase,attempt,due,stat_owner) VALUES(?,?,?,?,?,?,?,'prepared',0,?,?)",
        m.request,
        id,
        m.kind,
        actor,
        fp,
        target,
        bookingRevision,
        Date.now() + 15000,
        Number(ownerVisit),
      );
      this.db.audit(actor, m.kind, id, "prepared", m.request);
      return false;
    });
    if (!replay) {
      this.preflights.add(m.request);
      try {
        await this.execute(m.request, authorize);
      } finally {
        this.preflights.delete(m.request);
      }
    }
    const op = this.operation(m.request)!;
    return {
      id: op.booking,
      operation: op.id,
      phase: op.phase,
      ...(op.error ? { error: op.error } : {}),
    };
  }
  async intent(b: Booking, o: Op): Promise<EventIntent> {
    const { guest, meeting, eventTitle } = bookingDetails(b),
      snapshot: { title: string } = JSON.parse(b.snapshot);
    const token = await capability(this.key, b.id, b.salt);
    return {
      id: b.event,
      booking: b.id,
      op: o.id,
      destination: b.destination,
      start: o.target,
      duration: b.duration,
      guest,
      externalUrl: meeting?.url,
      physicalLocation:
        meeting?.method === "in_person"
          ? [meeting.venue, meeting.address].filter(Boolean).join("\n")
          : undefined,
      title: eventTitle ?? snapshot.title,
      description:
        (guest.locale === "it"
          ? "Gestisci la prenotazione"
          : "Manage your booking") +
        "\n" +
        this.origin +
        "/manage#" +
        token +
        (meeting?.method === "in_person" && meeting.instructions
          ? "\n\n" +
            (guest.locale === "it"
              ? "Indicazioni per l’arrivo"
              : "Arrival instructions") +
            "\n" +
            meeting.instructions
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")
              .replaceAll(">", "&gt;")
              .replaceAll('"', "&quot;")
              .replaceAll("'", "&#39;")
          : ""),
      etag: b.etag,
    };
  }
  verify(e: Observation | null, i: EventIntent, matchOperation = true) {
    return (
      e &&
      !e.cancelled &&
      e.id === i.id &&
      e.booking === i.booking &&
      (!matchOperation || e.op === i.op) &&
      e.start === i.start &&
      e.end === i.start + i.duration * MIN &&
      e.email.toLowerCase() === i.guest.email.toLowerCase() &&
      (!i.externalUrl ||
        (e.location === i.externalUrl && !e.nativeConference && !e.meet)) &&
      (!i.physicalLocation ||
        (e.location === i.physicalLocation &&
          e.description === i.description &&
          !e.nativeConference &&
          !e.meet)) &&
      e.etag
    );
  }
  failPrepared(o: Op, reason = "booking_unavailable") {
    if (o.kind === "create" || o.kind === "move")
      this.db.run(
        "DELETE FROM holds WHERE booking=? AND start=?",
        o.booking,
        o.target,
      );
    if (o.kind === "create")
      this.db.run(
        "DELETE FROM confirmation_jobs WHERE kind='confirmation' AND booking=? AND state='prepared'",
        o.booking,
      );
    if (o.kind === "create")
      this.db.run(
        "UPDATE bookings SET state='failed',ended=? WHERE id=?",
        Date.now(),
        o.booking,
      );
    wakeConfirmation(this.db, o.booking);
    this.db.run(
      "UPDATE ops SET phase='failed',error=? WHERE id=?",
      reason,
      o.id,
    );
    this.db.audit(o.actor, o.kind, o.booking, "failed", o.id, reason);
  }
  async execute(id: string, authorize?: () => void) {
    const o = this.operation(id);
    if (!o || ["done", "failed", "review"].includes(o.phase)) return;
    if (o.error === "provider_throttled" && o.due > Date.now()) return;
    const b = this.booking(o.booking)!;
    let acknowledgedDelete = Boolean(o.delete_ack),
      claim = o.fence;
    if (!authorize && o.phase === "prepared" && this.preflights.has(id)) {
      this.db.run(
        "UPDATE ops SET due=? WHERE id=? AND phase='prepared'",
        Date.now() + 15000,
        id,
      );
      return;
    }
    if (o.phase === "intent") {
      this.db.run("UPDATE ops SET fence=fence+1 WHERE id=?", id);
      claim++;
    }
    const sourceFailures = this.coverageVersion(b.destination);
    try {
      const i = await this.intent(b, o),
        p = await this.provider(b.destination);
      if (o.phase === "prepared") {
        if (!authorize) {
          this.db.tx(() => {
            if (this.operation(id)?.phase === "prepared") this.failPrepared(o);
          });
          return;
        }
        if (o.kind === "create" || o.kind === "move") {
          const range = envelope({ ...b, start: o.target }),
            busy = await p.busy(range);
          check(
            !busy.some(([a, e]) => a < range[1] && e > range[0]),
            "slot_changed",
            409,
          );
        }
        if (o.kind !== "create") {
          const existing = await p.observe(i);
          if (!this.verify(existing, { ...i, start: b.start }, false)) {
            this.db.tx(() => {
              if (this.operation(id)?.phase === "prepared") {
                this.db.run(
                  "UPDATE ops SET phase='review',error='prior_event_changed' WHERE id=?",
                  id,
                );
                this.db.run(
                  "UPDATE bookings SET state='needs_review' WHERE id=?",
                  b.id,
                );
                this.db.audit(
                  o.actor,
                  o.kind,
                  b.id,
                  "review",
                  o.id,
                  "prior_event_changed",
                );
              }
            });
            return;
          }
          // Preserve unrelated changes. Bind PATCH/DELETE to the verified read.
          i.etag = existing!.etag;
        }
        this.db.tx(() => {
          check(
            this.operation(id)?.phase === "prepared",
            "operation_pending",
            409,
          );
          authorize();
          if (o.kind === "create" || o.kind === "move") {
            check(
              this.coverageVersion(b.destination) === sourceFailures,
              "booking_unavailable",
              503,
            );
            const { file, bookingRevision } = this.db.config();
            const l = file.links.find((l) => l.id === b.link)!;
            check(
              bookingRevision === o.revision &&
                o.target >= Date.now() + l.config.notice * MIN,
              "stale_revision",
              409,
            );
          }
          this.db.run(
            "UPDATE ops SET phase='intent',dispatch_etag=?,fence=fence+1,due=? WHERE id=?",
            i.etag,
            Date.now() + 15000,
            id,
          );
          this.db.audit(o.actor, o.kind, b.id, "intent", id);
          claim++;
        });
        await p.write(o.kind, i);
        acknowledgedDelete = o.kind === "cancel";
        if (acknowledgedDelete)
          this.db.run("UPDATE ops SET delete_ack=1 WHERE id=?", id);
      }
      const observed = await p.observe(i);
      if (
        observed?.cancelled &&
        observed.id === b.event &&
        (o.kind !== "create" ||
          (observed.booking === b.id && observed.op === o.id))
      ) {
        this.db.tx(() => {
          const cur = this.operation(id);
          if (cur?.phase !== "intent" || cur.fence !== claim) return;
          this.closeCancelled(b, o.stat_owner);
          this.db.run(
            "UPDATE ops SET phase=?,error=? WHERE id=?",
            o.kind === "cancel" ? "done" : "failed",
            o.kind === "cancel" ? "" : "external_cancellation",
            id,
          );
          this.db.audit(o.actor, o.kind, b.id, "cancelled", id);
        });
        return;
      }
      if (o.kind === "cancel")
        check(
          (acknowledgedDelete && !observed) ||
            (observed?.id === b.event && observed.cancelled),
          "write_uncertain",
          503,
        );
      else check(this.verify(observed, i), "write_uncertain", 503);
      this.db.tx(() => {
        const current = this.operation(id);
        if (current?.phase !== "intent" || current.fence !== claim) return;
        if (o.kind === "cancel") {
          this.closeCancelled(b, o.stat_owner);
        } else {
          this.db.run(
            "DELETE FROM holds WHERE booking=? AND start<>?",
            b.id,
            o.target,
          );
          this.db.run(
            "UPDATE bookings SET state='confirmed',stat_confirmed=coalesce(stat_confirmed,?),start=?,etag=?,meet=?,version=version+1 WHERE id=?",
            o.kind === "create" && !b.stat_owner
              ? this.measurementDay(b.link)
              : null,
            o.target,
            observed!.etag,
            observed!.meet,
            b.id,
          );
        }
        if (o.kind === "create")
          this.db.run(
            "UPDATE confirmation_jobs SET state=CASE WHEN template='' THEN 'suppressed' ELSE 'queued' END,reason=CASE WHEN template='' THEN 'setup_required' ELSE '' END,due=?,revision=revision+1 WHERE kind='confirmation' AND booking=? AND state='prepared'",
            Date.now(),
            b.id,
          );
        if (o.kind !== "cancel") {
          const state =
            i.externalUrl || i.physicalLocation
              ? "not_applicable"
              : observed!.meet
                ? "ready"
                : (observed!.conference ?? "pending");
          this.db.run(
            "INSERT INTO conference VALUES(?,?,0,?) ON CONFLICT(booking) DO UPDATE SET state=excluded.state,attempt=0,due=excluded.due",
            b.id,
            state,
            Date.now() + 15000,
          );
        }
        this.invalidate();
        this.db.run("UPDATE ops SET phase='done',error='' WHERE id=?", id);
        wakeConfirmation(this.db, b.id);
        this.db.audit(o.actor, o.kind, b.id, "success", o.id);
      });
    } catch (error) {
      this.db.tx(() => {
        const cur = this.operation(id);
        if (
          error instanceof ConditionalRejection &&
          cur &&
          ["intent", "review"].includes(cur.phase)
        ) {
          this.db.run(
            "UPDATE ops SET phase='review',error='prior_event_changed',fence=fence+1 WHERE id=?",
            id,
          );
          this.db.run(
            "UPDATE bookings SET state='needs_review' WHERE id=?",
            b.id,
          );
          this.db.audit(
            o.actor,
            o.kind,
            b.id,
            "review",
            id,
            "prior_event_changed",
          );
          return;
        }
        if (
          error instanceof RejectedWrite &&
          cur &&
          ["intent", "review"].includes(cur.phase)
        ) {
          this.failPrepared(o);
          if (o.kind !== "create")
            this.db.run(
              "UPDATE bookings SET state='confirmed' WHERE id=? AND state='needs_review'",
              b.id,
            );
          this.invalidate();
          return;
        }
        if (cur?.fence !== claim) return;
        if (error instanceof Error && error.message === "slot_changed")
          this.invalidate();
        if (cur.phase === "prepared")
          return this.failPrepared(
            o,
            error instanceof Error &&
              ["slot_changed", "stale_revision"].includes(error.message)
              ? error.message
              : "booking_unavailable",
          );
        const diagnosis =
          error instanceof ProviderThrottle
            ? "provider_throttled"
            : "write_uncertain";
        if (
          cur?.phase === "intent" &&
          !this.db.one(
            "SELECT 1 FROM audit WHERE correlation=? AND outcome='pending' LIMIT 1",
            id,
          )
        )
          this.db.audit(o.actor, o.kind, b.id, "pending", id, diagnosis);
        if (cur.phase === "intent" && cur.attempt >= 7) {
          this.db.run(
            "UPDATE bookings SET state='needs_review' WHERE id=?",
            b.id,
          );
          this.db.audit(o.actor, o.kind, b.id, "review", o.id, diagnosis);
        }
        if (cur?.phase === "intent")
          this.db.run(
            "UPDATE ops SET attempt=attempt+1,due=?,phase=?,error=? WHERE id=?",
            retryDeadline(
              cur.attempt,
              error instanceof ProviderThrottle ? error.retryAt : 0,
            ),
            cur.attempt >= 7 ? "review" : "intent",
            diagnosis,
            id,
          );
      });
    }
  }
  private measurementDay(link: string) {
    const { file } = this.db.config();
    return file.links.some((l) => l.id === link && l.statistics !== false)
      ? localDate(Date.now(), file.host.profile.zone).toString()
      : null;
  }
  closeCancelled(b: Booking, ownerOperation = 0) {
    this.db.run(
      "UPDATE confirmation_jobs SET state='suppressed',reason='cancelled',revision=revision+1 WHERE kind='confirmation' AND booking=? AND state IN ('prepared','queued')",
      b.id,
    );
    this.db.run("DELETE FROM holds WHERE booking=?", b.id);
    const updated = this.db.one<{ version: number }>(
      "UPDATE bookings SET state='cancelled',stat_cancelled=CASE WHEN state='confirmed' OR EXISTS(SELECT 1 FROM ops WHERE booking=bookings.id AND kind='create' AND phase='done') THEN coalesce(stat_cancelled,?) ELSE stat_cancelled END,manage='',salt='',meet='',ended=?,version=version+1 WHERE id=? RETURNING version",
      b.stat_owner || ownerOperation ? null : this.measurementDay(b.link),
      Date.now(),
      b.id,
    );
    this.db.run("DELETE FROM conference WHERE booking=?", b.id);
    this.db.run(
      "UPDATE sessions SET expires=min(expires,?) WHERE kind='manage' AND subject=?",
      Date.now() + 3600000,
      b.id,
    );
    this.invalidate();
    return updated!.version;
  }
  async pollConference(id: string) {
    const b = this.booking(id),
      c = this.db.one<{ state: string; attempt: number }>(
        "SELECT state,attempt FROM conference WHERE booking=?",
        id,
      );
    if (!b || b.state !== "confirmed" || c?.state !== "pending") return;
    if (
      this.db.one(
        "SELECT 1 FROM ops WHERE booking=? AND phase NOT IN ('done','failed')",
        id,
      )
    ) {
      this.db.run(
        "UPDATE conference SET due=? WHERE booking=?",
        Date.now() + 60000,
        id,
      );
      return;
    }
    const op = this.db.one<Op>(
      "SELECT * FROM ops WHERE booking=? AND phase='done' ORDER BY rowid DESC LIMIT 1",
      id,
    )!;
    let observed: Observation | null = null;
    let drift = false;
    let retryAt = 0;
    try {
      const intent = await this.intent(b, { ...op, target: b.start }),
        provider = await this.provider(b.destination);
      const event = await provider.observe(intent);
      if (event?.id === b.event) {
        observed = event;
        drift = !event.cancelled && !this.verify(event, intent, false);
      }
    } catch (error) {
      if (error instanceof ProviderThrottle) retryAt = error.retryAt;
      /* Retry boundedly without changing the last verified appointment. */
    }
    this.db.tx(() => {
      if (
        !this.db.one(
          "SELECT 1 FROM conference WHERE booking=? AND state='pending' AND attempt=?",
          id,
          c.attempt,
        ) ||
        this.booking(id)?.version !== b.version ||
        this.operation(op.id)?.phase !== "done" ||
        this.db.one(
          "SELECT 1 FROM ops WHERE booking=? AND phase NOT IN ('done','failed')",
          id,
        )
      )
        return;
      if (observed?.cancelled) {
        const version = this.closeCancelled(b);
        this.db.audit(
          "system",
          "observe_cancellation",
          b.id,
          "success",
          String(version),
        );
        return;
      }
      if (drift) {
        // Keep the verified allocation and immutable create receipt. This review
        // is observation-only and never dispatches a provider mutation.
        const request = crypto.randomUUID();
        this.db.run(
          "INSERT INTO ops(id,booking,kind,actor,fingerprint,target,revision,phase,attempt,due,error) VALUES(?,?,'repair','system','conference_observation',?,?,'review',0,?,'prior_event_changed')",
          request,
          b.id,
          b.start,
          this.db.config().revision,
          Date.now(),
        );
        this.db.run(
          "UPDATE bookings SET state='needs_review',meet='',version=version+1 WHERE id=?",
          b.id,
        );
        this.db.audit(
          "system",
          "observe_event_change",
          b.id,
          "review",
          request,
        );
        this.invalidate();
        return;
      }
      const state = observed?.meet
        ? "ready"
        : observed?.conference === "failed" || c.attempt >= 6
          ? "failed"
          : "pending";
      this.db.run(
        "UPDATE conference SET state=?,attempt=attempt+1,due=? WHERE booking=?",
        state,
        retryDeadline(c.attempt + 1, retryAt),
        id,
      );
      if (observed)
        this.db.run(
          "UPDATE bookings SET meet=?,etag=? WHERE id=?",
          observed.meet,
          observed.etag,
          id,
        );
    });
  }
  async reconcile(id: string) {
    const op = this.operation(id);
    check(op, "unknown_operation", 404);
    if (op.phase === "done" || op.phase === "failed") return;
    if (op.due > Date.now() && op.error === "provider_throttled") return;
    await this.arm(Date.now() + 1000);
    if (op.error === "prior_event_changed" && op.phase === "review") {
      this.db.run("UPDATE ops SET fence=fence+1 WHERE id=?", id);
      const current = () => {
        const row = this.operation(id);
        return row?.phase === "review" && row.fence === op.fence + 1;
      };
      const b = this.booking(op.booking)!,
        intent = await this.intent(b, { ...op, target: b.start });
      const p = await this.provider(b.destination),
        event = await p.observe(intent);
      await this.arm(Date.now() + 1000);
      if (event?.cancelled && event.id === b.event) {
        this.db.tx(() => {
          if (!current()) return;
          this.closeCancelled(b, op.stat_owner);
          this.db.run(
            "UPDATE ops SET phase=?,error=? WHERE id=?",
            op.kind === "cancel" ? "done" : "failed",
            "external_cancellation",
            id,
          );
          this.db.audit("owner", "reconcile_cancelled", b.id, "success", id);
        });
        return;
      }
      check(this.verify(event, intent, false), "external_change", 409);
      this.db.tx(() => {
        if (!current()) return;
        this.failPrepared(
          op,
          op.fingerprint === "conference_observation"
            ? "verified_original"
            : "booking_unavailable",
        );
        this.db.run(
          "UPDATE bookings SET state='confirmed',version=version+1,etag=? WHERE id=?",
          event!.etag,
          b.id,
        );
      });
      return;
    }
    check(
      op.phase === "review" || op.phase === "intent",
      "operation_not_reconcilable",
      409,
    );
    this.db.run(
      "UPDATE ops SET phase='intent',attempt=0 WHERE id=? AND phase='review'",
      id,
    );
    await this.execute(id);
    const next = this.nextWork();
    if (next != null) await this.arm(Math.max(Date.now() + 1000, next));
  }
  async view(b: Booking, manage: boolean) {
    const op = this.db.one<Op>(
      "SELECT * FROM ops WHERE booking=? ORDER BY rowid DESC LIMIT 1",
      b.id,
    )!;
    const { guest, meeting } = bookingContact(b);
    return {
      id: b.id,
      link: b.link,
      state: b.state,
      version: b.version,
      start: b.start,
      duration: b.duration,
      zone: guest.zone,
      locale: guest.locale as Locale,
      presentation: JSON.parse(b.snapshot),
      meeting:
        meeting?.method === "in_person" && op.phase !== "done"
          ? undefined
          : meeting,
      exportAllowed: Boolean(
        guest.email &&
        (bookingDetails(b).meeting?.method !== "in_person" ||
          op.phase === "done"),
      ),
      meet: b.meet,
      conference:
        this.db.one<{ state: string }>(
          "SELECT state FROM conference WHERE booking=?",
          b.id,
        )?.state ?? "not_applicable",
      operation: {
        id: op.id,
        kind: op.kind,
        phase: op.phase,
        ...(op.phase === "failed" &&
        ["slot_changed", "stale_revision", "booking_unavailable"].includes(
          op.error,
        )
          ? { error: op.error }
          : {}),
      },
      ...(manage &&
      b.state === "confirmed" &&
      b.salt &&
      Date.now() < b.start + b.duration * MIN + 7 * 86400000
        ? { management: await capability(this.key, b.id, b.salt) }
        : {}),
    };
  }
  sweepRetention(now: number) {
    const day = 86400000;
    const cutoff = now - this.db.config().file.host.profile.retentionDays * day;
    const expired = this.db.rows<{ id: string }>(
      "SELECT id FROM bookings WHERE guest<>'{}' AND COALESCE(ended,start+duration*60000)<? AND state IN ('confirmed','cancelled','failed') AND id NOT IN(SELECT booking FROM ops WHERE phase NOT IN ('done','failed')) LIMIT 25",
      cutoff,
    );
    for (const b of expired) this.redact(b.id, "system");
    // Keep an exact replay for the lifetime of its originating session. After
    // redaction a spent request UUID still prevents reuse without retaining a
    // digest that links guests or permits matching their submitted details.
    const spent = this.db.rows<{ id: string }>(
      `SELECT o.id FROM ops o JOIN bookings b ON b.id=o.booking
      WHERE b.guest='{}' AND b.state IN ('confirmed','cancelled','failed') AND o.phase IN ('done','failed')
      AND o.fingerprint<>'' AND (o.kind='create' OR o.actor='guest:'||b.id)
      AND NOT EXISTS(SELECT 1 FROM ops active WHERE active.booking=b.id AND active.phase NOT IN ('done','failed'))
      AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.kind='draft' AND s.hash=o.actor AND min(s.expires,s.idle)>?)
      AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.kind='manage' AND s.subject=b.id AND min(s.expires,s.idle)>?)
      LIMIT 25`,
      now,
      now,
    );
    for (const op of spent)
      this.db.run(
        "UPDATE ops SET actor='guest',fingerprint='' WHERE id=?",
        op.id,
      );
    return now + (expired.length === 25 || spent.length === 25 ? 60000 : day);
  }
  redact(id: string, actor: string) {
    this.db.tx(() => {
      const b = this.booking(id);
      check(
        b &&
          (b.state === "cancelled" ||
            b.state === "failed" ||
            b.start + b.duration * MIN < Date.now()) &&
          !this.db.one(
            "SELECT 1 FROM ops WHERE booking=? AND phase NOT IN ('done','failed')",
            id,
          ),
        "active_booking",
        409,
      );
      if (
        b.guest === "{}" &&
        !b.manage &&
        !b.status &&
        !b.salt &&
        !b.meet &&
        !this.db.one(
          "SELECT 1 FROM conference WHERE booking=? UNION ALL SELECT 1 FROM sessions WHERE subject=? LIMIT 1",
          id,
          id,
        )
      )
        return;
      this.db.run("DELETE FROM confirmation_jobs WHERE booking=?", id);
      const updated = this.db.one<{ version: number }>(
        "UPDATE bookings SET guest='{}',manage='',salt='',status='',meet='',version=version+1 WHERE id=? RETURNING version",
        id,
      );
      this.db.run("DELETE FROM conference WHERE booking=?", id);
      this.db.run("DELETE FROM sessions WHERE subject=?", id);
      this.db.audit(actor, "redact", id, "success", String(updated!.version));
    });
  }
}
