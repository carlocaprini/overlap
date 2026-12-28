import { z } from "zod";
import {
  envelope,
  focusSlots,
  horizonEnd,
  overlaps,
} from "../domain/availability";
import {
  ConditionalRejection,
  ProviderThrottle,
  RejectedWrite,
} from "../providers/calendar";
import { canonical, check, digest } from "./security";
import type { Store } from "./db";
import type { Ledger } from "./bookings";
import type { Connections } from "./connections";

export const focusCreate = z.strictObject({
  start: z.number().int().nonnegative(),
  duration: z.union([z.literal(30), z.literal(45), z.literal(60)]),
  title: z.string().trim().min(1).max(200).default("Focus time"),
  objective: z.string().max(1000).default(""),
  intentKey: z
    .string()
    .regex(/^[\x20-\x7e]{1,128}$/)
    .optional(),
  revision: z.number().int().positive(),
  request: z.uuid(),
});
export type FocusCreate = z.input<typeof focusCreate>;
export const focusMove = z.strictObject({
  id: z.uuid(),
  start: z.number().int().nonnegative(),
  version: z.number().int().positive(),
  revision: z.number().int().positive(),
  request: z.uuid(),
});
export const focusCancel = z.strictObject({
  id: z.uuid(),
  version: z.number().int().positive(),
  revision: z.number().int().positive(),
  request: z.uuid(),
  confirmed: z.literal(true),
});
export interface FocusIntent {
  block: string;
  operation: string;
  event: string;
  provider: "google" | "icloud";
  account: string;
  calendar: string;
  source: string;
  start: number;
  duration: number;
  title: string;
  objective: string;
  created: number;
  etag: string;
}
export interface FocusObservation {
  matches: boolean;
  cancelled: boolean;
  tombstone?: boolean;
  movedStart?: number;
  etag: string;
  raw: unknown;
}
export interface FocusDriver {
  observe(intent: FocusIntent): Promise<FocusObservation | null>;
  write(
    kind: "create" | "move" | "cancel",
    intent: FocusIntent,
    previous?: { intent: FocusIntent; observation: FocusObservation },
  ): Promise<void>;
}
interface FocusBlockRow {
  id: string;
  version: number;
  state: string;
  start: number;
  duration: number;
  before: number;
  after: number;
  provider: "google" | "icloud";
  account: string;
  calendar: string;
  source: string;
  event: string;
  title: string | null;
  objective: string | null;
  created: number;
  etag: string;
}
interface FocusOperationRow {
  id: string;
  block: string;
  kind: "create" | "move" | "cancel";
  actor: string;
  target: number;
  revision: number;
  phase: string;
  attempt: number;
  due: number;
  fence: number;
  delete_ack: number;
  error: string;
}

// Admission is intentionally separate from dispatch: a durable operation and
// its protected allocation are committed before any calendar network write.
export class FocusLedger {
  private preflights = new Map<string, number>();
  private enter(id: string) {
    this.preflights.set(id, (this.preflights.get(id) ?? 0) + 1);
  }
  private leave(id: string) {
    const count = this.preflights.get(id) ?? 0;
    if (count <= 1) this.preflights.delete(id);
    else this.preflights.set(id, count - 1);
  }
  constructor(
    private db: Store,
    private guest: Ledger,
    private arm: (when: number) => Promise<void>,
    private connections?: Connections,
  ) {}
  block(id: string) {
    return this.db.one<FocusBlockRow>(
      "SELECT * FROM focus_blocks WHERE id=?",
      id,
    );
  }
  operation(id: string) {
    return this.db.one<FocusOperationRow>(
      "SELECT * FROM focus_ops WHERE id=?",
      id,
    );
  }
  nextWork() {
    return (
      this.db.one<{ due: number | null }>(
        "SELECT min(due) AS due FROM focus_ops WHERE phase IN ('prepared','intent')",
      )?.due ?? null
    );
  }
  sweepRetention(now: number) {
    const cutoff =
      now - this.db.config().file.host.profile.retentionDays * 86400000;
    const expired = this.db.rows<{ id: string }>(
      "SELECT id FROM focus_blocks WHERE state IN ('confirmed','cancelled','failed') AND coalesce(ended,start+duration*60000)<? AND start+duration*60000<? AND id NOT IN (SELECT block FROM focus_ops WHERE phase NOT IN ('done','failed')) AND (title IS NOT NULL OR objective IS NOT NULL OR EXISTS (SELECT 1 FROM focus_ops WHERE block=focus_blocks.id)) LIMIT 25",
      cutoff,
      now,
    );
    for (const row of expired)
      this.db.tx(() => {
        this.db.run(
          "DELETE FROM requests WHERE json_valid(result) AND json_extract(result,'$.id')=? AND json_extract(result,'$.kind') IN ('focus_create','focus_move','focus_cancel','focus_reconcile_deleted','focus_reconcile_moved')",
          row.id,
        );
        this.db.run("DELETE FROM focus_intents WHERE block=?", row.id);
        this.db.run(
          "DELETE FROM focus_ops WHERE block=? AND phase IN ('done','failed')",
          row.id,
        );
        this.db.run(
          "UPDATE focus_blocks SET title=NULL,objective=NULL WHERE id=?",
          row.id,
        );
      });
    this.db.run(
      "DELETE FROM focus_holds WHERE start<? AND block NOT IN (SELECT block FROM focus_ops WHERE phase NOT IN ('done','failed'))",
      now - 9 * 86400000,
    );
    return expired.length === 25 ? now + 1000 : now + 6 * 3600000;
  }
  private intent(
    block: FocusBlockRow,
    operation: string,
    start: number,
  ): FocusIntent {
    check(
      block.title !== null && block.objective !== null,
      "focus_redacted",
      409,
    );
    return {
      block: block.id,
      operation,
      event: block.event,
      provider: block.provider,
      account: block.account,
      calendar: block.calendar,
      source: block.source,
      start,
      duration: block.duration,
      title: block.title,
      objective: block.objective,
      created: block.created,
      etag: block.etag,
    };
  }
  async available(from: number, to: number, duration: 30 | 45 | 60) {
    this.db.writable();
    check(
      Number.isSafeInteger(from) &&
        Number.isSafeInteger(to) &&
        from >= 0 &&
        to > from &&
        to - from <= 8 * 86400000,
      "invalid_range",
    );
    check([30, 45, 60].includes(duration), "invalid_duration");
    const revision = this.db.focusRevision(),
      { file } = this.db.config(),
      policy = file.host.focus;
    const until = horizonEnd(
      Date.now(),
      file.host.profile.zone,
      policy.horizon,
    );
    if (!policy.enabled)
      return {
        revision,
        zone: file.host.profile.zone,
        until,
        slots: [],
        coverage: "complete" as const,
        reason: "disabled" as const,
      };
    check(
      policy.destination && this.connections,
      "focus_destination_unavailable",
      503,
    );
    this.db.focusDestination(file, policy.destination);
    const busy = await this.connections.focusBusy([
      from - policy.before * 60000,
      to + (duration + policy.after) * 60000,
    ]);
    check(this.db.focusRevision() === revision, "stale_revision", 409);
    const holds = this.guest.physicalHolds(from, to),
      focus = holds.all.filter((h) => h.booking.startsWith("focus:"));
    const starts = focusSlots(
      file.host.profile.zone,
      policy,
      duration,
      Date.now(),
      [from, to],
      busy,
      holds.all,
      focus,
    );
    check(starts.length <= 1024, "availability_limit", 422);
    return {
      revision,
      zone: file.host.profile.zone,
      until,
      slots: starts.map((start) => ({ start, end: start + duration * 60000 })),
      coverage: "complete" as const,
      reason: starts.length ? null : ("no_slots" as const),
    };
  }
  async prepareCreate(
    input: FocusCreate,
    actor: string,
    authorize: () => void,
  ) {
    this.db.writable();
    const request = focusCreate.parse(input);
    const fingerprint = await digest(canonical(request));
    const semantic = await digest(
      canonical({
        start: request.start,
        duration: request.duration,
        title: request.title,
        objective: request.objective,
      }),
    );
    const key = request.intentKey ? await digest(request.intentKey) : null;
    await this.arm(Date.now() + 15000);
    const result = this.db.tx(() => {
      authorize();
      const existing = this.db.one<{
        actor: string;
        fingerprint: string;
        block: string;
      }>(
        "SELECT actor,fingerprint,block FROM focus_ops WHERE id=?",
        request.request,
      );
      if (existing) {
        check(
          existing.actor === actor && existing.fingerprint === fingerprint,
          "request_conflict",
          409,
        );
        return { id: existing.block, operation: request.request, replay: true };
      }
      const alias = this.db.one<{
        actor: string;
        fingerprint: string;
        result: string;
      }>(
        "SELECT actor,fingerprint,result FROM requests WHERE id=?",
        request.request,
      );
      if (alias) {
        check(
          alias.actor === actor && alias.fingerprint === fingerprint,
          "request_conflict",
          409,
        );
        const replay = JSON.parse(alias.result) as {
          kind?: string;
          id?: string;
          operation?: string;
        };
        check(
          replay.kind === "focus_create" && replay.id && replay.operation,
          "request_conflict",
          409,
        );
        return { id: replay.id, operation: replay.operation, replay: true };
      }
      check(
        !this.db.one("SELECT 1 FROM ops WHERE id=? LIMIT 1", request.request),
        "request_conflict",
        409,
      );
      if (key) {
        const prior = this.db.one<{
          fingerprint: string;
          block: string;
          operation: string;
        }>(
          "SELECT fingerprint,block,operation FROM focus_intents WHERE digest=?",
          key,
        );
        if (prior) {
          check(prior.fingerprint === semantic, "intent_conflict", 409);
          this.db.run(
            "INSERT INTO requests VALUES(?,?,?,?)",
            request.request,
            actor,
            fingerprint,
            JSON.stringify({
              kind: "focus_create",
              id: prior.block,
              operation: prior.operation,
            }),
          );
          return { id: prior.block, operation: prior.operation, replay: true };
        }
      }
      const { file } = this.db.config();
      check(
        request.revision === this.db.focusRevision(),
        "stale_revision",
        409,
      );
      const focus = file.host.focus;
      check(focus.enabled && focus.destination, "focus_disabled", 409);
      check(request.start % 60000 === 0, "invalid_start");
      const target = this.db.focusDestination(file, focus.destination);
      const holds = this.guest.physicalHolds(request.start, request.start);
      const focusHolds = holds.all.filter((h) =>
        h.booking.startsWith("focus:"),
      );
      check(
        focusSlots(
          file.host.profile.zone,
          focus,
          request.duration,
          Date.now(),
          [request.start, request.start + 1],
          [],
          holds.all,
          focusHolds,
        ).includes(request.start),
        "slot_changed",
        409,
      );
      const id = crypto.randomUUID(),
        event = id.replaceAll("-", ""),
        now = Date.now();
      this.db.run(
        "INSERT INTO focus_blocks(id,version,state,start,duration,before,after,provider,account,calendar,source,event,title,objective,created) VALUES(?,1,'pending',?,?,?,?,?,?,?,?,?,?,?,?)",
        id,
        request.start,
        request.duration,
        focus.before,
        focus.after,
        target.provider,
        target.account,
        target.calendar,
        target.source,
        event,
        request.title,
        request.objective,
        now,
      );
      this.db.run(
        "INSERT INTO focus_holds VALUES(?,?,?,?,?)",
        id,
        request.start,
        request.duration,
        focus.before,
        focus.after,
      );
      this.db.run(
        "INSERT INTO focus_ops(id,block,kind,actor,fingerprint,target,revision,phase,due) VALUES(?,?,'create',?,?,?,?,'prepared',?)",
        request.request,
        id,
        actor,
        fingerprint,
        request.start,
        this.db.focusRevision(),
        now + 15000,
      );
      if (key)
        this.db.run(
          "INSERT INTO focus_intents VALUES(?,?,?,?,NULL)",
          key,
          semantic,
          id,
          request.request,
        );
      this.db.run(
        "INSERT INTO requests VALUES(?,?,?,?)",
        request.request,
        actor,
        fingerprint,
        JSON.stringify({
          kind: "focus_create",
          id,
          operation: request.request,
        }),
      );
      this.db.audit(actor, "focus_create", id, "prepared", request.request);
      return { id, operation: request.request, replay: false };
    });
    if (!result.replay) this.guest.invalidate();
    return result;
  }
  async create(input: FocusCreate, actor: string, authorize: () => void) {
    const request = focusCreate.parse(input);
    this.enter(request.request);
    try {
      const prepared = await this.prepareCreate(request, actor, authorize);
      if (!prepared.replay) await this.execute(prepared.operation, authorize);
      return this.viewOperation(prepared.operation);
    } finally {
      this.leave(request.request);
    }
  }
  async change(
    kind: "move" | "cancel",
    input: unknown,
    actor: string,
    authorize: () => void,
  ) {
    this.db.writable();
    const request =
      kind === "move" ? focusMove.parse(input) : focusCancel.parse(input);
    const fingerprint = await digest(canonical({ kind, ...request }));
    this.enter(request.request);
    try {
      await this.arm(Date.now() + 15000);
      const replay = this.db.tx(() => {
        authorize();
        const existing = this.operation(request.request);
        if (existing) {
          const previous = this.db.one<{ actor: string; fingerprint: string }>(
            "SELECT actor,fingerprint FROM focus_ops WHERE id=?",
            request.request,
          )!;
          check(
            previous.actor === actor && previous.fingerprint === fingerprint,
            "request_conflict",
            409,
          );
          return true;
        }
        check(
          !this.db.one(
            "SELECT 1 FROM ops WHERE id=? UNION ALL SELECT 1 FROM requests WHERE id=? LIMIT 1",
            request.request,
            request.request,
          ),
          "request_conflict",
          409,
        );
        const block = this.block(request.id);
        check(
          block &&
            block.state === "confirmed" &&
            block.version === request.version,
          "stale_block",
          409,
        );
        check(
          !this.db.one(
            "SELECT 1 FROM focus_ops WHERE block=? AND phase NOT IN ('done','failed')",
            block.id,
          ),
          "operation_pending",
          409,
        );
        check(
          request.revision === this.db.focusRevision(),
          "stale_revision",
          409,
        );
        const { file } = this.db.config();
        let target = block.start;
        if (kind === "move") {
          const move = focusMove.parse(request);
          target = move.start;
          check(target % 60000 === 0, "invalid_start");
          check(file.host.focus.enabled, "focus_disabled", 409);
          check(
            !overlaps(envelope(block), envelope({ ...block, start: target })),
            "overlapping_move_unverifiable",
            409,
          );
          const destination = this.db.focusDestination(file, {
            provider: block.provider,
            id: block.source,
          });
          check(
            destination.account === block.account &&
              destination.calendar === block.calendar,
            "focus_destination_unavailable",
            409,
          );
          const holds = this.guest.physicalHolds(target, target),
            focusHolds = holds.all.filter((h) =>
              h.booking.startsWith("focus:"),
            );
          const policy = {
            ...file.host.focus,
            before: block.before,
            after: block.after,
          };
          check(
            focusSlots(
              file.host.profile.zone,
              policy,
              block.duration as 30 | 45 | 60,
              Date.now(),
              [target, target + 1],
              [],
              holds.all,
              focusHolds,
              "focus:" + block.id,
            ).includes(target),
            "slot_changed",
            409,
          );
          this.db.run(
            "INSERT INTO focus_holds VALUES(?,?,?,?,?)",
            block.id,
            target,
            block.duration,
            block.before,
            block.after,
          );
        }
        this.db.run(
          "UPDATE focus_blocks SET state='pending' WHERE id=?",
          block.id,
        );
        this.db.run(
          "INSERT INTO focus_ops(id,block,kind,actor,fingerprint,target,revision,phase,due) VALUES(?,?,?,?,?,?,?,'prepared',?)",
          request.request,
          block.id,
          kind,
          actor,
          fingerprint,
          target,
          this.db.focusRevision(),
          Date.now() + 15000,
        );
        this.db.run(
          "INSERT INTO requests VALUES(?,?,?,?)",
          request.request,
          actor,
          fingerprint,
          JSON.stringify({
            kind: "focus_" + kind,
            id: block.id,
            operation: request.request,
          }),
        );
        this.db.audit(
          actor,
          "focus_" + kind,
          block.id,
          "prepared",
          request.request,
        );
        return false;
      });
      if (!replay) {
        this.guest.invalidate();
        await this.execute(request.request, authorize);
      }
      return this.viewOperation(request.request);
    } finally {
      this.leave(request.request);
    }
  }
  private failPrepared(operation: FocusOperationRow, reason: string) {
    const current = this.operation(operation.id);
    if (!current || current.phase !== "prepared") return;
    if (current.kind !== "cancel")
      this.db.run(
        "DELETE FROM focus_holds WHERE block=? AND start=?",
        current.block,
        current.target,
      );
    if (current.kind === "create")
      this.db.run(
        "UPDATE focus_blocks SET state='failed',ended=? WHERE id=?",
        Date.now(),
        current.block,
      );
    else
      this.db.run(
        "UPDATE focus_blocks SET state='confirmed' WHERE id=?",
        current.block,
      );
    this.db.run(
      "UPDATE focus_ops SET phase='failed',error=? WHERE id=?",
      reason,
      current.id,
    );
    this.db.audit(
      current.actor,
      "focus_" + current.kind,
      current.block,
      "failed",
      current.id,
      reason,
    );
    this.guest.invalidate();
  }
  async execute(id: string, authorize?: () => void) {
    const operation = this.operation(id);
    if (!operation || !["prepared", "intent"].includes(operation.phase)) return;
    const block = this.block(operation.block);
    check(block && this.connections, "focus_unavailable", 503);
    if (
      operation.phase === "prepared" &&
      !authorize &&
      this.preflights.has(id)
    ) {
      this.db.run(
        "UPDATE focus_ops SET due=? WHERE id=? AND phase='prepared'",
        Date.now() + 15000,
        id,
      );
      return;
    }
    if (operation.phase === "prepared" && !authorize) {
      this.db.tx(() => this.failPrepared(operation, "authorization_expired"));
      return;
    }
    let fence = operation.fence;
    if (operation.phase === "intent") {
      this.db.run(
        "UPDATE focus_ops SET fence=fence+1 WHERE id=? AND phase='intent'",
        id,
      );
      fence++;
    }
    try {
      const intent = this.intent(block, operation.id, operation.target);
      const driver = await this.connections.focusDriver(intent);
      if (operation.phase === "prepared") {
        if (operation.kind !== "cancel") {
          const range = envelope({ ...block, start: operation.target });
          const busy = await this.connections.focusBusy(range);
          check(
            !busy.some((interval) => overlaps(interval, range)),
            "slot_changed",
            409,
          );
        }
        let previous:
          { intent: FocusIntent; observation: FocusObservation } | undefined;
        if (operation.kind !== "create") {
          const last = this.db.one<{ id: string }>(
            "SELECT id FROM focus_ops WHERE block=? AND phase='done' AND kind IN ('create','move') ORDER BY rowid DESC LIMIT 1",
            block.id,
          );
          check(last, "prior_event_changed", 409);
          const priorIntent = this.intent(block, last.id, block.start);
          const prior = await driver.observe(priorIntent);
          if (!prior?.matches) {
            this.db.tx(() => {
              if (this.operation(id)?.phase !== "prepared") return;
              this.db.run(
                "UPDATE focus_ops SET phase='review',error='prior_event_changed',fence=fence+1 WHERE id=?",
                id,
              );
              this.db.run(
                "UPDATE focus_blocks SET state='needs_review' WHERE id=?",
                block.id,
              );
            });
            return;
          }
          intent.etag = prior.etag;
          previous = { intent: priorIntent, observation: prior };
        }
        this.db.tx(() => {
          const current = this.operation(id);
          check(current?.phase === "prepared", "operation_pending", 409);
          authorize!();
          check(
            this.db.focusRevision() === current.revision,
            "stale_revision",
            409,
          );
          const { file } = this.db.config();
          if (operation.kind !== "cancel")
            check(
              file.host.focus.enabled &&
                operation.target >= Date.now() + file.host.focus.notice * 60000,
              "stale_revision",
              409,
            );
          this.db.run(
            "UPDATE focus_ops SET phase='intent',dispatch_etag=?,fence=fence+1,due=? WHERE id=?",
            intent.etag,
            Date.now() + 15000,
            id,
          );
          this.db.audit(
            current.actor,
            "focus_" + current.kind,
            current.block,
            "intent",
            id,
          );
          fence++;
        });
        await driver.write(operation.kind, intent, previous);
        if (operation.kind === "cancel")
          this.db.run(
            "UPDATE focus_ops SET delete_ack=1 WHERE id=? AND phase='intent' AND fence=?",
            id,
            fence,
          );
      }
      const observed = await driver.observe(intent);
      const current = this.operation(id);
      if (operation.kind === "cancel")
        check(
          current?.delete_ack && (!observed || observed.cancelled),
          "write_uncertain",
          503,
        );
      else check(observed?.matches, "write_uncertain", 503);
      this.db.tx(() => {
        const current = this.operation(id);
        if (current?.phase !== "intent" || current.fence !== fence) return;
        if (current.kind === "cancel") {
          this.db.run("DELETE FROM focus_holds WHERE block=?", current.block);
          this.db.run(
            "UPDATE focus_blocks SET state='cancelled',ended=?,version=version+1 WHERE id=?",
            Date.now(),
            current.block,
          );
        } else {
          this.db.run(
            "DELETE FROM focus_holds WHERE block=? AND start<>?",
            current.block,
            current.target,
          );
          this.db.run(
            "UPDATE focus_blocks SET state='confirmed',start=?,etag=?,version=version+1 WHERE id=?",
            current.target,
            observed!.etag,
            current.block,
          );
        }
        this.db.run(
          "UPDATE focus_ops SET phase='done',error='' WHERE id=?",
          id,
        );
        this.db.audit(
          current.actor,
          "focus_" + current.kind,
          current.block,
          "success",
          id,
        );
        this.guest.invalidate();
      });
    } catch (error) {
      this.db.tx(() => {
        const current = this.operation(id);
        if (!current || current.fence !== fence) return;
        if (current.phase === "prepared") {
          this.failPrepared(
            current,
            error instanceof Error &&
              ["slot_changed", "stale_revision"].includes(error.message)
              ? error.message
              : "focus_unavailable",
          );
          return;
        }
        if (current.phase !== "intent") return;
        if (error instanceof ConditionalRejection) {
          this.db.run(
            "UPDATE focus_ops SET phase='review',error='prior_event_changed',fence=fence+1 WHERE id=?",
            id,
          );
          this.db.run(
            "UPDATE focus_blocks SET state='needs_review' WHERE id=?",
            current.block,
          );
          return;
        }
        if (error instanceof RejectedWrite) {
          if (current.kind !== "cancel")
            this.db.run(
              "DELETE FROM focus_holds WHERE block=? AND start=?",
              current.block,
              current.target,
            );
          if (current.kind === "create")
            this.db.run(
              "UPDATE focus_blocks SET state='failed',ended=? WHERE id=?",
              Date.now(),
              current.block,
            );
          else
            this.db.run(
              "UPDATE focus_blocks SET state='confirmed' WHERE id=?",
              current.block,
            );
          this.db.run(
            "UPDATE focus_ops SET phase='failed',error='write_rejected' WHERE id=?",
            id,
          );
          this.guest.invalidate();
          return;
        }
        const attempt = current.attempt + 1,
          review = attempt >= 8;
        const minimum = error instanceof ProviderThrottle ? error.retryAt : 0;
        const due = Math.max(
          minimum,
          Date.now() + Math.min(3600000, 15000 * 2 ** Math.min(attempt, 8)),
        );
        this.db.run(
          "UPDATE focus_ops SET attempt=?,due=?,phase=?,error='write_uncertain' WHERE id=?",
          attempt,
          due,
          review ? "review" : "intent",
          id,
        );
        if (review)
          this.db.run(
            "UPDATE focus_blocks SET state='needs_review' WHERE id=?",
            current.block,
          );
      });
    }
    const pending = this.operation(id);
    if (pending && ["prepared", "intent"].includes(pending.phase))
      await this.arm(pending.due);
  }
  // An owner may release a reviewed allocation only after the recorded resource
  // is independently observed absent and every required calendar is readable.
  async reconcileDeleted(
    id: string,
    version: number,
    revision: number,
    request: string,
    authorize: () => void,
  ) {
    this.db.writable();
    const fingerprint = await digest(
      canonical({
        kind: "focus_reconcile_deleted",
        id,
        version,
        revision,
        request,
      }),
    );
    const replay = () => {
      const existing = this.db.one<{
        actor: string;
        fingerprint: string;
        result: string;
      }>("SELECT actor,fingerprint,result FROM requests WHERE id=?", request);
      if (!existing) return false;
      check(
        existing.actor === "owner" &&
          existing.fingerprint === fingerprint &&
          JSON.parse(existing.result).kind === "focus_reconcile_deleted",
        "request_conflict",
        409,
      );
      return true;
    };
    authorize();
    if (replay()) return this.viewOperation(id);
    check(
      !this.db.one(
        "SELECT 1 FROM focus_ops WHERE id=? UNION ALL SELECT 1 FROM ops WHERE id=?",
        request,
        request,
      ),
      "request_conflict",
      409,
    );
    const operation = this.operation(id);
    check(
      operation && operation.phase === "review",
      "operation_not_in_review",
      409,
    );
    // A 404 alone can hide a resource after access changes. Without an
    // acknowledged delete, require a fully identified provider tombstone and
    // evidence that the reviewed operation was definitively rejected.
    check(
      operation.delete_ack === 1 || operation.error === "prior_event_changed",
      "focus_write_uncertain",
      409,
    );
    const block = this.block(operation.block);
    check(
      block && block.version === version && this.connections,
      "stale_block",
      409,
    );
    check(this.db.focusRevision() === revision, "stale_revision", 409);
    const last = operation.delete_ack
      ? null
      : this.db.one<{ id: string }>(
          "SELECT id FROM focus_ops WHERE block=? AND phase='done' AND kind IN ('create','move') ORDER BY rowid DESC LIMIT 1",
          block.id,
        );
    check(operation.delete_ack || last, "focus_write_uncertain", 409);
    const intent = this.intent(
      block,
      last?.id ?? operation.id,
      last ? block.start : operation.target,
    );
    const driver = await this.connections.focusDriver(intent);
    const deletionObserved = async () => {
      const observed = await driver.observe(intent);
      return operation.delete_ack ? !observed : observed?.tombstone === true;
    };
    check(await deletionObserved(), "focus_event_still_present", 409);
    const holds = this.db.rows<{
      start: number;
      duration: number;
      before: number;
      after: number;
    }>(
      "SELECT start,duration,before,after FROM focus_holds WHERE block=?",
      block.id,
    );
    check(holds.length > 0, "focus_hold_missing", 409);
    for (const hold of holds) await this.connections.focusBusy(envelope(hold));
    check(await deletionObserved(), "focus_event_still_present", 409);
    this.db.tx(() => {
      authorize();
      if (replay()) return;
      check(
        !this.db.one(
          "SELECT 1 FROM focus_ops WHERE id=? UNION ALL SELECT 1 FROM ops WHERE id=?",
          request,
          request,
        ),
        "request_conflict",
        409,
      );
      const current = this.operation(id);
      const currentBlock = this.block(block.id);
      check(
        current?.phase === "review" && current.fence === operation.fence,
        "operation_pending",
        409,
      );
      check(currentBlock?.version === version, "stale_block", 409);
      check(this.db.focusRevision() === revision, "stale_revision", 409);
      this.db.run("DELETE FROM focus_holds WHERE block=?", block.id);
      this.db.run(
        "UPDATE focus_blocks SET state='cancelled',ended=?,version=version+1 WHERE id=?",
        Date.now(),
        block.id,
      );
      this.db.run(
        "UPDATE focus_ops SET phase='done',error='',fence=fence+1 WHERE id=?",
        id,
      );
      this.db.run(
        "INSERT INTO requests VALUES(?,?,?,?)",
        request,
        "owner",
        fingerprint,
        JSON.stringify({
          kind: "focus_reconcile_deleted",
          id: block.id,
          operation: id,
        }),
      );
      this.db.audit(
        "owner",
        "focus_reconcile_deleted",
        block.id,
        "success",
        id,
      );
      this.guest.invalidate();
    });
    return this.viewOperation(id);
  }
  private async observedMove(
    id: string,
    version: number,
    revision: number,
    authorize: () => void,
  ) {
    this.db.writable();
    authorize();
    const operation = this.operation(id);
    check(
      operation?.phase === "review" &&
        operation.error === "prior_event_changed",
      "operation_not_in_review",
      409,
    );
    const block = this.block(operation.block);
    check(
      block && block.version === version && this.connections,
      "stale_block",
      409,
    );
    check(this.db.focusRevision() === revision, "stale_revision", 409);
    const last = this.db.one<{ id: string }>(
      "SELECT id FROM focus_ops WHERE block=? AND phase='done' AND kind IN ('create','move') ORDER BY rowid DESC LIMIT 1",
      block.id,
    );
    check(last, "focus_event_unverifiable", 409);
    const intent = this.intent(block, last.id, block.start);
    const driver = await this.connections.focusDriver(intent);
    const observation = await driver.observe(intent);
    check(
      observation &&
        Number.isSafeInteger(observation.movedStart) &&
        observation.movedStart !== block.start &&
        /^"[\x21\x23-\x7e\x80-\xff]+"$/.test(observation.etag),
      "focus_event_unverifiable",
      409,
    );
    authorize();
    check(
      this.operation(id)?.phase === "review" &&
        this.operation(id)?.fence === operation.fence &&
        this.block(block.id)?.version === version &&
        this.db.focusRevision() === revision,
      "stale_revision",
      409,
    );
    return {
      operation,
      block,
      intent: {
        ...intent,
        start: observation.movedStart!,
        etag: observation.etag,
      },
      driver,
    };
  }
  async inspectMoved(
    id: string,
    version: number,
    revision: number,
    authorize: () => void,
  ) {
    const current = await this.observedMove(id, version, revision, authorize);
    return {
      start: current.intent.start,
      end: current.intent.start + current.intent.duration * 60000,
      version,
      revision,
    };
  }
  async reconcileMoved(
    id: string,
    version: number,
    revision: number,
    start: number,
    request: string,
    authorize: () => void,
  ) {
    this.db.writable();
    const fingerprint = await digest(
      canonical({
        kind: "focus_reconcile_moved",
        id,
        version,
        revision,
        start,
        request,
      }),
    );
    const replay = () => {
      const existing = this.db.one<{
        actor: string;
        fingerprint: string;
        result: string;
      }>("SELECT actor,fingerprint,result FROM requests WHERE id=?", request);
      if (!existing) return false;
      check(
        existing.actor === "owner" &&
          existing.fingerprint === fingerprint &&
          JSON.parse(existing.result).kind === "focus_reconcile_moved",
        "request_conflict",
        409,
      );
      return true;
    };
    authorize();
    if (replay()) return this.viewOperation(id);
    check(
      !this.db.one(
        "SELECT 1 FROM focus_ops WHERE id=? UNION ALL SELECT 1 FROM ops WHERE id=?",
        request,
        request,
      ),
      "request_conflict",
      409,
    );
    const current = await this.observedMove(id, version, revision, authorize);
    check(
      current.intent.start === start && this.connections,
      "focus_event_unverifiable",
      409,
    );
    const range = envelope({ ...current.block, start });
    const busy = await this.connections.focusBusy(range, current.intent);
    const observed = await this.observedMove(id, version, revision, authorize);
    check(
      observed.intent.start === start &&
        observed.intent.etag === current.intent.etag,
      "focus_event_unverifiable",
      409,
    );
    this.db.tx(() => {
      authorize();
      if (replay()) return;
      check(
        !this.db.one(
          "SELECT 1 FROM focus_ops WHERE id=? UNION ALL SELECT 1 FROM ops WHERE id=?",
          request,
          request,
        ),
        "request_conflict",
        409,
      );
      const operation = this.operation(id),
        block = this.block(current.block.id);
      check(
        operation?.phase === "review" &&
          operation.fence === current.operation.fence &&
          block?.version === version,
        "stale_block",
        409,
      );
      check(this.db.focusRevision() === revision, "stale_revision", 409);
      const { file } = this.db.config(),
        policy = file.host.focus;
      const holds = this.guest.physicalHolds(start, start),
        others = holds.all.filter((h) => h.booking !== "focus:" + block.id),
        focus = others.filter((h) => h.booking.startsWith("focus:"));
      check(
        focusSlots(
          file.host.profile.zone,
          {
            ...policy,
            enabled: true,
            before: block.before,
            after: block.after,
          },
          block.duration as 30 | 45 | 60,
          Date.now(),
          [start, start + 1],
          busy,
          others,
          focus,
        ).includes(start),
        "slot_changed",
        409,
      );
      this.db.run("DELETE FROM focus_holds WHERE block=?", block.id);
      this.db.run(
        "INSERT INTO focus_holds VALUES(?,?,?,?,?)",
        block.id,
        start,
        block.duration,
        block.before,
        block.after,
      );
      this.db.run(
        "UPDATE focus_blocks SET state='confirmed',start=?,etag=?,version=version+1 WHERE id=?",
        start,
        current.intent.etag,
        block.id,
      );
      this.db.run(
        "UPDATE focus_ops SET phase='failed',error='externally_moved',fence=fence+1 WHERE id=?",
        id,
      );
      this.db.run(
        "INSERT INTO requests VALUES(?,?,?,?)",
        request,
        "owner",
        fingerprint,
        JSON.stringify({
          kind: "focus_reconcile_moved",
          id: block.id,
          operation: id,
        }),
      );
      this.db.audit("owner", "focus_reconcile_moved", block.id, "success", id);
      this.guest.invalidate();
    });
    return this.viewOperation(id);
  }
  viewOperation(id: string) {
    const operation = this.operation(id);
    check(operation, "unknown_operation", 404);
    const block = this.block(operation.block);
    check(block, "unknown_focus", 404);
    return {
      block: this.viewBlock(block, operation.id),
      operation: {
        id: operation.id,
        blockId: block.id,
        kind: operation.kind,
        phase: operation.phase,
        status: block.state,
        error: operation.error || null,
      },
    };
  }
  private viewBlock(block: FocusBlockRow, operationId: string | null) {
    return {
      id: block.id,
      version: block.version,
      state: block.state,
      start: block.start,
      end: block.start + block.duration * 60000,
      zone: this.db.config().file.host.profile.zone,
      title: block.title,
      objective: block.objective,
      operationId,
    };
  }
  get(id: string) {
    const block = this.block(id);
    check(block, "unknown_focus", 404);
    const latest = this.db.one<{ id: string }>(
      "SELECT id FROM focus_ops WHERE block=? ORDER BY rowid DESC LIMIT 1",
      id,
    );
    return { block: this.viewBlock(block, latest?.id ?? null) };
  }
  upcoming(limit: number, offset: number) {
    const rows = this.db.rows<FocusBlockRow>(
      "SELECT * FROM focus_blocks WHERE state IN ('pending','needs_review') OR (state='confirmed' AND start+duration*60000>=?) ORDER BY start,id LIMIT ? OFFSET ?",
      Date.now(),
      limit + 1,
      offset,
    );
    return {
      items: rows.slice(0, limit).map((row) => this.get(row.id).block),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }
  list(limit: number, offset: number) {
    const rows = this.db.rows<FocusBlockRow>(
      "SELECT * FROM focus_blocks ORDER BY start,id LIMIT ? OFFSET ?",
      limit + 1,
      offset,
    );
    return {
      items: rows.slice(0, limit).map((row) => this.get(row.id).block),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }
}
