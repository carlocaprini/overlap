import { Temporal } from "@js-temporal/polyfill";
import ICAL from "ical.js";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { Interval } from "../domain/availability";
import { bounded, check, Fault } from "../runtime/security";

export class RejectedWrite extends Fault {
  constructor(
    code: string,
    status: number,
    public retryAt = 0,
  ) {
    super(code, status);
  }
}
export class DestinationDenied extends RejectedWrite {
  constructor() {
    super("destination_permission_lost", 409);
  }
}
function timestamp(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(
      value,
    )
  )
    return NaN;
  try {
    return Temporal.Instant.from(value).epochMilliseconds;
  } catch {
    return NaN;
  }
}
export class ConditionalRejection extends Fault {}
export class ProviderThrottle extends Fault {
  constructor(public retryAt: number) {
    super("provider_unavailable", 503);
  }
}
export interface Source {
  id: string;
  label: string;
  owner: boolean;
}
export interface Guest {
  name: string;
  email: string;
  note: string;
  zone: string;
  locale: "en" | "it";
}
export interface EventIntent {
  id: string;
  booking: string;
  op: string;
  destination: string;
  start: number;
  duration: number;
  guest: Guest;
  title: string;
  externalUrl?: string;
  description: string;
  etag: string;
}
export interface Observation {
  id: string;
  booking: string;
  op: string;
  start: number;
  end: number;
  email: string;
  etag: string;
  meet: string;
  location?: string;
  nativeConference?: boolean;
  conference?: "ready" | "pending" | "failed";
  cancelled: boolean;
}
export interface Provider {
  busy(range: Interval): Promise<Interval[]>;
  observe(intent: EventIntent): Promise<Observation | null>;
  write(kind: string, intent: EventIntent): Promise<void>;
}
export const scopeRoot = "https://www.googleapis.com/auth/";
export function scopes(write: boolean) {
  return [
    "openid",
    ...[
      "calendar.events.freebusy",
      "calendar.calendarlist.readonly",
      ...(write ? ["calendar.events.owned"] : []),
    ].map((s) => scopeRoot + s),
  ];
}
export async function remote(url: string, init: RequestInit = {}) {
  return fetch(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
}
export function retryAfter(response: Response, quotaDenied = false) {
  if (quotaDenied || [429, 503].includes(response.status)) {
    const header = response.headers.get("Retry-After");
    if (header) {
      const now = Date.now(),
        at = /^\d+$/.test(header)
          ? now + Number(header) * 1000
          : Date.parse(header);
      if (Number.isFinite(at) && at > now)
        return Math.min(at, 8640000000000000);
    }
  }
  return 0;
}
function respectRetryAfter(response: Response) {
  const minimum = retryAfter(response);
  if (minimum) throw new ProviderThrottle(minimum);
}
export async function payload<T>(response: Response): Promise<T> {
  respectRetryAfter(response);
  check(response.status !== 401, "reauth_required", 503);
  check(response.ok, "provider_unavailable", 503);
  return JSON.parse(await bounded(response, 512000));
}
async function googleDenial(response: Response) {
  let reasons: string[] = [];
  try {
    const data = JSON.parse(await bounded(response, 8192));
    if (Array.isArray(data?.error?.errors))
      reasons = data.error.errors.map((e: { reason?: string }) => e?.reason);
  } catch {
    // The HTTP status still proves the request was rejected.
  }
  const quota = reasons.some((reason) =>
    [
      "rateLimitExceeded",
      "userRateLimitExceeded",
      "quotaExceeded",
      "dailyLimitExceeded",
    ].includes(reason),
  );
  const retryAt = quota ? retryAfter(response, true) || Date.now() + 30000 : 0;
  const permission = reasons.some((reason) =>
    ["forbidden", "requiredAccessLevel", "insufficientPermissions"].includes(
      reason,
    ),
  );
  return { retryAt, permission };
}
async function googleRead<T>(response: Response) {
  if (response.status === 403) {
    const { retryAt } = await googleDenial(response);
    if (retryAt) throw new ProviderThrottle(retryAt);
    throw new Fault("provider_unavailable", 503);
  }
  return payload<T>(response);
}
export class Google {
  constructor(public token: string) {}
  request(path: string, method = "GET", body?: unknown, etag?: string) {
    return remote("https://www.googleapis.com/calendar/v3/" + path, {
      method,
      headers: {
        Authorization: "Bearer " + this.token,
        "Content-Type": "application/json",
        ...(etag ? { "If-Match": etag } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async discover() {
    const sources: Source[] = [];
    let page = "";
    for (let i = 0; i < 5; i++) {
      const data = await googleRead<{
        items: { id: string; summary: string; accessRole: string }[];
        nextPageToken?: string;
      }>(
        await this.request(
          "users/me/calendarList?maxResults=100&pageToken=" +
            encodeURIComponent(page),
        ),
      );
      check(Array.isArray(data.items), "provider_unavailable", 503);
      for (const row of data.items)
        sources.push({
          id: row.id,
          label: row.summary,
          owner: row.accessRole === "owner",
        });
      if (!data.nextPageToken) return sources;
      page = data.nextPageToken;
    }
    throw new Fault("calendar_limit", 422);
  }
  async owns(calendar: string) {
    const response = await this.request(
      "users/me/calendarList/" + encodeURIComponent(calendar),
    );
    if (response.status === 404 || response.status === 410) return false;
    const entry = await googleRead<{ id: string; accessRole: string }>(
      response,
    );
    check(
      entry.id === calendar &&
        ["owner", "writer", "reader", "freeBusyReader"].includes(
          entry.accessRole,
        ),
      "incomplete_directory",
      503,
    );
    return entry.accessRole === "owner";
  }
  async busy(
    ids: string[],
    [from, to]: Interval,
    checked?: (id: string, complete: boolean) => void,
  ): Promise<Interval[]> {
    const data = await googleRead<{
      timeMin: string;
      timeMax: string;
      calendars: Record<
        string,
        { errors?: unknown[]; busy: { start: string; end: string }[] }
      >;
    }>(
      await this.request("freeBusy", "POST", {
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        items: ids.map((id) => ({ id })),
      }),
    );
    check(
      timestamp(data.timeMin) <= from &&
        timestamp(data.timeMax) >= to &&
        data.calendars &&
        !Array.isArray(data.calendars),
      "incomplete_busy",
      503,
    );
    const intervals: Interval[] = [];
    let complete = true;
    for (const id of ids) {
      const row = data.calendars?.[id];
      const ranges = Array.isArray(row?.busy)
        ? row.busy.map(
            (v) => [timestamp(v?.start), timestamp(v?.end)] as Interval,
          )
        : null;
      const valid = Boolean(
        row &&
        (row.errors === undefined ||
          (Array.isArray(row.errors) && row.errors.length === 0)) &&
        ranges &&
        ranges.every(([a, b]) => a < b),
      );
      checked?.(id, valid);
      if (valid) intervals.push(...ranges!);
      else complete = false;
    }
    check(complete, "incomplete_busy", 503);
    return intervals;
  }
  path(intent: EventIntent) {
    return "calendars/" + encodeURIComponent(intent.destination) + "/events";
  }
  async observe(i: EventIntent): Promise<Observation | null> {
    const r = await this.request(this.path(i) + "/" + i.id);
    if (r.status === 404 || r.status === 410) return null;
    const e = await googleRead<{
      id: string;
      etag: string;
      status: string;
      extendedProperties?: { private?: Record<string, string> };
      start?: { dateTime: string };
      end?: { dateTime: string };
      location?: string;
      hangoutLink?: string;
      attendees?: { email: string }[];
      conferenceData?: {
        createRequest?: { status?: { statusCode: string } };
        entryPoints?: { entryPointType: string; uri: string }[];
      };
    }>(r);
    check(
      e.id === i.id &&
        ["tentative", "confirmed", "cancelled"].includes(e.status),
      "unexpected_event",
      503,
    );
    const video = e.conferenceData?.entryPoints?.find(
      (x) =>
        x.entryPointType === "video" &&
        /^https:\/\/meet\.google\.com\/[a-z-]+$/.test(x.uri),
    );
    return {
      id: e.id,
      etag: e.etag,
      booking: e.extendedProperties?.private?.overlapBooking ?? "",
      op: e.extendedProperties?.private?.overlapOperation ?? "",
      start: Date.parse(e.start?.dateTime ?? ""),
      end: Date.parse(e.end?.dateTime ?? ""),
      email: e.attendees?.length === 1 ? e.attendees[0].email : "",
      cancelled: e.status === "cancelled",
      location: e.location,
      nativeConference: Boolean(e.conferenceData || e.hangoutLink),
      meet: video?.uri ?? "",
      conference: video
        ? "ready"
        : e.conferenceData?.createRequest?.status?.statusCode === "failure"
          ? "failed"
          : "pending",
    };
  }
  async write(kind: string, i: EventIntent) {
    check(kind !== "repair" || !i.externalUrl, "repair_not_applicable", 409);
    const time = {
      start: { dateTime: new Date(i.start).toISOString() },
      end: { dateTime: new Date(i.start + i.duration * 60000).toISOString() },
    };
    const marker = {
      extendedProperties: {
        private: { overlapBooking: i.booking, overlapOperation: i.op },
      },
    };
    const conferenceData = {
      createRequest: {
        requestId: i.op,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
    const body =
      kind === "create"
        ? {
            id: i.id,
            summary: i.title,
            description: i.externalUrl
              ? i.description +
                "\n" +
                (i.guest.locale === "it"
                  ? "Partecipa all’incontro"
                  : "Join meeting") +
                "\n" +
                i.externalUrl.replaceAll("&", "&amp;").replaceAll("'", "&#39;")
              : i.description,
            attendees: [{ email: i.guest.email }],
            visibility: "private",
            guestsCanInviteOthers: false,
            ...time,
            ...marker,
            ...(i.externalUrl
              ? { location: i.externalUrl }
              : { conferenceData }),
          }
        : kind === "move"
          ? { ...time, ...marker }
          : kind === "repair"
            ? { conferenceData, ...marker }
            : undefined;
    const path =
      this.path(i) +
      (kind === "create" ? "" : "/" + i.id) +
      "?conferenceDataVersion=1&sendUpdates=all";
    if (kind !== "create") check(i.etag, "revision_required", 409);
    const response = await this.request(
      path,
      kind === "create" ? "POST" : kind === "cancel" ? "DELETE" : "PATCH",
      body,
      kind === "create" ? undefined : i.etag,
    );
    if (response.status === 403) {
      const { retryAt, permission } = await googleDenial(response);
      if (retryAt) throw new RejectedWrite("write_rejected", 409, retryAt);
      if (permission) throw new DestinationDenied();
      throw new RejectedWrite("write_rejected", 409);
    }
    await response.body?.cancel();
    if (kind !== "create" && response.status === 412)
      throw new ConditionalRejection("prior_event_changed", 409);
    if ([400, 401, 422, 429].includes(response.status))
      throw new RejectedWrite(
        response.status === 401 ? "reauth_required" : "write_rejected",
        409,
        retryAfter(response),
      );
    respectRetryAfter(response);
    check(response.ok, "write_uncertain", 503);
  }
}
export function trustedApple(
  href: string,
  base = "https://caldav.icloud.com/",
) {
  const u = new URL(href, base);
  check(
    u.protocol === "https:" &&
      /^(?:p\d+-)?caldav\.icloud\.com$/.test(u.hostname) &&
      !u.port &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash,
    "invalid_calendar_origin",
    422,
  );
  return u.href;
}
const xml = new XMLParser({
  removeNSPrefix: false,
  ignoreAttributes: false,
  processEntities: false,
  parseTagValue: false,
  trimValues: false,
});
type Props = Record<string, unknown> & {
  "current-user-principal"?: { href: string };
  "calendar-home-set"?: { href: string };
  resourcetype?: { calendar?: unknown };
  displayname?: string;
  "calendar-data"?: string[];
};
type DavRow = {
  href: string;
  status?: string;
  propstat?: { status: string; prop: Props }[];
};
// Normalize expanded XML names only after resolving scoped namespace declarations.
function davNode(
  qualified: string,
  value: unknown,
  inherited: Record<string, string>,
): { name: string; value: unknown } | null {
  const children =
    value && typeof value === "object" ? Object.entries(value) : [];
  const ns = { ...inherited };
  for (const [k, v] of children) {
    if (k === "@_xmlns") ns[""] = String(v);
    else if (k.startsWith("@_xmlns:")) ns[k.slice(8)] = String(v);
  }
  const pos = qualified.indexOf(":");
  const prefix = pos < 0 ? "" : qualified.slice(0, pos);
  const name = qualified.slice(pos + 1);
  const calendar = ["calendar", "calendar-home-set", "calendar-data"].includes(
    name,
  );
  if (ns[prefix] !== (calendar ? "urn:ietf:params:xml:ns:caldav" : "DAV:"))
    return null;
  if (!children.length) return { name, value };
  const normalized: Record<string, unknown> = Object.create(null);
  for (const [key, raw] of children) {
    if (key.startsWith("@_")) continue;
    if (key === "#text") {
      if (!String(raw).trim()) continue;
      check(
        !["multistatus", "response", "propstat", "prop"].includes(name),
        "invalid_calendar",
        503,
      );
      return { name, value: raw };
    }
    for (const child of Array.isArray(raw) ? raw : [raw]) {
      const field = davNode(key, child, ns);
      if (name === "multistatus")
        check(
          field && ["response", "responsedescription"].includes(field.name),
          "incomplete_busy",
          503,
        );
      if (!field) continue;
      if (["response", "propstat", "calendar-data"].includes(field.name)) {
        const list = (normalized[field.name] ??= []) as unknown[];
        list.push(field.value);
      } else {
        check(!Object.hasOwn(normalized, field.name), "invalid_calendar", 503);
        normalized[field.name] = field.value;
      }
    }
  }
  return { name, value: normalized };
}
function multistatus(text: string) {
  check(
    !/<!DOCTYPE|<!ENTITY/i.test(text) && XMLValidator.validate(text) === true,
    "invalid_calendar",
    503,
  );
  const doc = xml.parse(text) as Record<string, unknown>;
  const roots = Object.keys(doc).filter((name) => !name.startsWith("?"));
  check(roots.length === 1, "invalid_calendar", 503);
  const root = davNode(roots[0], doc[roots[0]], {});
  check(
    root?.name === "multistatus" &&
      (root.value === "" || typeof root.value === "object"),
    "incomplete_busy",
    503,
  );
  const rows =
    root.value === ""
      ? []
      : ((root.value as { response?: DavRow[] }).response ?? []);
  check(
    rows.every((row) => typeof row?.href === "string" && row.href.length > 0),
    "incomplete_busy",
    503,
  );
  return rows;
}
function props(row: DavRow, optional: string[] = []): Props {
  check(
    (!row.status || /\s2\d\d\b/.test(row.status)) &&
      row.propstat?.length &&
      row.propstat.every(
        (p) =>
          /\s2\d\d\b/.test(p.status) ||
          (/\s404\b/.test(p.status) &&
            p.prop &&
            Object.keys(p.prop).length &&
            Object.keys(p.prop).every((k) => optional.includes(k))),
      ),
    "incomplete_busy",
    503,
  );
  return Object.assign(
    {},
    ...row.propstat
      .filter((p) => /\s2\d\d\b/.test(p.status))
      .map((p) => p.prop),
  );
}
const stamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
function epoch(v: ICAL.Time, zone: string) {
  if (v.zone.tzid === "UTC") return v.toUnixTime() * 1000;
  if (v.zone.tzid !== "floating") return v.toUnixTime() * 1000;
  return Temporal.PlainDateTime.from({
    year: v.year,
    month: v.month,
    day: v.day,
    hour: v.hour,
    minute: v.minute,
    second: v.second,
  }).toZonedDateTime(zone).epochMilliseconds;
}
function clockZone(c: ICAL.Component, name: string, fallback: string) {
  return c.getFirstProperty(name)?.getFirstParameter("tzid") || fallback;
}
function transparent(c: ICAL.Component) {
  return (
    c.getFirstPropertyValue("status") === "CANCELLED" ||
    c.getFirstPropertyValue("transp") === "TRANSPARENT"
  );
}
function durationEnd(
  at: ICAL.Time,
  duration: ICAL.Duration,
  startZone: string,
) {
  const finish = at.clone();
  check(!duration.isNegative, "incomplete_busy", 503);
  finish.adjust(duration.weeks * 7 + duration.days, 0, 0, 0);
  return (
    epoch(finish, startZone) +
    (duration.hours * 3600 + duration.minutes * 60 + duration.seconds) * 1000
  );
}
function occurrenceEnd(
  c: ICAL.Component,
  e: ICAL.Event,
  at: ICAL.Time,
  startZone: string,
) {
  const masterZone = clockZone(c, "dtstart", startZone);
  const endZone = clockZone(c, "dtend", masterZone);
  const duration = c.getFirstPropertyValue("duration") as ICAL.Duration | null;

  if (duration) return durationEnd(at, duration, startZone);
  const finish = at.clone();
  if (at.isDate) {
    finish.addDuration(e.duration);
    return epoch(finish, endZone);
  }
  return (
    epoch(at, startZone) +
    epoch(e.endDate, endZone) -
    epoch(e.startDate, masterZone)
  );
}
export function expandedBusy(
  ics: string,
  zone: string,
  range?: Interval,
): Interval[] {
  const doc = new ICAL.Component(ICAL.parse(ics));
  check(doc.name === "vcalendar", "invalid_calendar", 503);
  const components = doc.getAllSubcomponents("vevent");
  check(
    components.length > 0 && components.length <= 500,
    "incomplete_busy",
    503,
  );
  const out: Interval[] = [],
    exceptions = new Map<string, Set<number>>(),
    masters = new Set<string>();
  const append = (a: number, b: number) => {
    check(a < b, "incomplete_busy", 503);
    if (!range || (a < range[1] && range[0] < b)) out.push([a, b]);
  };
  // Detached instances may have moved into the range from outside the series page.
  for (const c of components.filter((c) => c.hasProperty("recurrence-id"))) {
    const e = new ICAL.Event(c),
      uid = String(e.uid);
    check(
      uid && !c.getFirstProperty("recurrence-id")?.getFirstParameter("range"),
      "unsupported_recurrence",
      503,
    );
    const original = epoch(e.recurrenceId, clockZone(c, "recurrence-id", zone));
    const set = exceptions.get(uid) ?? new Set<number>();
    check(!set.has(original), "duplicate_instance", 503);
    set.add(original);
    exceptions.set(uid, set);
    if (!transparent(c)) {
      check(c.hasProperty("dtstart"), "incomplete_busy", 503);
      if (
        !e.startDate.isDate &&
        !c.hasProperty("dtend") &&
        !c.hasProperty("duration")
      )
        continue;
      const startZone = clockZone(c, "dtstart", zone);
      append(
        epoch(e.startDate, startZone),
        occurrenceEnd(c, e, e.startDate, startZone),
      );
    }
  }
  let remaining = 2000;
  for (const c of components.filter((c) => !c.hasProperty("recurrence-id"))) {
    if (transparent(c)) continue;
    check(
      c.hasProperty("dtstart") &&
        c.hasProperty("uid") &&
        !c.hasProperty("exrule"),
      "incomplete_busy",
      503,
    );
    const e = new ICAL.Event(c),
      startZone = clockZone(c, "dtstart", zone);
    const skip = exceptions.get(e.uid) ?? new Set<number>();
    for (const prop of c.getAllProperties("exdate")) {
      for (const value of prop.getValues()) {
        check(value instanceof ICAL.Time, "unsupported_recurrence", 503);
        skip.add(epoch(value, prop.getFirstParameter("tzid") || startZone));
      }
      // ICAL may regard an IANA start as floating. Apply the normalized exclusions once.
      c.removeProperty(prop);
    }
    // Evaluate explicit periods before the zero-duration master shortcut. The
    // recurrence iterator handles rule starts, while RDATE may carry its own end.
    const explicitStarts = new Set<number>();
    for (const prop of c.getAllProperties("rdate")) {
      const tz = prop.getFirstParameter("tzid") || startZone;

      for (const value of prop.getValues()) {
        check(--remaining >= 0, "recurrence_limit", 503);
        const period = value instanceof ICAL.Period ? value : null;
        const at = period ? period.start : value;
        check(at instanceof ICAL.Time, "unsupported_recurrence", 503);
        const a = epoch(at, tz);
        if (skip.has(a)) continue;
        const b = period
          ? period.end
            ? epoch(period.end, tz)
            : durationEnd(at, period.duration, tz)
          : occurrenceEnd(c, e, at, tz);
        if (period || b !== a) append(a, b);
        explicitStarts.add(a);
      }

      c.removeProperty(prop);
    }
    for (const a of explicitStarts) skip.add(a);
    if (
      !e.startDate.isDate &&
      !c.hasProperty("dtend") &&
      !c.hasProperty("duration")
    )
      continue;
    const finishAt = (at: ICAL.Time) => occurrenceEnd(c, e, at, startZone);
    const start = epoch(e.startDate, startZone),
      end = finishAt(e.startDate);
    check(start < end, "incomplete_busy", 503);
    if (!e.isRecurring()) {
      if (!skip?.has(start)) append(start, end);
      continue;
    }
    check(range && !masters.has(e.uid), "unbounded_recurrence", 503);
    masters.add(e.uid);
    // Limit rule shape before delegating expansion. Unbounded BY* products and
    // sub-minute rules cannot be evaluated safely in a request.
    const rules = c.getAllProperties("rrule");
    check(rules.length <= 1, "recurrence_limit", 503);
    let until = Infinity,
      remainingStarts = Infinity;
    for (const rule of rules) {
      const text = rule.toICALString().toUpperCase();
      // Compare UNTIL after resolving each civil start. The iterator treats an
      // IANA TZID without an embedded VTIMEZONE as floating.
      const recur = rule.getFirstValue();
      check(recur instanceof ICAL.Recur, "unsupported_recurrence", 503);
      if (recur.until || recur.count !== null) {
        if (recur.until) until = epoch(recur.until, startZone);
        remainingStarts = recur.count ?? Infinity;
        const unbounded = recur.clone();
        unbounded.until = null;
        unbounded.count = null;
        rule.setValue(unbounded);
      }
      check(
        !/FREQ=(SECONDLY|MINUTELY)|BYSECOND=|BYSETPOS=/.test(text) &&
          text.length <= 256,
        "recurrence_limit",
        503,
      );
    }
    if (!skip.has(start)) append(start, end);
    skip.add(start);
    const iterator = e.iterator();
    let occurrence: ICAL.Time;
    while (remainingStarts > 0 && (occurrence = iterator.next())) {
      check(--remaining >= 0, "recurrence_limit", 503);
      const a = epoch(occurrence, startZone);
      // Recurrence-generated local times skipped by a clock change do not
      // consume COUNT. Resolve them before applying exclusions or UTC cutoffs.
      if (a !== start && !occurrence.isDate && occurrence.zone.tzid !== "UTC") {
        const local =
          occurrence.zone.tzid === "floating"
            ? Temporal.Instant.fromEpochMilliseconds(a).toZonedDateTimeISO(
                startZone,
              )
            : ICAL.Time.fromJSDate(new Date(a), true).convertToZone(
                occurrence.zone,
              );
        if (
          local.year !== occurrence.year ||
          local.month !== occurrence.month ||
          local.day !== occurrence.day ||
          local.hour !== occurrence.hour ||
          local.minute !== occurrence.minute ||
          local.second !== occurrence.second
        )
          continue;
      }
      if (a >= range[1] || a > until) break;
      remainingStarts--;
      if (skip.has(a)) continue;
      append(a, finishAt(occurrence));
      skip.add(a);
    }
  }
  return out.sort(([a], [b]) => a - b);
}
export class Apple {
  constructor(
    public login: string,
    private password: string,
  ) {}
  async query(url: string, method: string, body: string, depth: string) {
    for (let hop = 0; hop < 4; hop++) {
      url = trustedApple(url);
      const r = await remote(url, {
        method,
        headers: {
          Depth: depth,
          Authorization: "Basic " + btoa(this.login + ":" + this.password),
          "Content-Type": "application/xml",
        },
        body,
      });
      if ([301, 302, 307, 308].includes(r.status)) {
        const h = r.headers.get("location");
        check(h, "invalid_calendar_origin");
        url = trustedApple(h, url);
        continue;
      }
      respectRetryAfter(r);
      check(r.status !== 401, "reauth_required", 503);
      check(r.status === 207, "provider_unavailable", 503);
      return { rows: multistatus(await bounded(r, 512000)), url };
    }
    throw new Fault("redirect_limit", 503);
  }
  async discover() {
    const read = (url: string, fields: string, depth = "0") =>
      this.query(
        url,
        "PROPFIND",
        '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>' +
          fields +
          "</d:prop></d:propfind>",
        depth,
      );
    const root = await read(
      "https://caldav.icloud.com/",
      "<d:current-user-principal/>",
    );
    const principal = props(root.rows[0])["current-user-principal"]?.href;
    check(principal, "provider_unavailable", 503);
    const user = await read(
      trustedApple(principal, root.url),
      "<c:calendar-home-set/>",
    );
    const home = props(user.rows[0])["calendar-home-set"]?.href;
    check(home, "provider_unavailable", 503);
    const collection = await read(
      trustedApple(home, user.url),
      "<d:resourcetype/><d:displayname/>",
      "1",
    );
    return collection.rows.flatMap((row) => {
      const p = props(row, ["displayname"]);
      check(Object.hasOwn(p, "resourcetype"), "incomplete_directory", 503);
      return p.resourcetype && Object.hasOwn(p.resourcetype, "calendar")
        ? [
            {
              id: trustedApple(row.href, collection.url),
              label: String(p.displayname || "Calendar"),
              owner: false,
            },
          ]
        : [];
    });
  }
  async busy(ids: string[], [a, b]: Interval, zone: string) {
    const bounds = 'start="' + stamp(a) + '" end="' + stamp(b) + '"';
    const out: Interval[] = [];
    for (const id of ids) {
      const res = await this.query(
        id,
        "REPORT",
        '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data><c:expand ' +
          bounds +
          '/></c:calendar-data></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ' +
          bounds +
          "/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>",
        "1",
      );
      for (const row of res.rows) {
        const resource = trustedApple(row.href, res.url);
        check(
          resource.startsWith(res.url.replace(/\/?$/, "/")),
          "unexpected_resource",
          503,
        );
        const data = props(row)["calendar-data"];
        check(data?.length === 1, "incomplete_busy", 503);
        out.push(...expandedBusy(data[0], zone, [a, b]));
      }
    }
    return out;
  }
}
