import ICAL from "ical.js";
import { bounded, check } from "../runtime/security";
import {
  Apple,
  ConditionalRejection,
  ProviderThrottle,
  RejectedWrite,
  retryAfter,
} from "./calendar";

export interface AppleFocusIntent {
  resource: string;
  block: string;
  operation: string;
  calendar: string;
  start: number;
  duration: number;
  title: string;
  objective: string;
  created: number;
  etag: string;
}
export interface AppleFocusObservation {
  resource: string;
  block: string;
  operation: string;
  start: number;
  end: number;
  title: string;
  objective: string;
  etag: string;
  safe: boolean;
  source: string;
}
const strong = (value: string) => /^"[\x21\x23-\x7e\x80-\xff]+"$/.test(value);
const time = (ms: number) => ICAL.Time.fromJSDate(new Date(ms), true);

function parse(source: string) {
  let component: ICAL.Component;
  try {
    component = new ICAL.Component(ICAL.parse(source));
  } catch {
    throw new Error("unexpected_event");
  }
  check(component.name === "vcalendar", "unexpected_event", 503);
  const components = component.getAllSubcomponents();
  check(
    components.length === 1 && components[0].name === "vevent",
    "unexpected_event",
    503,
  );
  return { calendar: component, event: components[0] };
}
function one(component: ICAL.Component, name: string) {
  return component.getAllProperties(name).length === 1;
}
function instant(component: ICAL.Component, property: string) {
  if (!one(component, property)) return NaN;
  const value = component.getFirstPropertyValue(property);
  if (
    !(value instanceof ICAL.Time) ||
    value.isDate ||
    value.zone.tzid !== "UTC"
  )
    return NaN;
  return value.toUnixTime() * 1000;
}
function observed(
  source: string,
  etag: string,
  resource: string,
): AppleFocusObservation {
  const { calendar, event } = parse(source);
  const str = (name: string) => String(event.getFirstPropertyValue(name) ?? "");
  const prohibited = [
    "attendee",
    "organizer",
    "location",
    "url",
    "conference",
    "recurrence-id",
    "rrule",
    "rdate",
    "exdate",
    "duration",
    "x-apple-structured-location",
  ];
  const textFields = [
    "uid",
    "x-overlap-focus",
    "x-overlap-operation",
    "summary",
    "description",
    "class",
    "transp",
    "status",
  ];
  return {
    resource,
    block: str("x-overlap-focus"),
    operation: str("x-overlap-operation"),
    start: instant(event, "dtstart"),
    end: instant(event, "dtend"),
    title: str("summary"),
    objective: str("description"),
    etag,
    source,
    safe:
      strong(etag) &&
      one(calendar, "version") &&
      calendar.getFirstPropertyValue("version") === "2.0" &&
      one(calendar, "prodid") &&
      one(event, "uid") &&
      str("uid") === resource &&
      one(event, "x-overlap-focus") &&
      one(event, "x-overlap-operation") &&
      one(event, "summary") &&
      event.getAllProperties("description").length <= 1 &&
      one(event, "class") &&
      str("class") === "PRIVATE" &&
      one(event, "transp") &&
      str("transp") === "OPAQUE" &&
      event.getAllProperties("status").length <= 1 &&
      Number.isFinite(instant(event, "dtstamp")) &&
      textFields.every((name) =>
        event
          .getAllProperties(name)
          .every((property) => typeof property.getFirstValue() === "string"),
      ) &&
      calendar.getAllProperties("method").length === 0 &&
      event.getAllSubcomponents().length === 0 &&
      prohibited.every((name) => event.getAllProperties(name).length === 0) &&
      ["", "CONFIRMED"].includes(str("status")),
  };
}
export function verifiesAppleFocus(
  value: AppleFocusObservation | null,
  expected: AppleFocusIntent,
) {
  return Boolean(
    value &&
    value.safe &&
    value.resource === expected.resource &&
    value.block === expected.block &&
    value.operation === expected.operation &&
    value.start === expected.start &&
    value.end === expected.start + expected.duration * 60000 &&
    value.title === expected.title &&
    value.objective === expected.objective,
  );
}
function serialize(intent: AppleFocusIntent, source?: string) {
  const { calendar, event } = source
    ? parse(source)
    : {
        calendar: new ICAL.Component("vcalendar"),
        event: new ICAL.Component("vevent"),
      };
  if (!source) {
    calendar.addPropertyWithValue("version", "2.0");
    calendar.addPropertyWithValue("prodid", "-//Overlap//Focus Time//EN");
    event.addPropertyWithValue("uid", intent.resource);
    event.addPropertyWithValue("dtstamp", time(intent.created));
    event.addPropertyWithValue("class", "PRIVATE");
    event.addPropertyWithValue("transp", "OPAQUE");
    event.addPropertyWithValue("x-overlap-focus", intent.block);
    event.addPropertyWithValue("summary", intent.title);
    event.addPropertyWithValue("description", intent.objective);
    calendar.addSubcomponent(event);
  }
  event.updatePropertyWithValue("x-overlap-operation", intent.operation);
  event.updatePropertyWithValue("dtstart", time(intent.start));
  event.updatePropertyWithValue(
    "dtend",
    time(intent.start + intent.duration * 60000),
  );
  return calendar.toString();
}
export class AppleFocus {
  constructor(private apple: Apple) {}
  async observe(intent: AppleFocusIntent) {
    const response = await this.apple.focusObjectRequest(
      intent.calendar,
      intent.resource,
      "GET",
    );
    if (response.status === 404 || response.status === 410) return null;
    check(
      response.status === 200 && !response.headers.has("Content-Range"),
      "provider_unavailable",
      503,
    );
    return observed(
      await bounded(response, 512000),
      response.headers.get("ETag") ?? "",
      intent.resource,
    );
  }
  async write(
    kind: "create" | "move" | "cancel",
    intent: AppleFocusIntent,
    previous?: {
      expected: AppleFocusIntent;
      observation: AppleFocusObservation;
    },
  ) {
    if (kind !== "create") {
      check(
        previous &&
          verifiesAppleFocus(
            observed(
              previous.observation.source,
              previous.observation.etag,
              previous.observation.resource,
            ),
            previous.expected,
          ),
        "prior_event_changed",
        409,
      );
      check(
        previous.observation.etag === intent.etag &&
          previous.expected.resource === intent.resource &&
          previous.expected.calendar === intent.calendar &&
          previous.expected.block === intent.block,
        "prior_event_changed",
        409,
      );
    }
    const response = await this.apple.focusObjectRequest(
      intent.calendar,
      intent.resource,
      kind === "cancel" ? "DELETE" : "PUT",
      {
        ...(kind === "create" ? { create: true } : { etag: intent.etag }),
        ...(kind === "cancel"
          ? {}
          : { body: serialize(intent, previous?.observation.source) }),
      },
    );
    const status = response.status,
      retry = retryAfter(response);
    await response.body?.cancel();
    if ([409, 412].includes(status))
      throw new ConditionalRejection("prior_event_changed", 409);
    if ([400, 401, 403, 422, 429].includes(status))
      throw new RejectedWrite(
        status === 401 ? "reauth_required" : "write_rejected",
        409,
        retry,
      );
    if (retry) throw new ProviderThrottle(retry);
    check(response.ok, "write_uncertain", 503);
  }
}
