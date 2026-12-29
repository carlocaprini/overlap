import { deliveryStatus } from "../runtime/confirmation-store";
import { hostEmail } from "../domain/email";
import {
  inPersonMeeting,
  meetingUrl,
  meetingSettings,
} from "../domain/meeting";
import { z } from "zod";
import {
  calendars,
  invitationPath,
  defaultLink,
  hostSchema,
  linkSchema,
  locale,
  mergePatch,
  profile,
  schedule,
  translate,
  type Config,
} from "../domain/config";
import { linkCard } from "../brand/card";
import { base64, canonical, check, digest } from "../runtime/security";
import type { Store } from "../runtime/db";
import type { Connections } from "../runtime/connections";
import { period, statistics } from "../runtime/statistics";
import { bookingContact, type Booking, type Ledger } from "../runtime/bookings";
import {
  FocusLedger,
  focusCreate,
  focusMove,
  focusCancel,
} from "../runtime/focus";
import { type Scope } from "../domain/scopes";
export { scopes, type Scope } from "../domain/scopes";

export interface Actor {
  id: string;
  allow: (scope: Scope) => void;
  has?: (scope: Scope) => boolean;
  canReadLinks: () => boolean;
}
interface Tool {
  scope: Scope;
  alternativeScopes?: Scope[];
  description: string;
  schema: z.ZodType;
  annotations: ToolAnnotations;
  call: (input: unknown) => Promise<unknown>;
}
type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};
const readOnly: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
// Exact request replay is protected, but a new request can repeat a mutation.
const change: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};
const create: ToolAnnotations = { ...change, destructiveHint: false };
// Availability and health refresh can contact providers and update connection state.
const providerRead: ToolAnnotations = {
  ...change,
  openWorldHint: true,
};
const cancellation: ToolAnnotations = { ...change, openWorldHint: true };
const uuid = z.uuid(),
  revision = z.number().int().positive(),
  base = { revision, request: uuid },
  id = { id: uuid },
  page = {
    offset: z.number().int().min(0).max(100000).default(0),
    limit: z.number().int().min(1).max(50).default(20),
  };
const mutateLink = z
  .strictObject(linkSchema.shape)
  .partial()
  .extend({
    text: z
      .strictObject({
        en: linkSchema.shape.text.shape.en.partial().optional(),
        it: linkSchema.shape.text.shape.it.partial().optional(),
      })
      .optional(),
    eventTitle: linkSchema.shape.eventTitle.unwrap().partial().optional(),
    meeting: z
      .union([
        inPersonMeeting,
        z.strictObject({
          method: z.enum(["google_meet", "custom_url"]).optional(),
          allowGuestOverride: z.boolean().optional(),
          url: meetingUrl.optional(),
        }),
      ])
      .optional(),
    theme: linkSchema.shape.theme.partial().optional(),
    schedule: schedule
      .partial()
      .extend({ limits: schedule.shape.limits.partial().optional() })
      .optional(),
  });
export function catalog(
  db: Store,
  connections: Connections,
  ledger: Ledger,
  actor: Actor,
  origin: string,
  focus = new FocusLedger(db, ledger, async () => {}, connections),
) {
  const tools: Record<string, Tool> = Object.create(null);
  function add<S extends z.ZodRawShape>(
    name: string,
    scope: Scope,
    description: string,
    annotations: ToolAnnotations,
    shape: S,
    fn: (v: z.output<z.ZodObject<S>>) => unknown,
    alternativeScopes: Scope[] = [],
  ) {
    const schema = z.strictObject(shape);
    tools[name] = {
      scope,
      alternativeScopes,
      description,
      annotations,
      schema,
      call: async (raw) => {
        const selected =
          [scope, ...alternativeScopes].find((candidate) =>
            actor.has?.(candidate),
          ) ?? scope;
        actor.allow(selected);
        return fn(schema.parse(raw));
      },
    };
  }
  function link(file: Config, id: string) {
    const l = file.links.find((l) => l.id === id);
    check(l, "unknown_link", 404);
    return l;
  }
  function share(id: string) {
    const row = db.one<{ key: string }>(
      "SELECT key FROM shares WHERE id=?",
      id,
    );
    check(row, "unknown_link", 404);
    const slug = link(db.config().file, id).config.slug;
    return {
      en: origin + invitationPath(row.key, slug, "en"),
      it: origin + invitationPath(row.key, slug, "it"),
    };
  }
  async function edit(
    action: string,
    scope: Scope,
    input: {
      revision: number;
      request: string;
      id?: string;
      acknowledgeMeetingTransition?: boolean;
    },
    apply: (f: Config) => unknown,
  ) {
    function project(result: { data: unknown }) {
      if (scope !== "links:write" || actor.canReadLinks()) return result;
      const link = result.data as {
        id?: string;
        statistics?: boolean;
        config?: Config["links"][number]["config"];
      };
      const pick = (value: object, keys: string[]) =>
        Object.fromEntries(
          keys
            .filter((key) => Object.hasOwn(value, key))
            .map((key) => [key, (value as Record<string, unknown>)[key]]),
        );
      if (!link.config)
        return {
          ...pick(result, ["revision", "changed"]),
          data: pick(link, ["id", "enabled"]),
        };
      const config = link.config;
      const copyKeys = [
        "title",
        "description",
        "welcome",
        "socialTitle",
        "socialDescription",
        "imageAlt",
        "image",
      ];
      const projected = {
        ...pick(config, [
          "slug",
          "enabled",
          "shareLocale",
          "preview",
          "note",
          "duration",
          "step",
          "notice",
          "horizon",
          "before",
          "after",
        ]),
        text: {
          en: pick(config.text.en, copyKeys),
          it: pick(config.text.it, copyKeys),
        },
        ...(config.eventTitle
          ? { eventTitle: pick(config.eventTitle, ["en", "it"]) }
          : {}),
        theme: pick(config.theme, ["version", "preset"]),
        schedule: {
          weekly: config.schedule.weekly,
          overrides: config.schedule.overrides.map((row) =>
            pick(row, ["from", "through", "windows"]),
          ),
          limits: pick(config.schedule.limits, [
            "dayCount",
            "weekCount",
            "dayMinutes",
            "weekMinutes",
          ]),
        },
      };
      return {
        ...pick(result, ["revision", "changed"]),
        data: {
          ...pick(link, ["id", "statistics"]),
          config: {
            ...projected,
            ...(config.meeting
              ? {
                  meeting: {
                    method: config.meeting.method,
                    allowGuestOverride:
                      config.meeting.method === "in_person"
                        ? false
                        : config.meeting.allowGuestOverride,
                  },
                }
              : {}),
          },
        },
      };
    }
    const fp = await digest(canonical([action, input]));
    return db.tx(() => {
      actor.allow(scope);
      const old = db.one<{
        actor: string;
        fingerprint: string;
        result: string;
      }>("SELECT * FROM requests WHERE id=?", input.request);
      if (old) {
        check(
          old.actor === actor.id && old.fingerprint === fp,
          "request_conflict",
          409,
        );
        return project(JSON.parse(old.result));
      }
      const { file } = db.config(),
        data = apply(file);
      const result = project({
        ...db.save(
          file,
          input.revision,
          actor.id,
          action,
          false,
          {
            resource:
              scope === "links:write"
                ? z.object({ id: uuid }).parse(data).id
                : (input.id ?? "configuration"),
            correlation: input.request,
          },
          input.acknowledgeMeetingTransition && input.id ? [input.id] : [],
        ),
        data,
      });
      db.run(
        "INSERT INTO requests VALUES(?,?,?,?)",
        input.request,
        actor.id,
        fp,
        JSON.stringify(result),
      );
      return result;
    });
  }
  add(
    "list_booking_links",
    "links:read",
    "List saved booking links.",
    readOnly,
    page,
    (v) => {
      const { revision, file } = db.config();
      return {
        revision,
        links: file.links.slice(v.offset, v.offset + v.limit),
      };
    },
  );
  add(
    "get_booking_link",
    "links:read",
    "Read complete saved link settings.",
    readOnly,
    id,
    (v) => {
      const { revision, file } = db.config();
      return { revision, ...link(file, v.id), share: share(v.id) };
    },
  );
  add(
    "create_booking_link",
    "links:write",
    "Create a link with explicit settings.",
    create,
    { ...base, config: linkSchema },
    (v) => {
      // The pre-meeting schema fingerprinted the same default without this field.
      const { meeting, ...legacyConfig } = v.config;
      const request =
        meeting.method === "google_meet" && !meeting.allowGuestOverride
          ? { ...v, config: legacyConfig }
          : v;
      return edit("create_link", "links:write", request, (f) => {
        const l = { id: crypto.randomUUID(), config: v.config };
        f.links.push(l);
        return l;
      });
    },
  );
  add(
    "update_booking_link",
    "links:write",
    "Patch link settings. Omitted top-level fields retain their values. Supplying confirmationEmail replaces the entire email policy. To toggle sending and preserve translations, read the current policy with get_booking_link and send it back with enabled changed.",
    change,
    {
      ...base,
      ...id,
      patch: mutateLink,
      acknowledgeMeetingTransition: z.boolean().optional(),
    },
    (v) =>
      edit("edit_link", "links:write", v, (f) => {
        const l = link(f, v.id);
        const merged = mergePatch(l.config, v.patch) as typeof l.config;
        if (
          v.patch.meeting &&
          (l.config.meeting.method === "in_person" ||
            v.patch.meeting.method === "in_person")
        )
          merged.meeting = meetingSettings.parse(v.patch.meeting);
        if (v.patch.confirmationEmail)
          merged.confirmationEmail = v.patch.confirmationEmail;
        if (merged.meeting.method === "google_meet")
          merged.meeting = {
            method: "google_meet",
            allowGuestOverride: merged.meeting.allowGuestOverride,
          };
        l.config = linkSchema.parse(merged);
        return l;
      }),
  );
  add(
    "duplicate_booking_link",
    "links:write",
    "Copy settings to a new disabled invitation.",
    create,
    { ...base, ...id },
    (v) =>
      edit("duplicate_link", "links:write", v, (f) => {
        const l = {
          id: crypto.randomUUID(),
          config: { ...link(f, v.id).config, enabled: false, slug: null },
        };
        if (l.config.confirmationEmail)
          l.config.confirmationEmail = {
            ...l.config.confirmationEmail,
            enabled: false,
          };
        f.links.push(l);
        return l;
      }),
  );
  add(
    "set_booking_link_status",
    "links:write",
    "Enable or disable new bookings.",
    change,
    { ...base, ...id, enabled: z.boolean() },
    (v) =>
      edit("link_status", "links:write", v, (f) => {
        link(f, v.id).config.enabled = v.enabled;
        return { id: v.id, enabled: v.enabled };
      }),
  );
  add(
    "get_share_links",
    "links:read",
    "Read localized invitation URLs.",
    readOnly,
    id,
    (v) => share(v.id),
  );
  add(
    "get_link_preview",
    "links:read",
    "Preview localized public sharing settings.",
    readOnly,
    { ...id, locale },
    (v) => {
      const { file, revision } = db.config(),
        l = link(file, v.id).config,
        text = translate(l, v.locale);
      let asset = {
        url: origin + "/project.png",
        mimeType: "image/png",
        width: 1200,
        height: 630,
        alt: "Overlap",
      };
      if (l.preview) {
        try {
          const image = linkCard(l, v.locale, file.host.profile.name);
          asset = {
            url: "data:image/png;base64," + base64(image),
            mimeType: "image/png",
            width: 600,
            height: 315,
            alt: text.imageAlt || text.title,
          };
        } catch {
          // A rendering failure leaves the generic first-party asset available.
        }
      }
      return {
        revision,
        preview: l.preview,
        text,
        metadata: {
          title: l.preview ? text.socialTitle || text.title : "Overlap",
          description: l.preview
            ? text.socialDescription || text.description
            : "",
        },
        asset,
        theme: l.theme,
        url: share(v.id)[v.locale],
      };
    },
  );
  add(
    "get_availability",
    "availability:read",
    "Read eligible UTC starts in an interval of at most eight days; may check calendar providers and update connection state.",
    providerRead,
    { ...id, from: z.number().int(), to: z.number().int() },
    async (v) => {
      check(v.to > v.from && v.to - v.from <= 8 * 86400000, "invalid_range");
      const available = await ledger.available(v.id, [v.from, v.to]);
      const current = db.config();
      check(
        current.bookingRevision === available.revision,
        "stale_revision",
        409,
      );
      return { ...available, revision: current.revision };
    },
  );
  add(
    "get_availability_policy",
    "availability:read",
    "Read host or link availability policy.",
    readOnly,
    { id: uuid.optional() },
    (v) => {
      const { file, revision } = db.config();
      return {
        revision,
        paused: file.host.paused,
        schedule: v.id ? link(file, v.id).config.schedule : file.host.schedule,
      };
    },
  );
  add(
    "update_availability_policy",
    "availability:write",
    "Replace a host or link schedule and limits.",
    change,
    { ...base, id: uuid.optional(), schedule },
    (v) =>
      edit("policy", "availability:write", v, (f) => {
        if (v.id) link(f, v.id).config.schedule = v.schedule;
        else f.host.schedule = hostSchema.shape.schedule.parse(v.schedule);
        return {};
      }),
  );
  for (const remove of [true, false]) {
    const name = remove
      ? "remove_availability_override"
      : "set_availability_override";
    add(
      name,
      "availability:write",
      "Change a dated availability exception.",
      change,
      {
        ...base,
        id: uuid.optional(),
        override: schedule.shape.overrides.element,
      },
      (v) =>
        edit(name, "availability:write", v, (f) => {
          const s = v.id ? link(f, v.id).config.schedule : f.host.schedule;
          s.overrides = s.overrides.filter(
            (o) =>
              o.from !== v.override.from || o.through !== v.override.through,
          );
          if (!remove) s.overrides.push(v.override);
          return {};
        }),
    );
  }
  add(
    "set_booking_pause",
    "availability:write",
    "Confirm a host-wide pause or resume.",
    change,
    { ...base, paused: z.boolean(), confirmed: z.literal(true) },
    (v) =>
      edit("pause", "availability:write", v, (f) => ({
        paused: (f.host.paused = v.paused),
      })),
  );
  add(
    "get_host_settings",
    "settings:read",
    "Read the host profile and retention policy.",
    readOnly,
    {},
    () => {
      const { revision, file } = db.config();
      return {
        revision,
        profile: file.host.profile,
        confirmationEmail: file.host.confirmationEmail ?? { enabled: false },
      };
    },
  );
  if (actor.id === "owner")
    add(
      "set_statistics_collection",
      "settings:write",
      "Set local statistics collection for one booking link.",
      change,
      { ...base, ...id, enabled: z.boolean() },
      (v) =>
        edit("statistics_setting", "settings:write", v, (f) => {
          const target = link(f, v.id);
          if (v.enabled) delete target.statistics;
          else target.statistics = false;
          return { enabled: v.enabled };
        }),
    );
  add(
    "get_link_statistics",
    "statistics:read",
    "Compare link statistics or read a link's daily event counts. Days follow the host timezone at collection; active is a current snapshot.",
    readOnly,
    {
      period: period.default("7"),
      id: uuid.optional(),
      before: z.iso.date().optional(),
    },
    (v) => statistics(db, v.period, v.id, v.before),
  );
  add(
    "update_host_settings",
    "settings:write",
    "Update host settings.",
    change,
    {
      ...base,
      profile: profile.partial().optional(),
      confirmationEmail: hostEmail.optional(),
    },
    (v) =>
      edit("profile", "settings:write", v, (f) => {
        check(v.profile || v.confirmationEmail, "empty_patch");
        if (v.confirmationEmail) f.host.confirmationEmail = v.confirmationEmail;
        if (v.profile) f.host.profile = { ...f.host.profile, ...v.profile };
        return v.confirmationEmail ?? f.host.profile;
      }),
  );
  add(
    "list_calendar_connections",
    "calendars:read",
    "List connected calendars and their selection.",
    readOnly,
    {},
    () => {
      const { revision, file } = db.config();
      return {
        revision,
        connections: connections.list(),
        selection: file.host.calendars,
      };
    },
  );
  add(
    "update_calendar_selection",
    "calendars:write",
    "Confirm a change to conflict calendars and destination.",
    change,
    { ...base, calendars, confirmed: z.literal(true) },
    (v) =>
      edit(
        "calendar_selection",
        "calendars:write",
        v,
        (f) => (f.host.calendars = v.calendars),
      ),
  );
  add(
    "get_integration_health",
    "integrations:read",
    "Read connection health; refresh checks selected calendars, consumes a health budget and can update connection state.",
    providerRead,
    { refresh: z.boolean().default(false) },
    async (v) => {
      if (v.refresh) {
        db.budget("health", 3, 60000);
        const d = db.config().file.host.calendars.destination;
        check(d, "unavailable", 503);
        const p = await connections.provider(d);
        await p.busy([Date.now(), Date.now() + 60000]);
      }
      return connections
        .list()
        .map(
          ({ provider, health, checked, lastSuccess, sources, nextRetry }) => ({
            sources: sources.map(({ id, health, checked, lastSuccess }) => ({
              id,
              health,
              checked,
              lastSuccess,
            })),
            provider,
            lastSuccess,
            nextRetry,
            health,
            checked,
          }),
        );
    },
  );
  const dto = (b: Booking) => ({
    id: b.id,
    link: b.link,
    state: b.state,
    version: b.version,
    start: b.start,
    duration: b.duration,
    confirmationEmail: deliveryStatus(db, b.id),
    ...bookingContact(b),
    ...(bookingContact(b).meeting?.method === "in_person" &&
    db.one<{ phase: string }>(
      "SELECT phase FROM ops WHERE booking=? ORDER BY rowid DESC LIMIT 1",
      b.id,
    )?.phase !== "done"
      ? { meeting: undefined }
      : {}),
    presentation: JSON.parse(b.snapshot),
    meet: b.meet,
    destination: b.destination,
    conference:
      db.one<{ state: string }>(
        "SELECT state FROM conference WHERE booking=?",
        b.id,
      )?.state ?? "not_applicable",
    operation: db.one(
      "SELECT id,kind,phase,error,attempt,due FROM ops WHERE booking=? ORDER BY rowid DESC LIMIT 1",
      b.id,
    ),
  });
  add(
    "list_bookings",
    "bookings:read",
    "List bookings with bounded pagination.",
    readOnly,
    {
      ...page,
      history: z.boolean().default(false),
      state: z
        .enum(["confirmed", "pending", "cancelled", "failed", "needs_review"])
        .optional(),
    },
    (v) =>
      db
        .rows<Booking>(
          "SELECT * FROM bookings WHERE start>=? AND (? IS NULL OR state=?) ORDER BY start,id LIMIT ? OFFSET ?",
          v.history ? 0 : Date.now(),
          v.state ?? null,
          v.state ?? null,
          v.limit,
          v.offset,
        )
        .map(dto),
  );
  add(
    "get_booking",
    "bookings:read",
    "Read an Overlap booking.",
    readOnly,
    id,
    (v) => {
      const b = ledger.booking(v.id);
      check(b, "unknown_booking", 404);
      return dto(b);
    },
  );
  add(
    "cancel_booking",
    "bookings:cancel",
    "Request cancellation after explicit confirmation. Provider completion can be pending or uncertain; check the cancellation status using the same request UUID.",
    cancellation,
    { ...id, request: uuid, version: revision, confirmed: z.literal(true) },
    async (v) => {
      const b = ledger.booking(v.id);
      check(b, "unknown_booking", 404);
      return ledger.submit(
        {
          kind: "cancel",
          link: b.link,
          booking: b.id,
          version: v.version,
          revision: 1,
          request: v.request,
          confirmed: true,
        },
        actor.id,
        "",
        () => actor.allow("bookings:cancel"),
      );
    },
  );
  add(
    "get_cancellation_status",
    "bookings:cancel",
    "Read only your own cancellation outcome.",
    readOnly,
    { request: uuid },
    (v) => {
      const op = ledger.operation(v.request);
      check(
        op?.kind === "cancel" && op.actor === actor.id,
        "unknown_operation",
        404,
      );
      return { operation: op.id, phase: op.phase };
    },
  );
  add(
    "get_focus_availability",
    "focus:read",
    "Read private focus availability; calendar coverage is checked and no time is reserved.",
    providerRead,
    {
      from: z.number().int().nonnegative(),
      to: z.number().int().nonnegative(),
      duration: z.union([z.literal(30), z.literal(45), z.literal(60)]),
    },
    (v) => focus.available(v.from, v.to, v.duration),
  );
  add(
    "list_focus_blocks",
    "focus:read",
    "List managed private focus blocks with bounded pagination.",
    readOnly,
    page,
    (v) => focus.list(v.limit, v.offset),
  );
  add(
    "get_focus_block",
    "focus:read",
    "Read a managed private focus block.",
    readOnly,
    id,
    (v) => focus.get(v.id),
  );
  add(
    "get_focus_operation_status",
    "focus:read",
    "Read a managed focus operation and its current status.",
    readOnly,
    { operationId: uuid },
    (v) => focus.viewOperation(v.operationId),
    ["focus:write"],
  );
  add(
    "create_focus_block",
    "focus:write",
    "Reserve a selected focus time; provider completion may remain pending.",
    { ...create, openWorldHint: true },
    focusCreate.shape,
    (v) => focus.create(v, actor.id, () => actor.allow("focus:write")),
  );
  add(
    "reschedule_focus_block",
    "focus:write",
    "Move a managed focus block; provider completion may remain pending.",
    cancellation,
    focusMove.shape,
    (v) => focus.change("move", v, actor.id, () => actor.allow("focus:write")),
  );
  add(
    "cancel_focus_block",
    "focus:write",
    "Cancel a managed focus block after explicit confirmation.",
    cancellation,
    focusCancel.shape,
    (v) =>
      focus.change("cancel", v, actor.id, () => actor.allow("focus:write")),
  );
  return tools;
}
export { defaultLink };
