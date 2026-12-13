import { DurableObject } from "cloudflare:workers";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import {
  fileSchema,
  invitationPath,
  localDate,
  translate,
  zone,
  locale,
} from "../domain/config";
import { midnight } from "../domain/availability";
import { card } from "../brand/card";
import { catalog, scopes, type Actor } from "../mcp/tools";
import { mcp } from "../mcp/transport";
import { Store, type SQL } from "./db";
import {
  bounded,
  check,
  digest,
  Fault,
  random,
  verifyPassword,
} from "./security";
import { backupOperation } from "./backup";
import { Connections } from "./connections";
import { Ledger, mutation, type Booking, type Op } from "./bookings";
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
  loginBusy = false;
  cards = new Map<string, Uint8Array<ArrayBuffer>>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = new Store(ctx.storage.sql as unknown as SQL, (fn) =>
      ctx.storage.transactionSync(fn),
    );
    this.db.migrate();
    this.connections = new Connections(this.db, env);
    this.ledger = new Ledger(
      this.db,
      env.CAPABILITY_KEY,
      env.PUBLIC_ORIGIN,
      (d) => this.connections.provider(d),
      (due) => this.arm(due),
    );
    ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null)
        await ctx.storage.setAlarm(Date.now() + 60000);
    });
  }
  async arm(due: number) {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > due) await this.ctx.storage.setAlarm(due);
  }
  async alarm() {
    const now = Date.now();
    for (const row of this.db.rows<Op>(
      "SELECT * FROM ops WHERE phase IN ('prepared','intent') AND due<=? ORDER BY due LIMIT 5",
      now,
    ))
      await this.ledger.execute(row.id);
    for (const c of this.db.rows<{ booking: string }>(
      "SELECT booking FROM conference WHERE state='pending' AND due<=? ORDER BY due LIMIT 4",
      now,
    ))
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
    const cutoff = now - this.db.config().file.host.profile.retentionDays * day;
    for (const b of this.db.rows<{ id: string }>(
      "SELECT id FROM bookings WHERE guest<>'{}' AND COALESCE(ended,start+duration*60000)<? AND state IN ('confirmed','cancelled','failed') AND id NOT IN(SELECT booking FROM ops WHERE phase NOT IN ('done','failed')) LIMIT 25",
      cutoff,
    ))
      this.ledger.redact(b.id, "system");
    const next = this.db.one<{ due: number }>(
      "SELECT min(due) due FROM (SELECT due FROM ops WHERE phase IN ('prepared','intent') UNION ALL SELECT due FROM conference WHERE state='pending')",
    )?.due;
    await this.arm(
      Math.max(Date.now() + 1000, Math.min(next || Infinity, Date.now() + day)),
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
  async session(req: Request, kind: string, unsafe: boolean) {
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
    if (s.idle < Date.now() + day - 3600000)
      this.db.run(
        "UPDATE sessions SET idle=min(expires,?) WHERE hash=?",
        Date.now() + day,
        hash,
      );
    return { s, validate };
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
          /provider|busy|calendar|grant|destination|recurrence|unavailable|keyring|setup_required|key_unavailable/.test(
            e.code,
          )
            ? "unavailable"
            : e.code;
        return json({ error: code }, e.status);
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
    this.db.budget("host", 600, 60000);
    this.db.budget("visitor:" + ip, 150, 60000);
    if (isMcp) {
      const authorization = req.headers.get("Authorization") ?? "";
      check(/^Bearer [\w-]{43}$/.test(authorization), "unauthorized", 401);
      const hash = await digest(authorization.slice(7));
      const token = () => {
        const t = this.db.one<Token>(
          "SELECT id,scopes,expires,revoked FROM tokens WHERE hash=?",
          hash,
        );
        check(t && !t.revoked && t.expires > Date.now(), "unauthorized", 401);
        return t;
      };
      const current = token();
      this.db.budget("token:" + current.id, 60, 60000);
      const actor: Actor = {
        id: current.id,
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
      return mcp(
        req,
        catalog(this.db, this.connections, this.ledger, actor, url.origin),
        JSON.parse(current.scopes),
      );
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
        return JSON.parse(
          await bounded(req, p === "/admin/restore" ? 5 * 1024 * 1024 : 131072),
        );
      } catch (e) {
        if (e instanceof Fault) throw e;
        throw new Fault("invalid_json");
      }
    };
    if (p === "/login" && !get) {
      this.db.budget("login-host", 20, 60000);
      this.db.budget("login-" + ip, 5, 60000);
      check(!this.loginBusy, "rate_limited", 429);
      const { password } = z
        .strictObject({ password: z.string().max(256) })
        .parse(await body());
      this.loginBusy = true;
      try {
        check(
          await verifyPassword(this.env.OWNER_VERIFIER, password),
          "unauthorized",
          401,
        );
      } finally {
        this.loginBusy = false;
      }
      const s = await this.issue(
        "owner",
        "owner",
        await digest(this.env.OWNER_VERIFIER!),
      );
      return json({ csrf: s.csrf }, 200, { "Set-Cookie": s.cookie });
    }
    if (p === "/google/callback" && get) {
      const { s, validate } = await this.session(req, "owner", false);
      await this.connections.exchange(
        url.searchParams.get("state") ?? "",
        url.searchParams.get("code") ?? "",
        s.hash,
        validate,
      );
      return new Response(null, {
        status: 303,
        headers: { ...baseHeaders, Location: "/admin?tab=Calendars" },
      });
    }
    if (p.startsWith("/admin/")) {
      const { s, validate } = await this.session(req, "owner", !get);
      const { file, revision } = this.db.config();
      const tools = catalog(
        this.db,
        this.connections,
        this.ledger,
        { id: "owner", allow: validate },
        url.origin,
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
        const today = localDate(Date.now(), file.host.profile.zone),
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
          host: file.host,
          links,
          health,
          csrf: s.csrf,
          upcoming: this.db.rows(
            "SELECT id,start,duration,state,snapshot FROM bookings WHERE start>=? ORDER BY start LIMIT 8",
            Date.now(),
          ),
          recovery: this.db.rows(
            "SELECT id,kind,phase,attempt,due FROM ops WHERE phase NOT IN ('done','failed') ORDER BY due LIMIT 30",
          ),
          synthetic: this.connections.synthetic,
        });
      }
      if (get && p === "/admin/export") return json(file);
      if (get && p === "/admin/tokens")
        return json(
          this.db.rows(
            "SELECT id,name,scopes,used,expires,created,revoked FROM tokens ORDER BY rowid DESC LIMIT 100",
          ),
        );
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
      if (!["/admin/logout", "/admin/backup"].includes(p)) this.db.writable();
      if (p.startsWith("/admin/tools/")) {
        const t = tools[p.slice("/admin/tools/".length)];
        check(t, "not_found", 404);
        return json(await t.call(v));
      }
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
            file: fileSchema,
          })
          .parse(v);
        return json(
          this.db.save(q.file, q.revision, "owner", "file_apply", q.dry),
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
          );
        });
        return json({ id, secret });
      }
      if (p === "/admin/revoke") {
        const id = z.uuid().parse(v.id);
        this.db.tx(() => {
          this.db.run("UPDATE tokens SET revoked=1 WHERE id=?", id);
          this.db.audit("owner", "revoke_token", id);
        });
        return json({ ok: true });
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
      return json({ csrf: q.csrf }, 200, { "Set-Cookie": q.cookie });
    }
    if (p === "/status" || p.startsWith("/manage/")) {
      const draft = p === "/status",
        kind = draft ? "draft" : "manage";
      const { s, validate } = await this.session(req, kind, !get);
      const b = draft
        ? this.db.one<Booking>(
            "SELECT * FROM bookings WHERE status=? ORDER BY rowid DESC LIMIT 1",
            s.hash,
          )
        : this.ledger.booking(s.subject);
      if (draft && !b && get) return json({ state: "draft", csrf: s.csrf });
      if (b?.state === "cancelled" && !draft && get && p === "/manage/status")
        return json({ state: "cancelled", csrf: s.csrf });
      check(
        b &&
          (draft ||
            (b.manage && b.start + b.duration * 60000 + 7 * day > Date.now())),
        "unauthorized",
        401,
      );
      if (get && (p === "/status" || p === "/manage/status"))
        return json({
          ...(await this.ledger.view(b, true)),
          csrf: s.csrf,
          revision: this.db.config().revision,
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
        const result = await this.ledger.submit(
          q,
          "guest:" + b.id,
          "",
          validate,
        );
        return json({ ...result, state: this.ledger.booking(b.id)!.state });
      }
      throw new Fault("not_found", 404);
    }
    const match = /^\/(invites|card)\/([\w-]{43})(?:\/(slots|book))?$/.exec(p);
    check(match, "not_found", 404);
    const l = this.db.one<{ id: string }>(
      "SELECT id FROM shares WHERE key=?",
      match[2],
    );
    check(l, "unavailable", 404);
    const { file, revision } = this.db.config(),
      link = file.links.find((x) => x.id === l.id)?.config;
    check(link?.enabled, "unavailable", 404);
    const lang = locale
        .catch(link.shareLocale)
        .parse(url.searchParams.get("lang")),
      text = translate(link, lang);
    if (match[1] === "card" && get) {
      if (!link.preview || url.searchParams.get("v") !== String(revision))
        return Response.redirect(url.origin + "/project.png", 302);
      const cacheKey = [l.id, revision, lang].join(":");
      let bytes = this.cards.get(cacheKey);
      if (!bytes) {
        try {
          bytes = card(
            text.socialTitle || text.title,
            file.host.profile.name,
            link.duration,
            link.theme.preset,
            text.image === "horizon",
          );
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
        revision,
        lang,
        host: file.host.profile.name,
        theme: link.theme.preset,
        title: text.title,
        welcome: text.welcome,
        description: text.description,
        duration: link.duration,
        note: link.note,
        preview: link.preview,
        socialTitle: text.socialTitle || text.title,
        socialDescription: text.socialDescription || text.description,
        alt: text.imageAlt || text.title,
        image:
          url.origin + "/card/" + match[2] + "?lang=" + lang + "&v=" + revision,
        siteKey: this.connections.synthetic
          ? null
          : this.env.TURNSTILE_SITE_KEY,
        paused: file.host.paused,
        horizon: link.horizon,
      });
    if (get && match[3] === "slots") return json(await this.range(l.id, url));
    if (!get && match[3] === "book") {
      const { s, validate } = await this.session(req, "draft", true),
        v = await body(),
        { challenge, ...input } = v,
        m = mutation.parse(input);
      check(m.kind === "create" && m.link === l.id, "invalid_request");
      if (!this.ledger.operation(m.request) && !this.connections.synthetic) {
        check(
          this.env.TURNSTILE_SECRET &&
            typeof challenge === "string" &&
            challenge.length <= 2048,
          "challenge_required",
          403,
        );
        const resp = await fetch(
          "https://challenges.cloudflare.com/turnstile/v0/siteverify",
          {
            method: "POST",
            body: new URLSearchParams({
              secret: this.env.TURNSTILE_SECRET,
              response: challenge,
            }),
            signal: AbortSignal.timeout(6000),
          },
        );
        const proof = JSON.parse(await bounded(resp, 8192)) as {
          success: boolean;
          hostname: string;
          action: string;
        };
        check(
          proof.success &&
            proof.hostname === url.hostname &&
            proof.action === "book",
          "challenge_failed",
          403,
        );
      }
      const result = await this.ledger.submit(m, s.hash, s.hash, validate);
      if (result.phase === "failed")
        return json({ error: "booking_unavailable", ...result }, 409);
      return json(result, result.phase === "done" ? 201 : 202);
    }
    throw new Fault("not_found", 404);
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
    return this.ledger.available(
      id,
      [midnight(from, tz), midnight(from.add({ days: 7 }), tz)],
      moving,
    );
  }
}
