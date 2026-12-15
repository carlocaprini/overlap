import type { Locale } from "../domain/config";

interface Appointment {
  id: string;
  state: string;
  start: number;
  duration: number;
  meet?: string;
  version: number;
  operation?: { phase: string; kind?: string };
}

export function canExport(appointment: Appointment) {
  return (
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

// Fields are generated locally from ASCII constants, timestamps and opaque identifiers.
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
  if (
    appointment.meet &&
    /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(
      appointment.meet,
    )
  )
    lines.push("URL:" + appointment.meet);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return (
    lines
      .map((line) =>
        line.length > 75 ? line.slice(0, 75) + "\r\n " + line.slice(75) : line,
      )
      .join("\r\n") + "\r\n"
  );
}
