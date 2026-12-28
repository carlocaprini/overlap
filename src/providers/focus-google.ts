import { Temporal } from "@js-temporal/polyfill";
import type { Interval } from "../domain/availability";
import { check } from "../runtime/security";
import {
  ConditionalRejection,
  DestinationDenied,
  Google,
  ProviderThrottle,
  RejectedWrite,
  googleDenial,
  googleRead,
  retryAfter,
  timestamp,
} from "./calendar";

// This adapter is intentionally distinct from the guest invitation writer.
export interface FocusEventIntent {
  id: string;
  block: string;
  operation: string;
  destination: string;
  start: number;
  duration: number;
  title: string;
  objective: string;
  etag: string;
}
export interface FocusEventObservation {
  id: string;
  block: string;
  operation: string;
  start: number;
  end: number;
  etag: string;
  title: string;
  objective: string;
  private: boolean;
  opaque: boolean;
  safeParticipants: boolean;
  conference: boolean;
  hasLocation: boolean;
  confirmed: boolean;
  cancelled: boolean;
}

const strongEtag = (etag: unknown): etag is string =>
  typeof etag === "string" && /^"[\x21\x23-\x7e\x80-\xff]+"$/.test(etag);

export function verifiesFocusEvent(
  observed: FocusEventObservation | null,
  expected: FocusEventIntent,
) {
  return Boolean(
    observed &&
    !observed.cancelled &&
    observed.confirmed &&
    observed.id === expected.id &&
    observed.block === expected.block &&
    observed.operation === expected.operation &&
    observed.start === expected.start &&
    observed.end === expected.start + expected.duration * 60000 &&
    observed.title === expected.title &&
    observed.objective === expected.objective &&
    strongEtag(observed.etag) &&
    observed.private &&
    observed.opaque &&
    observed.safeParticipants &&
    !observed.conference &&
    !observed.hasLocation,
  );
}

// Only a fully identified tombstone is evidence of an external deletion.
// A missing resource or a stripped provider tombstone is deliberately ambiguous.
export function verifiesFocusTombstone(
  observed: FocusEventObservation | null,
  expected: FocusEventIntent,
) {
  return Boolean(
    observed?.cancelled &&
    verifiesFocusEvent(
      { ...observed, cancelled: false, confirmed: true },
      expected,
    ),
  );
}

export class GoogleFocus {
  constructor(private google: Google) {}
  private path(intent: FocusEventIntent) {
    check(/^[a-v0-9]{5,1024}$/.test(intent.id), "invalid_event_id");
    return `calendars/${encodeURIComponent(intent.destination)}/events`;
  }
  async observe(
    intent: FocusEventIntent,
  ): Promise<FocusEventObservation | null> {
    const response = await this.google.request(
      this.path(intent) + "/" + intent.id,
    );
    if (response.status === 404 || response.status === 410) return null;
    check(
      !response.ok ||
        (response.status === 200 && !response.headers.has("Content-Range")),
      "provider_unavailable",
      503,
    );
    const event = await googleRead<{
      id: string;
      status: string;
      etag: string;
      summary?: string;
      description?: string;
      visibility?: string;
      transparency?: string;
      attendees?: unknown[];
      attendeesOmitted?: unknown;
      organizer?: unknown;
      endTimeUnspecified?: unknown;
      recurrence?: unknown;
      recurringEventId?: unknown;
      originalStartTime?: unknown;
      conferenceData?: unknown;
      hangoutLink?: string;
      location?: string;
      start?: { dateTime?: string };
      end?: { dateTime?: string };
      extendedProperties?: { private?: Record<string, string> };
    }>(response);
    check(
      event.id === intent.id &&
        ["confirmed", "tentative", "cancelled"].includes(event.status),
      "unexpected_event",
      503,
    );
    return {
      id: event.id,
      block: event.extendedProperties?.private?.overlapFocus ?? "",
      operation: event.extendedProperties?.private?.overlapOperation ?? "",
      start: timestamp(event.start?.dateTime),
      end: timestamp(event.end?.dateTime),
      etag: event.etag,
      title: event.summary ?? "",
      objective: event.description ?? "",
      private: event.visibility === "private",
      // Google defines an omitted transparency as opaque.
      opaque:
        event.transparency === undefined || event.transparency === "opaque",
      safeParticipants:
        (event.endTimeUnspecified === undefined ||
          event.endTimeUnspecified === false) &&
        event.recurrence === undefined &&
        event.recurringEventId === undefined &&
        event.originalStartTime === undefined &&
        (event.attendeesOmitted === undefined ||
          event.attendeesOmitted === false) &&
        (event.attendees === undefined ||
          (Array.isArray(event.attendees) && event.attendees.length === 0)) &&
        (event.organizer === undefined ||
          (event.organizer !== null &&
            typeof event.organizer === "object" &&
            "self" in event.organizer &&
            event.organizer.self === true)),
      conference:
        event.conferenceData !== undefined || event.hangoutLink !== undefined,
      hasLocation: event.location !== undefined && event.location !== "",
      confirmed: event.status === "confirmed",
      cancelled: event.status === "cancelled",
    };
  }
  // Events.list expands recurrences, allowing only the verified managed event
  // to be excluded without subtracting another event from a unioned FreeBusy.
  async busyExcluding(
    intent: FocusEventIntent,
    [from, to]: Interval,
  ): Promise<Interval[]> {
    const intervals: Interval[] = [];
    let page = "",
      seen = false,
      timezone = "";
    for (let count = 0; count < 5; count++) {
      const query = new URLSearchParams({
        singleEvents: "true",
        showDeleted: "false",
        maxResults: "250",
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        ...(page ? { pageToken: page } : {}),
      });
      const response = await this.google.request(
        this.path(intent) + "?" + query,
      );
      check(
        response.status === 200 && !response.headers.has("Content-Range"),
        "incomplete_busy",
        503,
      );
      const data = await googleRead<{
        accessRole?: unknown;
        timeZone?: unknown;
        items?: unknown;
        nextPageToken?: unknown;
      }>(response);
      check(
        data.accessRole === "owner" &&
          typeof data.timeZone === "string" &&
          (!timezone || timezone === data.timeZone) &&
          Array.isArray(data.items),
        "incomplete_busy",
        503,
      );
      timezone = data.timeZone;
      try {
        Temporal.Now.zonedDateTimeISO(timezone);
      } catch {
        check(false, "incomplete_busy", 503);
      }
      for (const raw of data.items) {
        check(
          raw && typeof raw === "object" && !Array.isArray(raw),
          "incomplete_busy",
          503,
        );
        const event = raw as {
          id?: unknown;
          etag?: unknown;
          status?: unknown;
          transparency?: unknown;
          recurrence?: unknown;
          endTimeUnspecified?: unknown;
          visibility?: unknown;
          attendees?: unknown;
          attendeesOmitted?: unknown;
          organizer?: unknown;
          conferenceData?: unknown;
          hangoutLink?: unknown;
          location?: unknown;
          start?: { date?: unknown; dateTime?: unknown };
          end?: { date?: unknown; dateTime?: unknown };
          extendedProperties?: { private?: Record<string, string> };
        };
        check(
          typeof event.id === "string" &&
            ["confirmed", "tentative", "cancelled"].includes(
              String(event.status),
            ) &&
            event.recurrence === undefined &&
            (event.endTimeUnspecified === undefined ||
              event.endTimeUnspecified === false),
          "incomplete_busy",
          503,
        );
        if (event.status === "cancelled") continue;
        if (event.id === intent.id) {
          check(
            !seen &&
              event.status === "confirmed" &&
              event.etag === intent.etag &&
              event.visibility === "private" &&
              (event.transparency === undefined ||
                event.transparency === "opaque") &&
              (event.attendeesOmitted === undefined ||
                event.attendeesOmitted === false) &&
              (event.attendees === undefined ||
                (Array.isArray(event.attendees) &&
                  event.attendees.length === 0)) &&
              (event.organizer === undefined ||
                (event.organizer !== null &&
                  typeof event.organizer === "object" &&
                  "self" in event.organizer &&
                  event.organizer.self === true)) &&
              event.conferenceData === undefined &&
              event.hangoutLink === undefined &&
              (event.location === undefined || event.location === "") &&
              event.start?.date === undefined &&
              event.end?.date === undefined &&
              timestamp(event.start?.dateTime) === intent.start &&
              timestamp(event.end?.dateTime) ===
                intent.start + intent.duration * 60000 &&
              event.extendedProperties?.private?.overlapFocus ===
                intent.block &&
              event.extendedProperties?.private?.overlapOperation ===
                intent.operation,
            "prior_event_changed",
            409,
          );
          seen = true;
          continue;
        }
        check(
          event.transparency === undefined ||
            event.transparency === "opaque" ||
            event.transparency === "transparent",
          "incomplete_busy",
          503,
        );
        if (event.transparency === "transparent") continue;
        const instant = (value: typeof event.start) => {
          if (typeof value?.dateTime === "string" && value.date === undefined)
            return timestamp(value.dateTime);
          if (typeof value?.date === "string" && value.dateTime === undefined) {
            try {
              return Temporal.PlainDate.from(value.date).toZonedDateTime(
                timezone,
              ).epochMilliseconds;
            } catch {
              return NaN;
            }
          }
          return NaN;
        };
        const start = instant(event.start),
          end = instant(event.end);
        check(
          Number.isSafeInteger(start) &&
            Number.isSafeInteger(end) &&
            start < end,
          "incomplete_busy",
          503,
        );
        intervals.push([start, end]);
      }
      check(
        data.nextPageToken === undefined ||
          typeof data.nextPageToken === "string",
        "incomplete_busy",
        503,
      );
      if (!data.nextPageToken) {
        check(seen, "incomplete_busy", 503);
        return intervals;
      }
      page = data.nextPageToken;
    }
    check(false, "incomplete_busy", 503);
  }
  async write(kind: "create" | "move" | "cancel", intent: FocusEventIntent) {
    const base = this.path(intent);
    if (kind !== "create")
      check(strongEtag(intent.etag), "revision_required", 409);
    const time = {
      start: { dateTime: new Date(intent.start).toISOString() },
      end: {
        dateTime: new Date(
          intent.start + intent.duration * 60000,
        ).toISOString(),
      },
    };
    const marker = {
      extendedProperties: {
        private: {
          overlapFocus: intent.block,
          overlapOperation: intent.operation,
        },
      },
    };
    const body =
      kind === "create"
        ? {
            id: intent.id,
            summary: intent.title,
            description: intent.objective,
            visibility: "private",
            transparency: "opaque",
            ...time,
            ...marker,
          }
        : kind === "move"
          ? { ...time, ...marker }
          : undefined;
    const response = await this.google.request(
      base + (kind === "create" ? "" : "/" + intent.id) + "?sendUpdates=none",
      kind === "create" ? "POST" : kind === "move" ? "PATCH" : "DELETE",
      body,
      kind === "create" ? undefined : intent.etag,
    );
    const status = response.status;
    if (status === 403) {
      const { retryAt, permission } = await googleDenial(response);
      if (retryAt) throw new RejectedWrite("write_rejected", 409, retryAt);
      if (permission) throw new DestinationDenied();
      throw new RejectedWrite("write_rejected", 409);
    }
    const retry = retryAfter(response);
    await response.body?.cancel();
    if (status === 412)
      throw new ConditionalRejection("prior_event_changed", 409);
    if ([400, 401, 422, 429].includes(status))
      throw new RejectedWrite(
        status === 401 ? "reauth_required" : "write_rejected",
        409,
        retry,
      );
    if (retry) throw new ProviderThrottle(retry);
    check(response.ok, "write_uncertain", 503);
  }
}
