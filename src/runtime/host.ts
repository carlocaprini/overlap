import { actionableConfirmations } from "./confirmation-store";
import { Notifications } from "./notifications";
import { publicMeeting } from "../domain/meeting";
import { DurableObject } from "cloudflare:workers";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import {
  invitationPath,
  localDate,
  translate,
  week,
  zone,
  locale,
} from "../domain/config";
import { midnight } from "../domain/availability";
import { linkCard } from "../brand/card";
import { catalog, scopes, type Actor } from "../mcp/tools";
import { recordVisit } from "./statistics";
import { overviewAgenda } from "./overview";
import { mcp } from "../mcp/transport";
import { Store, type SQL } from "./db";
import {
  bounded,
  canonical,
  check,
  digest,
  Fault,
  random,
  verifyPassword,
  validSetup,
  PasswordGate,
} from "./security";
import { archivePart, purgeArchive } from "./archive";
import { backupOperation } from "./backup";
import { Connections } from "./connections";
import { Ledger, mutation, type Booking, type Op } from "./bookings";
import { FocusLedger } from "./focus";
import type { Env } from "./worker";
type Session = {
  hash: string;
  kind: string;
  subject: string;
  csrf: string;
  generation: string;
  expires: number;
  idle: number;
};
type Token = { id: string; scopes: string; expires: number; revoked: number };
const day = 86400000;
const cookieName = (kind: string) => "overlap_" + kind;
const baseHeaders = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const json = (
  data: unknown,
  status = 200,
  extra: Record<string, string> = {},
) => Response.json(data, { status, headers: { ...baseHeaders, ...extra } });
function guestOperation(
  result: Awaited<ReturnType<Ledger["submit"]>>,
  state?: string,
) {
  const { id, operation, phase } = result;
  const error =
    phase === "failed"
      ? ["slot_changed", "stale_revision"].includes(result.error ?? "")
        ? result.error
        : "booking_unavailable"
      : undefined;
  const pending = phase !== "done" && phase !== "failed";
  return json(
    {
      id,
      operation,
      phase,
      ...(state ? { state } : {}),
      ...(error ? { error } : {}),
    },
    phase === "failed"
      ? error === "booking_unavailable"
        ? 503
        : 409
      : pending
        ? 202
        : state
          ? 200
          : 201,
    pending ? { "Retry-After": "5" } : {},
  );
}
const tokenInput = z.strictObject({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(z.enum(scopes)).min(1).max(scopes.length),
  days: z.number().int().min(1).max(365),
  replace: z.uuid().optional(),
});
export class HostObject extends DurableObject<Env> {
  db: Store;
  connections: Connections;
  ledger: Ledger;
  focus: FocusLedger;
  notifications: Notifications;
  private pendingCreates = new Map<
    string,
    { intent: string; result: ReturnType<Ledger["submit"]> }
  >();
  passwordGate = new PasswordGate();
  cards = new Map<string, Uint8Array<ArrayBuffer>>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = new Store(ctx.storage.sql as unknown as SQL, (fn) =>
      ctx.storage.transactionSync(fn),
    );
    this.db.migrate();
    this.connections = new Connections(this.db, env, (destination) =>
      this.ledger.requiredSourceFailed(destination),
    );
    this.ledger = new Ledger(
      this.db,
      env.CAPABILITY_KEY,
      env.PUBLIC_ORIGIN,
      (d) => this.connections.provider(d),
      (due) => this.arm(due),
    );
    this.focus = new FocusLedger(
      this.db,
      this.ledger,
      (due) => this.arm(due),
      this.connections,
    );
    this.notifications = new Notifications(
      this.db,
      this.ledger,
      this.connections,
    );
    ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null)
        await ctx.storage.setAlarm(Date.now() + 60000);
    });
  }
  private alarmUpdate = Promise.resolve();
  arm(due: number) {
    const update = this.alarmUpdate.then(async () => {
      const alarm = await this.ctx.storage.getAlarm();
      if (alarm === null || alarm > due) await this.ctx.storage.setAlarm(due);
    });
    this.alarmUpdate = update.catch(() => {});
    return update;
  }
  async alarm() {
    purgeArchive(this.db);
    this.db.run("DELETE FROM challenge_claims WHERE expires<=?", Date.now());
    if (
      this.db.one("SELECT 1 FROM sqlite_master WHERE name='restore_quarantine'")
    )
      return;
    const now = Date.now();
    for (const row of this.db.rows<Op>(
      "SELECT * FROM ops WHERE phase IN ('prepared','intent') AND due<=? ORDER BY due LIMIT 5",
      now,
    ))
      await this.ledger.execute(row.id);
    for (const row of this.db.rows<{ id: string }>(
      "SELECT id FROM focus_ops WHERE phase IN ('prepared','intent') AND due<=? ORDER BY due LIMIT 5",
      now,
    ))
      await this.focus.execute(row.id);
    for (const c of this.ledger.dueConferences(now))
      await this.ledger.pollConference(c.booking);
    // Retain every charged current week and all unresolved allocations.
    this.db.run(
      "DELETE FROM holds WHERE start<? AND booking NOT IN(SELECT booking FROM ops WHERE phase NOT IN ('done','failed'))",
      now - 9 * day,
    );
    for (const table of ["sessions", "grants"])
      this.db.run("DELETE FROM " + table + " WHERE expires<=?", now);
    this.db.run("DELETE FROM budgets WHERE until<=?", now);
    this.db.run("DELETE FROM audit WHERE at<?", now - 90 * day);
    this.db.run("DELETE FROM stat_visits WHERE expires<=?", now);
    const nextVisitExpiry = this.db.one<{ deadline: number | null }>(
      "SELECT min(expires) deadline FROM stat_visits",
    )?.deadline;
    const retentionDue = this.ledger.sweepRetention(now);
    const focusRetentionDue = this.focus.sweepRetention(now);
    await this.notifications.drain();
    const next = this.ledger.nextWork();
    const proofExpiry = this.db.one<{ deadline: number | null }>(
      "SELECT min(expires) AS deadline FROM challenge_claims",
    )?.deadline;
    const expires = this.db.one(
      "SELECT 1 FROM sqlite_master WHERE name='archive_meta'",
    )
      ? this.db.one<{ expires: number }>("SELECT expires FROM archive_meta")
          ?.expires
      : null;
    await this.arm(
      Math.max(
        Date.now() + 1000,
        Math.min(
          next || Infinity,
          this.focus.nextWork() ?? Infinity,
          this.notifications.next() ?? Infinity,
          expires || Infinity,
          proofExpiry ?? Infinity,
          nextVisitExpiry ?? Infinity,
          retentionDue,
          focusRetentionDue,
        ),
      ),
    );
  }
  async issue(
    kind: string,
    subject: string,
    generation = "",
    existingExpiry = Infinity,
  ) {
    const raw = random(),
      hash = await digest(raw),
      csrf = random(),
      now = Date.now(),
      ttl = kind === "owner" ? 7 * day : kind === "draft" ? day : 3600000,
      expires = Math.min(now + ttl, existingExpiry);
    this.db.run(
      "INSERT INTO sessions VALUES(?,?,?,?,?,?,?)",
      hash,
      kind,
      subject,
      csrf,
      generation,
      expires,
      Math.min(expires, now + day),
    );
    return {
      csrf,
      cookie:
        cookieName(kind) +
        "=" +
        raw +
        "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" +
        Math.floor((expires - now) / 1000),
    };
  }
  async session(req: Request, kind: string, unsafe: boolean, touch = true) {
    const raw = (req.headers.get("Cookie") ?? "")
      .split(/;\s*/)
      .find((x) => x.startsWith(cookieName(kind) + "="))
      ?.slice(cookieName(kind).length + 1);
    check(raw?.length === 43, "unauthorized", 401);
    const hash = await digest(raw),
      generation =
        kind === "owner" ? await digest(this.env.OWNER_VERIFIER ?? "") : "";
    const validate = () => {
      const s = this.db.one<Session>(
        "SELECT * FROM sessions WHERE hash=? AND kind=? AND generation=? AND idle>? AND expires>?",
        hash,
        kind,
        generation,
        Date.now(),
        Date.now(),
      );
      check(
        s && (kind !== "owner" || this.env.OWNER_VERIFIER),
        "unauthorized",
        401,
      );
      if (unsafe) check(req.headers.get("X-CSRF") === s.csrf, "forbidden", 403);
      return s;
    };
    const s = validate();
    if (touch && s.idle < Date.now() + day - 3600000)
      this.db.run(
        "UPDATE sessions SET idle=min(expires,?) WHERE hash=?",
        Date.now() + day,
        hash,
      );
    return { s, validate };
  }
  private async ownerPresent(req: Request) {
    try {
      await this.session(req, "owner", false, false);
      return true;
    } catch (e) {
      return !(e instanceof Fault && e.status === 401);
    }
  }
  private async ingressClass(req: Request, path: string, unsafe: boolean) {
    const kind =
      path.startsWith("/admin/") || path === "/google/callback"
        ? "owner"
        : path.startsWith("/manage/") && path !== "/manage/exchange"
          ? "manage"
          : null;
    if (kind) {
      try {
        await this.session(req, kind, unsafe, false);
        return kind;
      } catch (e) {
        if (!(e instanceof Fault) || ![401, 403].includes(e.status)) throw e;
      }
    }
    if (path === "/mcp") {
      const authorization = req.headers.get("Authorization") ?? "";
      if (/^Bearer [\w-]{43}$/.test(authorization)) {
        const hash = await digest(authorization.slice(7));
        const token = this.db.one<Token>(
          "SELECT id,scopes,expires,revoked FROM tokens WHERE hash=?",
          hash,
        );
        if (token && !token.revoked && token.expires > Date.now()) {
          this.db.budget("token:" + token.id, 60, 60000);
          return "mcp";
        }
      }
    }
    if (path === "/login") return "login";
    if (path === "/manage/exchange") return "exchange";
    if (
      path === "/draft" ||
      path === "/status" ||
      /^\/invites\/[\w-]{43}\/book$/.test(path)
    )
      return "guest";
    return "public";
  }
  async fetch(req: Request) {
    try {
      return await this.route(req);
    } catch (e) {
      if (e instanceof Fault) {
        const path = new URL(req.url).pathname;
        const publicRequest = /^\/api\/v1\/(?:invites|manage|status)/.test(
          path,
        );
        const code =
          publicRequest &&
          e.code !== "status_unavailable" &&
          /provider|busy|calendar|grant|reauth_required|destination|recurrence|unavailable|keyring|setup_required|key_unavailable/.test(
            e.code,
          )
            ? "unavailable"
            : e.code;
        return json(
          { error: code },
          e.status,
          e.status === 429
            ? { "Retry-After": String(e.retryAfterSeconds ?? 1) }
            : {},
        );
      }
      if (e instanceof z.ZodError)
        return json(
          {
            error: "invalid_input",
            fields: e.issues.slice(0, 8).map((i) => i.path.join(".")),
          },
          422,
        );
      return json({ error: "temporarily_unavailable" }, 503);
    }
  }
  async route(req: Request): Promise<Response> {
    const url = new URL(req.url),
      p = url.pathname.replace(/^\/api\/v1/, ""),
      get = req.method === "GET",
      isMcp = p === "/mcp";
    check(url.origin === this.env.PUBLIC_ORIGIN, "forbidden", 403);
    if (!get || isMcp) {
      const origin = req.headers.get("Origin");
      check((isMcp && !origin) || origin === url.origin, "forbidden", 403);
    }
    const ip = await digest(
      (req.headers.get("CF-Connecting-IP") || "local") +
        ":" +
        new Date().toISOString().slice(0, 10),
    );
    const visit = /^\/invites\/([\w-]{43})\/activity$/.exec(p);
    if (visit) {
      check(req.method === "POST", "method_not_allowed", 405);
      check(
        req.headers.get("Content-Type")?.split(";")[0] === "application/json",
        "json_required",
        415,
      );
      // Separate capacity from guest mutations. Never persist headers or an address for metrics.
      const link = this.db.one<{ id: string }>(
        "SELECT id FROM shares WHERE key=?",
        visit[1],
      );
      if (!link) {
        this.db.budget("stat-unknown", 120, 60000);
        return new Response(null, { status: 204, headers: baseHeaders });
      }
      this.db.budgetAvailable("stat-ingestion", 120);
      this.db.budget("stat-visitor:" + ip, 60, 60000);
      this.db.budget("stat-ingestion", 120, 60000);
      if (
        !/bot|crawler|spider|preview|unfurl|facebookexternalhit|slackbot/i.test(
          req.headers.get("User-Agent") ?? "",
        ) &&
        !(await this.ownerPresent(req))
      ) {
        const body = await bounded(req, 256);
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          throw new Fault("invalid_json");
        }
        const input = z
          .strictObject({
            visit: z.uuid(),
            step: z.enum(["visit", "details"]),
            generation: z.number().int().positive(),
          })
          .parse(parsed);
        const { file } = this.db.config();
        if (
          input.generation === this.db.measurementGeneration(link.id) &&
          file.links.some((l) => l.id === link.id && l.config.enabled)
        ) {
          this.db.writable();
          const expiry = recordVisit(
            this.db,
            link.id,
            input.visit,
            input.step === "details",
            file.host.profile.zone,
            Date.now(),
          );
          if (expiry) await this.arm(expiry);
        }
      }
      return new Response(null, { status: 204, headers: baseHeaders });
    }
    const ingress = await this.ingressClass(req, p, !get);
    const suffix = ingress === "public" ? "" : ":" + ingress;
    this.db.budgetAvailable("host" + suffix, 600);
    this.db.budget("visitor" + suffix + ":" + ip, 150, 60000);
    this.db.budget("host" + suffix, 600, 60000);
    if (get && p === "/readiness") {
      const provided = req.headers.get("Authorization");
      check(
        this.env.READINESS_TOKEN &&
          provided &&
          (await digest(provided)) ===
            (await digest("Bearer " + this.env.READINESS_TOKEN)),
        "unauthorized",
        401,
      );
      const schema = this.db.one<{ version: number }>(
        "SELECT max(version) version FROM migrations",
      )?.version;
      check(validSetup(this.env) && schema === 4, "setup_required", 503);
      this.db.writable();
      return json({ ready: true, schema });
    }
    if (isMcp) {
      const authorization = req.headers.get("Authorization") ?? "";
      check(/^Bearer [\w-]{43}$/.test(authorization), "unauthorized", 401);
      const hash = await digest(authorization.slice(7));
      const token = () => {
        const t = this.db.one<Token>(
          "SELECT id,scopes,expires,revoked FROM tokens WHERE hash=?",
          hash,
        );
        check(t, "unauthorized", 401);
        if (t.revoked || t.expires <= Date.now()) {
          this.db.denied(t.id, "token_authentication");
          throw new Fault("unauthorized", 401);
        }
        return t;
      };
      const current = token();
      const actor: Actor = {
        id: current.id,
        has: (scope) => JSON.parse(token().scopes).includes(scope),
        canReadLinks: () => JSON.parse(token().scopes).includes("links:read"),
        allow: (s) => {
          if (!JSON.parse(token().scopes).includes(s)) {
            this.db.denied(current.id, s);
            throw new Fault("forbidden", 403);
          }
        },
      };
      this.db.run(
        "UPDATE tokens SET used=? WHERE id=?",
        Date.now(),
        current.id,
      );
      const result = await mcp(
        req,
        catalog(
          this.db,
          this.connections,
          this.ledger,
          actor,
          url.origin,
          this.focus,
        ),
        JSON.parse(current.scopes),
        this.env.RELEASE_VERSION || "0.0.0-local",
      );
      const response = new Response(result.body, result);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }
    check(get || req.method === "POST", "method_not_allowed", 405);
    if (!get)
      check(
        req.headers.get("Content-Type")?.split(";")[0] === "application/json",
        "json_required",
        415,
      );
    const body = async () => {
      try {
        const parsed = JSON.parse(
          await bounded(
            req,
            p.startsWith("/admin/archive/") || p === "/admin/restore"
              ? 6 * 1024 * 1024
              : 131072,
          ),
        );
        check(
          parsed !== null &&
            typeof parsed === "object" &&
            !Array.isArray(parsed),
          "invalid_input",
          422,
        );
        return parsed;
      } catch (e) {
        if (e instanceof Fault) throw e;
        throw new Fault("invalid_json");
      }
    };
    if (p === "/login" && !get) {
      this.db.budget("login-" + ip, 5, 60000);
      const { password } = z
        .strictObject({ password: z.string().max(256) })
        .parse(await body());
      this.db.budget("login-host", 20, 60000);
      check(
        await this.passwordGate.verify(() =>
          verifyPassword(this.env.OWNER_VERIFIER, password),
        ),
        "unauthorized",
        401,
      );
      const s = await this.issue(
        "owner",
        "owner",
        await digest(this.env.OWNER_VERIFIER!),
      );
      return json({ csrf: s.csrf }, 200, { "Set-Cookie": s.cookie });
    }
    if (p === "/google/callback" && get) {
      const { s, validate } = await this.session(req, "owner", false);
      const tab = await this.connections.exchange(
        url.searchParams.get("state") ?? "",
        url.searchParams.get("code") ?? "",
        s.hash,
        validate,
      );
      return new Response(null, {
        status: 303,
        headers: {
          ...baseHeaders,
          Location: "/admin?tab=" + (tab ?? "Calendars"),
        },
      });
    }
    if (p.startsWith("/admin/")) {
      const passive =
        get &&
        p === "/admin/state" &&
        url.searchParams.get("refresh") === "passive";
      const { s, validate } = await this.session(req, "owner", !get, !passive);
      const { file, revision } = this.db.config();
      const tools = catalog(
        this.db,
        this.connections,
        this.ledger,
        {
          id: "owner",
          allow: validate,
          has: () => true,
          canReadLinks: () => true,
        },
        url.origin,
        this.focus,
      );
      if (get && p === "/admin/state") {
        const health = this.connections.list(),
          links = file.links.map((l) => ({
            ...l,
            key: this.db.one<{ key: string }>(
              "SELECT key FROM shares WHERE id=?",
              l.id,
            )!.key,
          }));
        const now = Date.now();
        const today = localDate(now, file.host.profile.zone),
          week = today.subtract({ days: today.dayOfWeek - 1 });
        const capacity = (period: typeof today, days: number) => {
          const a = midnight(period, file.host.profile.zone),
            b = midnight(period.add({ days }), file.host.profile.zone);
          return this.db.one<{ count: number; minutes: number }>(
            "SELECT count(*) count,coalesce(sum(minutes),0) minutes FROM (SELECT booking,max(duration) minutes FROM holds WHERE start>=? AND start<? GROUP BY booking)",
            a,
            b,
          );
        };
        const limits = file.host.schedule.limits;
        const usage = {
          day: limits.dayCount || limits.dayMinutes ? capacity(today, 1) : null,
          week:
            limits.weekCount || limits.weekMinutes ? capacity(week, 7) : null,
        };
        return json({
          usage,
          quarantine: Boolean(
            this.db.one(
              "SELECT 1 FROM sqlite_master WHERE name='restore_quarantine'",
            ),
          ),
          revision,
          focusRevision: this.db.focusRevision(),
          host: file.host,
          links,
          health,
          csrf: s.csrf,
          agenda: overviewAgenda(this.db, now, file.host.profile.zone),
          upcoming: this.db.rows(
            "SELECT id,start,duration,state,snapshot FROM bookings WHERE start>=? AND state IN ('confirmed','pending','needs_review') ORDER BY start,id LIMIT 8",
            Date.now(),
          ),
          recoveryCount: this.db.one<{ count: number }>(
            "SELECT count(*) count FROM ops WHERE phase NOT IN ('done','failed')",
          )!.count,
          recovery: this.db.rows(
            "SELECT id,kind,phase,attempt,due FROM ops WHERE phase NOT IN ('done','failed') ORDER BY due LIMIT 30",
          ),
          mail: {
            address: this.connections.mailGrant()?.email,
            health: this.connections.mailGrant()?.health ?? "disconnected",
            actionable: actionableConfirmations(this.db),
          },
          synthetic: this.connections.synthetic,
        });
      }
      if (get && p === "/admin/statistics")
        return json(
          await tools.get_link_statistics.call(
            Object.fromEntries(url.searchParams),
          ),
        );
      if (get && p === "/admin/recovery-directory") {
        check(
          this.db.one(
            "SELECT 1 FROM sqlite_master WHERE name='restore_quarantine'",
          ),
          "restore_required",
          409,
        );
        const offset = z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(url.searchParams.get("offset") ?? 0);
        return json(
          this.db.rows(
            "SELECT b.id,b.event,b.state,b.destination,d.account,d.calendar FROM bookings b LEFT JOIN destinations d ON b.destination=d.id ORDER BY b.rowid LIMIT 100 OFFSET ?",
            offset,
          ),
        );
      }
      if (get && p === "/admin/export") return json(file);
      if (get && p === "/admin/tokens") {
        const before = z.coerce
          .number()
          .int()
          .positive()
          .safe()
          .parse(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
        const limit = z.coerce
          .number()
          .int()
          .min(1)
          .max(100)
          .parse(url.searchParams.get("limit") ?? 100);
        return json(
          this.db.rows(
            "SELECT rowid AS position,id,name,scopes,used,expires,created,revoked FROM tokens WHERE rowid<? ORDER BY rowid DESC LIMIT ?",
            before,
            limit,
          ),
        );
      }
      if (get && p === "/admin/activity") {
        const offset = z.coerce
            .number()
            .int()
            .min(0)
            .max(100000)
            .parse(url.searchParams.get("offset") ?? 0),
          actor = url.searchParams.get("actor"),
          action = url.searchParams.get("action"),
          outcome = url.searchParams.get("outcome");
        return json(
          this.db.rows(
            "SELECT * FROM audit WHERE (? IS NULL OR actor=?) AND (? IS NULL OR action=?) AND (? IS NULL OR outcome=?) AND at>=? ORDER BY id DESC LIMIT 40 OFFSET ?",
            actor,
            actor,
            action,
            action,
            outcome,
            outcome,
            Number(url.searchParams.get("from") || 0),
            offset,
          ),
        );
      }
      check(!get, "not_found", 404);
      const v = await body();
      validate();
      if (p.startsWith("/admin/archive/")) {
        await this.arm(Date.now() + 3600000);
        return json(
          await archivePart(
            this.db,
            this.env.CREDENTIAL_KEY,
            p.slice("/admin/archive/".length),
            v,
            validate,
          ),
        );
      }
      if (p === "/admin/focus/upcoming") {
        const q = z
          .strictObject({
            limit: z.number().int().min(1).max(50).default(20),
            offset: z.number().int().min(0).max(100000).default(0),
          })
          .parse(v);
        return json(this.focus.upcoming(q.limit, q.offset));
      }
      if (p.startsWith("/admin/tools/")) {
        const t = tools[p.slice("/admin/tools/".length)];
        check(t, "not_found", 404);
        if (!t.scope.endsWith(":read") || (v && v.refresh)) this.db.writable();
        return json(await t.call(v));
      }
      if (!["/admin/logout", "/admin/backup"].includes(p)) this.db.writable();
      if (p === "/admin/logout") {
        this.db.run("DELETE FROM sessions WHERE hash=?", s.hash);
        return json({ ok: true }, 200, {
          "Set-Cookie":
            cookieName("owner") +
            "=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax",
        });
      }
      if (p === "/admin/config") {
        const q = z
          .strictObject({
            revision: z.number().int(),
            dry: z.boolean(),
            file: z.unknown(),
            meetingTransitions: z.array(z.uuid()).max(128).optional(),
          })
          .parse(v);
        return json(
          this.db.save(
            q.file,
            q.revision,
            "owner",
            "file_apply",
            q.dry,
            undefined,
            q.meetingTransitions,
          ),
        );
      }
      if (p === "/admin/weekly") {
        const q = z
          .strictObject({
            revision: z.number().int().positive(),
            request: z.uuid(),
            host: week.optional(),
            links: z
              .array(z.strictObject({ id: z.uuid(), weekly: week.nullable() }))
              .max(128),
          })
          .parse(v);
        check(
          new Set(q.links.map((link) => link.id)).size === q.links.length,
          "duplicate_link",
        );
        const fingerprint = await digest(canonical(["weekly_hours", q]));
        return json(
          this.db.tx(() => {
            validate();
            const previous = this.db.one<{
              actor: string;
              fingerprint: string;
              result: string;
            }>("SELECT * FROM requests WHERE id=?", q.request);
            if (previous) {
              check(
                previous.actor === "owner" &&
                  previous.fingerprint === fingerprint,
                "request_conflict",
                409,
              );
              return JSON.parse(previous.result);
            }
            const { file } = this.db.config();
            if (q.host) file.host.schedule.weekly = q.host;
            for (const change of q.links) {
              const link = file.links.find((row) => row.id === change.id);
              check(link, "unknown_link", 404);
              link.config.schedule.weekly = change.weekly;
            }
            const result = this.db.save(
              file,
              q.revision,
              "owner",
              "weekly_hours",
              false,
              {
                resource: "configuration",
                correlation: q.request,
              },
            );
            this.db.run(
              "INSERT INTO requests VALUES(?,?,?,?)",
              q.request,
              "owner",
              fingerprint,
              JSON.stringify(result),
            );
            return result;
          }),
        );
      }
      if (p === "/admin/token") {
        const q = tokenInput.parse(v),
          secret = random(),
          hash = await digest(secret),
          id = crypto.randomUUID();
        this.db.tx(() => {
          validate();
          if (q.replace) {
            check(
              this.db.one(
                "SELECT 1 FROM tokens WHERE id=? AND revoked=0",
                q.replace,
              ),
              "unknown_token",
              404,
            );
            this.db.run("UPDATE tokens SET revoked=1 WHERE id=?", q.replace);
            this.db.audit("owner", "revoke_token", q.replace, "success", id);
          }
          this.db.run(
            "INSERT INTO tokens(id,name,hash,scopes,expires,created) VALUES(?,?,?,?,?,?)",
            id,
            q.name,
            hash,
            JSON.stringify([...new Set(q.scopes)]),
            Date.now() + q.days * day,
            Date.now(),
          );
          this.db.audit(
            "owner",
            q.replace ? "rotate_token" : "issue_token",
            id,
            "success",
            id,
          );
        });
        return json({ id, secret });
      }
      if (p === "/admin/revoke") {
        const id = z.uuid().parse(v.id);
        this.db.tx(() => {
          const changed = this.db.one(
            "UPDATE tokens SET revoked=1 WHERE id=? AND revoked=0 AND expires>? RETURNING id",
            id,
            Date.now(),
          );
          if (changed)
            this.db.audit("owner", "revoke_token", id, "success", id);
        });
        return json({ ok: true });
      }
      if (p === "/admin/email/connect" || p === "/admin/email/disconnect") {
        const q = z.strictObject({ revision: z.number().int() }).parse(v);
        check(q.revision === this.db.config().revision, "stale_revision", 409);
        if (p.endsWith("/connect"))
          return json(await this.connections.start(s.hash, false, true));
        this.db.tx(() => {
          validate();
          this.connections.removeMail();
          this.db.run("UPDATE config SET revision=revision+1");
          this.db.audit("owner", "disconnect_email", "google");
        });
        return json({ ok: true });
      }
      if (p === "/admin/email/test") {
        const q = z
          .strictObject({
            lang: z.enum(["en", "it"]),
            request: z.uuid(),
            link: z.uuid().optional(),
            revision: z.number().int(),
          })
          .parse(v);
        return json(
          await this.notifications.test(
            q.lang,
            q.link,
            q.revision,
            q.request,
            validate,
          ),
        );
      }
      if (p === "/admin/email/resend") {
        const q = z
          .strictObject({
            id: z.uuid(),
            revision: z.number().int(),
            request: z.uuid(),
            ack: z.boolean(),
          })
          .parse(v);
        return json(
          await this.notifications.resend(
            q.id,
            q.revision,
            q.request,
            q.ack,
            validate,
          ),
        );
      }
      if (p === "/admin/google") {
        return json(
          await this.connections.start(s.hash, z.boolean().parse(v.write)),
        );
      }
      if (p === "/admin/icloud") {
        const q = z
          .strictObject({
            login: z.email().max(254),
            password: z.string().min(1).max(200),
          })
          .parse(v);
        await this.connections.addApple(q.login, q.password, validate);
        return json({ ok: true });
      }
      if (p === "/admin/focus/coverage") {
        const q = z
          .strictObject({ revision: z.number().int().positive() })
          .parse(v);
        return json(
          await this.connections.verifyFocusCoverage(q.revision, validate),
        );
      }
      if (p === "/admin/focus/inspect-moved") {
        const q = z
          .strictObject({
            operationId: z.uuid(),
            version: z.number().int().positive(),
            revision: z.number().int().positive(),
          })
          .parse(v);
        return json(
          await this.focus.inspectMoved(
            q.operationId,
            q.version,
            q.revision,
            validate,
          ),
        );
      }
      if (p === "/admin/focus/reconcile-moved") {
        const q = z
          .strictObject({
            operationId: z.uuid(),
            version: z.number().int().positive(),
            revision: z.number().int().positive(),
            start: z.number().int().nonnegative(),
            request: z.uuid(),
            confirmed: z.literal(true),
          })
          .parse(v);
        return json(
          await this.focus.reconcileMoved(
            q.operationId,
            q.version,
            q.revision,
            q.start,
            q.request,
            validate,
          ),
        );
      }
      if (p === "/admin/focus/reconcile-deleted") {
        const q = z
          .strictObject({
            operationId: z.uuid(),
            version: z.number().int().positive(),
            revision: z.number().int().positive(),
            request: z.uuid(),
            confirmed: z.literal(true),
          })
          .parse(v);
        return json(
          await this.focus.reconcileDeleted(
            q.operationId,
            q.version,
            q.revision,
            q.request,
            validate,
          ),
        );
      }
      if (p === "/admin/focus/icloud") {
        const q = z
          .strictObject({
            id: z.string().min(1).max(500),
            revision: z.number().int().positive(),
            request: z.uuid(),
            confirmed: z.literal(true),
          })
          .parse(v);
        this.db.budget("focus-authorization", 3, 60000);
        return json(
          await this.connections.authorizeIcloudFocus(
            q.id,
            q.revision,
            q.request,
            validate,
          ),
        );
      }
      if (p === "/admin/discover") {
        this.db.budget("discovery", 3, 60000);
        await this.connections.discover(
          z.enum(["google", "icloud"]).parse(v.provider),
          validate,
        );
        return json({ ok: true });
      }
      if (p === "/admin/disconnect") {
        this.connections.disconnect(
          z.enum(["google", "icloud"]).parse(v.provider),
          z.number().int().parse(v.revision),
        );
        return json({ ok: true });
      }
      if (p === "/admin/reconcile") {
        await this.ledger.reconcile(z.uuid().parse(v.id));
        return json({ ok: true });
      }
      if (p === "/admin/repair") {
        const b = this.ledger.booking(z.uuid().parse(v.id));
        check(b, "not_found", 404);
        return json(
          await this.ledger.submit(
            mutation.parse({
              kind: "repair",
              booking: b.id,
              link: b.link,
              revision: 1,
              version: v.version,
              request: v.request,
              confirmed: v.confirmed,
            }),
            "owner",
            "",
            validate,
          ),
        );
      }
      if (p === "/admin/redact") {
        this.ledger.redact(z.uuid().parse(v.id), "owner");
        return json({ ok: true });
      }
      if (p === "/admin/backup" || p === "/admin/restore")
        return json(await backupOperation(this.db, this.env, p, v, validate));
      if (p === "/admin/fixture/focus-move" && this.connections.synthetic) {
        const q = z
          .strictObject({ id: z.uuid(), start: z.number().int().nonnegative() })
          .parse(v);
        this.db.writable();
        const block = this.focus.block(q.id);
        check(block?.state === "confirmed", "unknown_focus", 404);
        const stored = this.db.one<{ id: string; body: string }>(
          "SELECT id,body FROM fixture_focus_events WHERE json_extract(body,'$.block')=?",
          q.id,
        );
        check(stored, "unknown_focus", 404);
        const body = JSON.parse(stored.body) as { start: number; etag: string };
        body.start = q.start;
        body.etag = '"' + crypto.randomUUID() + '"';
        this.db.tx(() => {
          validate();
          this.db.run(
            "UPDATE fixture_focus_events SET body=? WHERE id=?",
            JSON.stringify(body),
            stored.id,
          );
        });
        return json({ ok: true });
      }
      if (p === "/admin/fixture" && this.connections.synthetic) {
        const provider = z
          .enum(["google", "icloud"])
          .default("google")
          .parse(v.provider);
        check(!this.connections.row(provider), "account_conflict", 409);
        await this.connections.connect(
          provider,
          "fixture",
          { write: provider === "google" },
          [
            {
              id: "fixture",
              label: "Demo calendar",
              owner: provider === "google",
            },
          ],
          0,
          validate,
        );
        return json({ ok: true });
      }
      throw new Fault("not_found", 404);
    }
    if (p === "/draft" && !get) {
      try {
        const { s } = await this.session(req, "draft", false);
        return json({ csrf: s.csrf });
      } catch (e) {
        if (!(e instanceof Fault) || e.status !== 401) throw e;
      }
      const q = await this.issue("draft", crypto.randomUUID());
      return json({ csrf: q.csrf }, 200, { "Set-Cookie": q.cookie });
    }
    if (p === "/manage/exchange" && !get) {
      const token = z
          .string()
          .regex(/^[\w-]{43}$/)
          .parse((await body()).secret),
        hash = await digest(token);
      const b = this.db.one<Booking>(
        "SELECT * FROM bookings WHERE manage=? AND state IN ('confirmed','needs_review')",
        hash,
      );
      check(
        b && b.start + b.duration * 60000 + 7 * day > Date.now(),
        "unauthorized",
        401,
      );
      const q = await this.issue(
        "manage",
        b.id,
        "",
        b.start + b.duration * 60000 + 7 * day,
      );
      return json({ csrf: q.csrf, booking: b.id }, 200, {
        "Set-Cookie": q.cookie,
      });
    }
    if (p === "/status" || p.startsWith("/manage/")) {
      const draft = p === "/status",
        kind = draft ? "draft" : "manage";
      const { s, validate } = await this.session(req, kind, !get);
      const expectedBooking = url.searchParams.get("booking");
      if (!draft && expectedBooking)
        check(s.subject === expectedBooking, "management_session_changed", 409);
      const attempt = url.searchParams.get("attempt");
      const candidates = draft
        ? attempt
          ? this.db.rows<Booking>(
              "SELECT b.* FROM bookings b JOIN ops o ON b.id=o.booking WHERE b.status=? AND o.id=? AND o.kind='create'",
              s.hash,
              attempt,
            )
          : this.db.rows<Booking>(
              "SELECT * FROM bookings WHERE status=? LIMIT 2",
              s.hash,
            )
        : [];
      check(
        !draft || (attempt ? candidates.length === 1 : candidates.length <= 1),
        "status_unavailable",
        404,
      );
      const b = draft ? candidates[0] : this.ledger.booking(s.subject);
      if (draft && !b && get) return json({ state: "draft", csrf: s.csrf });
      if (b?.state === "cancelled" && !draft && get && p === "/manage/status")
        return json({
          state: "cancelled",
          csrf: s.csrf,
          revision: this.db.config().bookingRevision,
        });
      check(
        b &&
          (draft ||
            (b.state === "cancelled" && !get && p === "/manage/mutate") ||
            (b.manage && b.start + b.duration * 60000 + 7 * day > Date.now())),
        "unauthorized",
        401,
      );
      if (get && (p === "/status" || p === "/manage/status"))
        return json({
          ...(await this.ledger.view(b, true)),
          csrf: s.csrf,
          revision: this.db.config().bookingRevision,
        });
      if (!draft && get && p === "/manage/slots")
        return json(await this.range(b.link, url, b.id));
      if (!draft && !get && p === "/manage/mutate") {
        const q = mutation.parse(await body());
        check(
          q.booking === b.id &&
            q.link === b.link &&
            ["cancel", "move"].includes(q.kind),
          "forbidden",
          403,
        );
        if (b.state === "cancelled")
          check(
            q.kind === "cancel" &&
              this.ledger.operation(q.request)?.booking === b.id,
            "unauthorized",
            401,
          );
        const result = await this.ledger.submit(
          q,
          "guest:" + b.id,
          "",
          validate,
          await this.ownerPresent(req),
        );
        return guestOperation(result, this.ledger.booking(b.id)!.state);
      }
      throw new Fault("not_found", 404);
    }
    const match = /^\/(invites|card)\/([\w-]{43})(?:\/(slots|book))?$/.exec(p);
    const fallbackCard = () =>
      new Response(null, {
        status: 302,
        headers: { ...baseHeaders, Location: url.origin + "/project.png" },
      });
    if (!match && get && p.startsWith("/card/")) return fallbackCard();
    check(
      match && (match[1] === "invites" || (get && !match[3])),
      "not_found",
      404,
    );
    const l = this.db.one<{ id: string }>(
      "SELECT id FROM shares WHERE key=?",
      match[2],
    );
    if (!l && get && match[1] === "card") return fallbackCard();
    check(l, "unavailable", 404);
    const { file, bookingRevision, revision } = this.db.config(),
      link = file.links.find((x) => x.id === l.id)?.config;
    if (!link?.enabled && get && match[1] === "card") return fallbackCard();
    check(
      link &&
        (link.enabled ||
          (!get && match[1] === "invites" && match[3] === "book")),
      "unavailable",
      404,
    );
    const lang = locale
        .catch(link.shareLocale)
        .parse(url.searchParams.get("lang")),
      text = translate(link, lang);
    if (match[1] === "card" && get) {
      const supplied = url.searchParams.get("v");
      const version = Number(supplied);
      if (
        !link.preview ||
        supplied !== String(version) ||
        !Number.isSafeInteger(version) ||
        version < bookingRevision ||
        version > revision
      )
        return Response.redirect(url.origin + "/project.png", 302);
      const cacheKey = [l.id, bookingRevision, lang].join(":");
      let bytes = this.cards.get(cacheKey);
      if (!bytes) {
        try {
          bytes = linkCard(link, lang, file.host.profile.name);
        } catch {
          return Response.redirect(url.origin + "/project.png", 302);
        }
        if (this.cards.size >= 16)
          this.cards.delete(this.cards.keys().next().value!);
        this.cards.set(cacheKey, bytes);
      }
      return new Response(bytes, {
        headers: { ...baseHeaders, "Content-Type": "image/png" },
      });
    }
    if (get && !match[3])
      return json({
        id: l.id,
        canonical: url.origin + invitationPath(match[2], link.slug, lang),
        revision: bookingRevision,
        lang,
        host: file.host.profile.name,
        theme: link.theme.preset,
        title: text.title,
        welcome: text.welcome,
        description: text.description,
        duration: link.duration,
        note: link.note,
        meeting: publicMeeting(link.meeting),
        preview: link.preview,
        socialTitle: text.socialTitle || text.title,
        socialDescription: text.socialDescription || text.description,
        alt: text.imageAlt || text.title,
        image:
          url.origin +
          "/card/" +
          match[2] +
          "?lang=" +
          lang +
          "&v=" +
          bookingRevision,
        siteKey: this.connections.synthetic
          ? null
          : this.env.TURNSTILE_SITE_KEY,
        paused: file.host.paused,
        horizon: link.horizon,
        statistics: this.db.measurementGeneration(l.id),
      });
    if (get && match[3] === "slots") return json(await this.range(l.id, url));
    if (!get && match[3] === "book") {
      const { s, validate } = await this.session(req, "draft", true),
        v = await body(),
        { challenge, ...input } = v,
        m = mutation.parse(input);
      check(m.kind === "create" && m.link === l.id, "invalid_request");
      const intent = await digest(canonical([s.hash, m]));
      const ownerVisit = await this.ownerPresent(req);
      const active = this.pendingCreates.get(m.request);
      if (active) {
        check(active.intent === intent, "request_conflict", 409);
        const result = await active.result;
        validate();
        return guestOperation(result);
      }
      const replay = this.ledger.operation(m.request);
      check(link.enabled || replay, "unavailable", 404);
      if (replay || this.connections.synthetic)
        return guestOperation(
          await this.ledger.submit(m, s.hash, s.hash, validate, ownerVisit),
        );
      const result = this.verifyAndCreate(
        m,
        s.hash,
        intent,
        challenge,
        url.hostname,
        validate,
        ownerVisit,
      );
      this.pendingCreates.set(m.request, { intent, result });
      try {
        return guestOperation(await result);
      } finally {
        this.pendingCreates.delete(m.request);
      }
    }
    throw new Fault("not_found", 404);
  }
  private async verifyAndCreate(
    m: z.infer<typeof mutation>,
    actor: string,
    intent: string,
    challenge: unknown,
    hostname: string,
    validate: () => void,
    ownerVisit: boolean,
  ) {
    check(
      this.env.TURNSTILE_SECRET &&
        typeof challenge === "string" &&
        challenge.length > 0 &&
        challenge.length <= 2048,
      "challenge_required",
      403,
    );
    const proof = await digest(challenge);
    const expiry = Date.now() + 300000;
    await this.arm(expiry);
    // Persist only opaque digests and the Siteverify retry key. Timestamps follow the token's five-minute lifetime.
    const verification = this.db.tx(() => {
      validate();
      this.db.writable();
      this.db.run(
        "INSERT INTO challenge_claims VALUES(?,?,?,?) ON CONFLICT(proof) DO NOTHING",
        proof,
        intent,
        crypto.randomUUID(),
        expiry,
      );
      const claim = this.db.one<{
        intent: string;
        verification: string;
        expires: number;
      }>(
        "SELECT intent,verification,expires FROM challenge_claims WHERE proof=?",
        proof,
      )!;
      check(
        claim.intent === intent && claim.expires > Date.now(),
        "challenge_failed",
        403,
      );
      return claim.verification;
    });
    const resp = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({
          secret: this.env.TURNSTILE_SECRET,
          response: challenge,
          idempotency_key: verification,
        }),
        signal: AbortSignal.timeout(6000),
      },
    );
    check(resp.ok, "temporarily_unavailable", 503);
    const responseText = await bounded(resp, 8192).catch(() => {
      throw new Fault("temporarily_unavailable", 503);
    });
    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Fault("temporarily_unavailable", 503);
    }
    const result = z
      .object({
        success: z.boolean(),
        hostname: z.string().optional(),
        action: z.string().optional(),
        "error-codes": z.array(z.string()).optional(),
      })
      .safeParse(payload);
    check(result.success, "temporarily_unavailable", 503);
    const verified = result.data;
    const upstreamErrors = [
      "internal-error",
      "missing-input-secret",
      "invalid-input-secret",
      "bad-request",
    ];
    check(
      !verified["error-codes"]?.some((code) => upstreamErrors.includes(code)),
      "temporarily_unavailable",
      503,
    );
    check(
      verified.success === true &&
        verified.hostname === hostname &&
        verified.action === "book",
      "challenge_failed",
      403,
    );
    return this.ledger.submit(m, actor, actor, validate, ownerVisit);
  }
  range(id: string, url: URL, moving?: string) {
    const tz = zone.parse(url.searchParams.get("zone") ?? "UTC");
    const from = Temporal.PlainDate.from(
      z.iso
        .date()
        .parse(
          url.searchParams.get("date") ?? localDate(Date.now(), tz).toString(),
        ),
    );
    check(
      Math.abs(midnight(from, tz) - Date.now()) <= 92 * day,
      "invalid_range",
    );
    const range: [number, number] = [
      midnight(from, tz),
      midnight(from.add({ days: 7 }), tz),
    ];
    return this.ledger.available(id, range, moving).catch((error: unknown) => {
      if (
        error instanceof Fault &&
        ["paused", "stale_revision", "availability_busy"].includes(error.code)
      )
        throw error;
      // Provider status and payload limits describe upstream coverage.
      throw new Fault("unavailable", 503);
    });
  }
}
