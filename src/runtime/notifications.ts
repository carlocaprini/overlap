import { ProviderThrottle } from "../providers/calendar";
import {
  emailTemplate,
  renderEmail,
  sampleEmail,
  type Template,
} from "../domain/email";
import type { Locale } from "../domain/config";
import { mime, transmit } from "../providers/gmail";
import { bookingContact, type Ledger } from "./bookings";
import type { Connections } from "./connections";
import type { Store } from "./db";
import { capability, check, digest, Fault } from "./security";

type Job = {
  booking: string;
  template: string;
  subject: string;
  sender: string;
  generation: number;
  state: string;
  due: number;
  attempt: number;
  revision: number;
  reason: string;
};
const day = 86400000;
export class Notifications {
  constructor(
    private db: Store,
    private ledger: Ledger,
    private connections: Connections,
  ) {}
  private job(id: string) {
    return this.db.one<Job>(
      "SELECT * FROM confirmation_jobs WHERE kind='confirmation' AND booking=?",
      id,
    );
  }
  private set(j: Job, state: string, reason = "", due = 0) {
    this.db.run(
      "UPDATE confirmation_jobs SET state=?,reason=?,due=?,revision=revision+1 WHERE kind='confirmation' AND booking=? AND revision=?",
      state,
      reason,
      due,
      j.booking,
      j.revision,
    );
  }
  private eligible(j: Job) {
    const b = this.ledger.booking(j.booking),
      grant = this.connections.mailGrant(),
      { file } = this.db.config();
    if (
      this.connections.synthetic ||
      !file.host.confirmationEmail?.enabled ||
      !file.links.find((l) => l.id === b?.link)?.config.confirmationEmail
        ?.enabled
    )
      return "disabled";
    if (
      !grant ||
      grant.subject !== j.subject ||
      grant.email !== j.sender ||
      grant.generation !== j.generation
    )
      return "sender_changed";
    if (grant.health !== "verified") return "reauth_required";
    if (
      !b ||
      !b.salt ||
      !b.manage ||
      b.guest === "{}" ||
      b.start + b.duration * 60000 <= Date.now() ||
      ["cancelled", "failed"].includes(b.state)
    )
      return "ineligible";
    if (
      b.state !== "confirmed" ||
      this.db.one(
        "SELECT 1 FROM ops WHERE booking=? AND phase NOT IN ('done','failed') LIMIT 1",
        j.booking,
      )
    )
      return "operation_pending";
    return "";
  }
  next() {
    return this.db.one<{ due: number | null }>(
      "SELECT min(due) due FROM confirmation_jobs WHERE kind='confirmation' AND state IN ('sending','queued')",
    )?.due;
  }
  async drain() {
    this.db.writable();
    const rows = this.db.rows<Job>(
      "SELECT * FROM confirmation_jobs WHERE kind='confirmation' AND state IN ('sending','queued') AND due<=? ORDER BY due LIMIT 2",
      Date.now(),
    );
    for (const j of rows) {
      if (j.state === "sending") {
        this.set(j, "uncertain", "interrupted");
        continue;
      }
      await this.dispatch(j);
    }
  }
  private parkDuringCooldown(j: Job) {
    const until = this.connections.retryAt("gmail", j.generation);
    if (!until) return false;
    if (until > Date.now() + day) this.set(j, "failed", "provider_limit");
    else this.set(j, "queued", "provider_limit", until);
    return true;
  }
  private async dispatch(j: Job) {
    const defer = (reason: string) => {
      if (reason === "operation_pending") {
        const booking = this.ledger.booking(j.booking)!;
        // Calendar completion wakes this row in the same transaction. Expiry is
        // the only remaining mail deadline while that operation is unresolved.
        this.set(j, "queued", reason, booking.start + booking.duration * 60000);
      } else this.set(j, "suppressed", reason);
    };
    const reason = this.eligible(j);
    if (reason) return defer(reason);
    if (this.parkDuringCooldown(j)) return;
    const b = this.ledger.booking(j.booking)!;
    const { guest, meeting } = bookingContact(b),
      present = JSON.parse(b.snapshot),
      tpl: Template = JSON.parse(j.template);
    let token: string;
    try {
      token = await this.connections.mailAccess();
    } catch (error) {
      const current = this.eligible(j);
      // A Calendar operation can park mail once this token retry becomes due.
      if (current && current !== "operation_pending") return defer(current);
      this.retry(
        j,
        "token_unavailable",
        error instanceof ProviderThrottle ? error.retryAt : 0,
      );
      return;
    }
    let raw: string, recipientKey: string;
    try {
      const secret = await capability(this.ledger.key, b.id, b.salt);
      if ((await digest(secret)) !== b.manage)
        return this.set(j, "suppressed", "invalid_capability");
      const msg = renderEmail(tpl, {
        lang: guest.locale,
        name: guest.name,
        host: present.name,
        title: present.title,
        zone: guest.zone,
        start: b.start,
        duration: b.duration,
        manage: this.ledger.origin + "/manage#" + secret,
        meet: meeting?.url,
        meeting,
      });
      raw = mime(
        j.sender,
        tpl.senderName || present.name,
        guest.email,
        msg,
        b.id,
      );
      recipientKey = await digest("mail-budget:" + guest.email.toLowerCase());
    } catch {
      return this.set(j, "suppressed", "invalid_message");
    }
    // Reserve a wakeup for a lost response before persisting the dispatch intent.
    const expiry = Date.now() + 60000;
    await this.ledger.arm(expiry);
    const current = this.job(j.booking);
    if (current?.revision !== j.revision || current.state !== "queued") return;
    const again = this.eligible(j);
    if (again) return defer(again);
    if (this.parkDuringCooldown(j)) return;
    const latest = this.ledger.booking(j.booking)!;
    if (
      latest.version !== b.version ||
      latest.meet !== b.meet ||
      latest.salt !== b.salt
    )
      return this.set(j, "queued", "", Date.now());
    try {
      this.db.tx(() => {
        this.db.writable();
        this.db.budget("mail:host", 100, day);
        this.db.budget("mail:" + recipientKey, 5, day);
        this.set(j, "sending", "", expiry);
        this.db.run(
          "UPDATE confirmation_jobs SET attempt=attempt+1 WHERE kind='confirmation' AND booking=?",
          j.booking,
        );
      });
    } catch (e) {
      if (e instanceof Fault && e.code === "rate_limited")
        return this.set(j, "suppressed", "send_limit");
      throw e;
    }
    const result = await this.send(token, raw, j.generation);
    const active = this.job(j.booking);
    if (active?.revision !== j.revision + 1 || active.state !== "sending")
      return;
    if (result.state === "retry") {
      if (active.reason) return this.set(active, "suppressed", active.reason);
      return this.retry(active, "provider_limit", result.after);
    }
    if (result.state === "reauth_required")
      this.db.run(
        "UPDATE gmail_grant SET health='reauth_required' WHERE generation=?",
        j.generation,
      );
    this.set(
      active,
      result.state === "reauth_required" ? "failed" : result.state,
      result.state === "reauth_required" ? "reauth_required" : "",
    );
  }
  private async send(token: string, raw: string, generation: number) {
    const result = await transmit(token, raw);
    if (result.state === "retry")
      this.connections.rememberBackoff("gmail", generation, result.after);
    return result;
  }
  private retry(j: Job, reason: string, after: number) {
    const count = j.attempt + (j.state === "queued" ? 1 : 0);
    const due = Math.max(after, Date.now() + 30000 * 2 ** Math.min(count, 4));
    if (count >= 4 || due > Date.now() + day)
      return this.set(j, "failed", reason);
    this.db.run(
      "UPDATE confirmation_jobs SET attempt=?,state='queued',due=?,reason=?,revision=revision+1 WHERE kind='confirmation' AND booking=? AND revision=?",
      count,
      due,
      reason,
      j.booking,
      j.revision,
    );
  }
  async resend(
    id: string,
    revision: number,
    request: string,
    ack: boolean,
    validate: () => void,
  ) {
    await this.ledger.arm(Date.now() + 1000);
    const fp = await digest(
      JSON.stringify(["confirmation_resend", id, revision, ack]),
    );
    return this.db.tx(() => {
      validate();
      this.db.writable();
      const prior = this.db.one<{ actor: string; fingerprint: string }>(
        "SELECT actor,fingerprint FROM requests WHERE id=?",
        request,
      );
      if (prior) {
        check(
          prior.actor === "owner" && prior.fingerprint === fp,
          "request_conflict",
          409,
        );
        return { ok: true };
      }
      const j = this.job(id);
      check(j && j.revision === revision, "stale_revision", 409);
      const grant = this.connections.mailGrant();
      check(
        grant &&
          grant.subject === j.subject &&
          grant.email === j.sender &&
          ["accepted", "uncertain", "failed", "suppressed"].includes(j.state) &&
          j.template &&
          !this.eligible({ ...j, generation: grant.generation }),
        "mail_ineligible",
        409,
      );
      check(j.state !== "uncertain" || ack, "confirm_duplicate_risk", 409);
      this.db.budget("mail:resend", 10, day);
      this.set(j, "queued", "", Date.now());
      this.db.run(
        "UPDATE confirmation_jobs SET attempt=0,generation=? WHERE kind='confirmation' AND booking=?",
        grant.generation,
        id,
      );
      this.db.run("INSERT INTO requests VALUES(?,'owner',?,'{}')", request, fp);
      this.db.audit("owner", "resend_confirmation", id, "queued", request);
      return { ok: true };
    });
  }
  async test(
    lang: Locale,
    link: string | undefined,
    revision: number,
    request: string,
    validate: () => void,
  ) {
    const fp = await digest(
      JSON.stringify(["confirmation_test", lang, link ?? null, revision]),
    );
    const replay = () => {
      validate();
      this.db.writable();
      const old = this.db.one<{
        actor: string;
        fingerprint: string;
        result: string;
      }>("SELECT actor,fingerprint,result FROM requests WHERE id=?", request);
      if (!old) return;
      check(
        old.actor === "owner" && old.fingerprint === fp,
        "request_conflict",
        409,
      );
      const prior = JSON.parse(old.result) as {
        state: string;
        started?: number;
      };
      if (
        prior.state === "sending" &&
        Date.now() - (prior.started ?? 0) > 60000
      ) {
        this.db.run(
          "UPDATE requests SET result=? WHERE id=? AND result=?",
          JSON.stringify({ state: "uncertain" }),
          request,
          old.result,
        );
        return { state: "uncertain" };
      }
      return { state: prior.state };
    };
    const previous = replay();
    if (previous) return previous;
    const { file } = this.db.config();
    const config = link
      ? file.links.find((l) => l.id === link)?.config
      : undefined;
    check(!link || config, "unknown_link", 404);
    const grant = this.connections.mailGrant();
    check(grant?.health === "verified", "mail_setup_required", 409);
    const tpl = emailTemplate(
      file.host.confirmationEmail,
      config?.confirmationEmail,
      lang,
    );
    const msg = sampleEmail(tpl, lang, false);
    msg.subject = "[TEST] " + msg.subject;
    const raw = mime(
      grant.email,
      tpl.senderName || file.host.profile.name,
      grant.email,
      msg,
      request,
    );
    const token = await this.connections.mailAccess();
    const claimed = this.db.tx(() => {
      const previous = replay();
      if (previous) return previous;
      const current = this.connections.mailGrant();
      check(
        this.db.config().revision === revision &&
          current?.generation === grant.generation &&
          current.health === "verified",
        "stale_revision",
        409,
      );
      check(
        !this.connections.retryAt("gmail", grant.generation),
        "rate_limited",
        429,
      );
      this.db.budget("mail:test", 3, 3600000);
      this.db.run(
        "INSERT INTO requests VALUES(?,'owner',?,?)",
        request,
        fp,
        JSON.stringify({ state: "sending", started: Date.now() }),
      );
    });
    if (claimed) return claimed;
    const result = await this.send(token, raw, grant.generation);
    if (result.state === "reauth_required")
      this.db.run(
        "UPDATE gmail_grant SET health='reauth_required' WHERE generation=?",
        grant.generation,
      );
    const outcome = {
      state: result.state === "retry" ? "rate_limited" : result.state,
    };
    this.db.run(
      "UPDATE requests SET result=? WHERE id=? AND fingerprint=?",
      JSON.stringify(outcome),
      request,
      fp,
    );
    return outcome;
  }
}
