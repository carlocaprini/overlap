import { validMeetingUrl, type MeetingView } from "../domain/meeting";
import type { Locale } from "../domain/config";

interface Appointment {
  id: string;
  state: string;
  start: number;
  duration: number;
  meet?: string;
  meeting?: MeetingView;
  exportAllowed?: boolean;
  version: number;
  operation?: { phase: string; kind?: string };
}

export function canExport(appointment: Appointment) {
  return (
    appointment.exportAllowed !== false &&
    appointment.state === "confirmed" &&
    (appointment.operation?.phase === "done" ||
      (appointment.operation?.phase === "failed" &&
        ["move", "cancel", "repair"].includes(
          appointment.operation.kind ?? "",
        )))
  );
}

const stamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
const escapeText = (value: string) =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[,;]/g, "\\$&");

function fold(line: string) {
  const encoder = new TextEncoder();
  let result = "",
    bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}
export function calendarFile(
  appointment: Appointment,
  lang: Locale,
  now: number,
) {
  if (!canExport(appointment) || !/^[a-zA-Z0-9_-]{1,64}$/.test(appointment.id))
    return null;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Overlap//Appointments//EN",
    "BEGIN:VEVENT",
    "UID:" + appointment.id + "@overlap.invalid",
    "DTSTAMP:" + stamp(now),
    "SEQUENCE:" + appointment.version,
    "DTSTART:" + stamp(appointment.start),
    "DTEND:" + stamp(appointment.start + appointment.duration * 60_000),
    "SUMMARY:" + escapeText(lang === "it" ? "Appuntamento" : "Appointment"),
    "STATUS:CONFIRMED",
  ];
  const external =
    appointment.meeting?.method === "custom_url" && appointment.meeting.url;
  if (appointment.meeting?.method === "in_person") {
    const location = [appointment.meeting.venue, appointment.meeting.address]
      .filter(Boolean)
      .join("\n");
    if (location) lines.push("LOCATION:" + escapeText(location));
    if (appointment.meeting.instructions)
      lines.push("DESCRIPTION:" + escapeText(appointment.meeting.instructions));
  } else if (external && validMeetingUrl(external))
    lines.push(
      "URL:" + new URL(external).href,
      "LOCATION:" + escapeText(external),
    );
  else if (
    appointment.meet &&
    /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(
      appointment.meet,
    )
  )
    lines.push("URL:" + appointment.meet);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
