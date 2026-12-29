import { z } from "zod";
import { validMeetingUrl } from "./meeting";
import type { MeetingView } from "./meeting";

export const variables = [
  "guest.name",
  "host.name",
  "booking.title",
  "booking.date",
  "booking.time",
  "booking.duration",
  "booking.timezone",
] as const;
type Values = Record<(typeof variables)[number], string>;
type Language = "en" | "it";
const placeholder = /\{\{([\w.]+)\}\}/g;
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
function validVariables(s: string) {
  return !/[{}]/.test(
    s.replace(placeholder, (m, key) =>
      variables.some((v) => v === key) ? "" : m,
    ),
  );
}
const header = z
  .string()
  .max(160)
  .refine((v) => !/\p{Cc}/u.test(v), "Use one line.");
const subject = header.refine(
  validVariables,
  "Unknown or incomplete placeholder.",
);
function expand(s: string, values: Values) {
  return s.replace(placeholder, (_, key: keyof Values) => values[key]);
}

// Parse authored markup first. Replacements can only contribute literal text.
function paragraph(source: string, values?: Values) {
  const pattern =
    /(\[([^[\]\n]+)\]\(([^()\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*)/g;
  let html = "",
    text = "",
    pos = 0;
  function literal(s: string) {
    if (/[<>{}\[\]]/.test(s.replace(placeholder, "")) || !validVariables(s))
      throw Error("Invalid confirmation template");
    return values ? expand(s, values) : s;
  }
  function plain(s: string) {
    const v = literal(s);
    html += escape(v).replaceAll("\n", "<br>");
    text += v;
  }
  for (const match of source.matchAll(pattern)) {
    plain(source.slice(pos, match.index));
    const label = literal(match[2] ?? match[4] ?? match[5]);
    if (match[2] !== undefined) {
      if (source[match.index - 1] === "!" || !validMeetingUrl(match[3]))
        throw Error("Use an HTTPS link.");
      html += '<a href="' + escape(match[3]) + '">' + escape(label) + "</a>";
      text += label + " (" + match[3] + ")";
    } else {
      const tag = match[4] === undefined ? "em" : "strong";
      html += "<" + tag + ">" + escape(label) + "</" + tag + ">";
      text += label;
    }
    pos = match.index + match[0].length;
  }
  plain(source.slice(pos));
  return { html: "<p>" + html + "</p>", text };
}
const markdown = z
  .string()
  .max(3000)
  .refine((s) => {
    if (/\p{Cc}/u.test(s.replaceAll("\n", ""))) return false;
    try {
      paragraph(s);
      return true;
    } catch {
      return false;
    }
  }, "Use simple text, emphasis, approved placeholders and HTTPS links.");
const localized = <S extends z.ZodString | z.ZodType<string>>(value: S) =>
  z.strictObject({ en: value.optional(), it: value.optional() });
export const linkEmail = z.strictObject({
  enabled: z.boolean(),
  subject: localized(subject).optional(),
  body: localized(markdown).optional(),
});
export const hostEmail = linkEmail.extend({
  senderName: header.optional(),
  signature: markdown.optional(),
  signatures: localized(markdown).optional(),
});
export type HostEmail = z.infer<typeof hostEmail>;
export type LinkEmail = z.infer<typeof linkEmail>;
const words = {
  en: {
    subject: "Booking confirmed",
    body: "Hello {{guest.name}},\n\nYour booking with {{host.name}} is confirmed.",
    join: "Join meeting",
    missing: "The meeting link is unavailable. Check your booking for updates.",
    manage: "Manage booking",
  },
  it: {
    subject: "Prenotazione confermata",
    body: "Ciao {{guest.name}},\n\nLa tua prenotazione con {{host.name}} è confermata.",
    join: "Partecipa all’incontro",
    missing:
      "Il link per l’incontro non è disponibile. Controlla la prenotazione per gli aggiornamenti.",
    manage: "Gestisci prenotazione",
  },
};
export function emailTemplate(
  host: HostEmail | undefined,
  link: LinkEmail | undefined,
  lang: Language,
) {
  return {
    subject:
      (link?.subject?.[lang] ?? host?.subject?.[lang])?.trim() ||
      words[lang].subject,
    body: link?.body?.[lang] ?? host?.body?.[lang] ?? words[lang].body,
    signature: host?.signatures?.[lang] ?? host?.signature ?? "",
    senderName: host?.senderName?.trim() ?? "",
  };
}
export type Template = ReturnType<typeof emailTemplate>;
export interface EmailDetails {
  lang: Language;
  name: string;
  host: string;
  title: string;
  zone: string;
  start: number;
  duration: number;
  manage: string;
  meet?: string;
  meeting?: MeetingView;
}
export function renderEmail(template: Template, d: EmailDetails) {
  const w = words[d.lang],
    opts = { timeZone: d.zone };
  const date = new Intl.DateTimeFormat(d.lang, {
    ...opts,
    dateStyle: "long",
  }).format(d.start);
  const clock = new Intl.DateTimeFormat(d.lang, {
    ...opts,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const time =
    clock.format(d.start) + " – " + clock.format(d.start + d.duration * 60000);
  const duration = new Intl.NumberFormat(d.lang, {
    style: "unit",
    unit: "minute",
    unitDisplay: "long",
  }).format(d.duration);
  const values: Values = {
    "guest.name": d.name,
    "host.name": d.host,
    "booking.title": d.title,
    "booking.date": date,
    "booking.time": time,
    "booking.duration": duration,
    "booking.timezone": d.zone,
  };
  const sections: { text: string; html: string }[] = [];
  function content(s: string) {
    for (const p of s.trim().split(/\n\s*\n/))
      if (p) sections.push(paragraph(p, values));
  }
  function action(label: string, url: string) {
    sections.push({
      text: label + ": " + url,
      html: '<p><a href="' + escape(url) + '">' + escape(label) + "</a></p>",
    });
  }
  content(template.body);
  const details = [d.title, date, time + " · " + d.zone, duration];
  sections.push({
    text: details.join("\n"),
    html: "<p>" + details.map(escape).join("<br>") + "</p>",
  });
  if (d.meeting?.method === "in_person") {
    const labels =
      d.lang === "it"
        ? ["Luogo", "Indirizzo", "Indicazioni per l’arrivo"]
        : ["Venue", "Address", "Arrival instructions"];
    const fields = [d.meeting.venue, d.meeting.address, d.meeting.instructions];
    fields.forEach((value, index) => {
      if (value)
        sections.push({
          text: labels[index] + ": " + value,
          html:
            "<p>" +
            escape(labels[index] + ": " + value).replaceAll("\n", "<br>") +
            "</p>",
        });
    });
  } else if (d.meet && validMeetingUrl(d.meet)) action(w.join, d.meet);
  else sections.push({ text: w.missing, html: "<p>" + w.missing + "</p>" });
  action(w.manage, d.manage);
  content(template.signature);
  const result = {
    subject: expand(template.subject, values).trim() || w.subject,
    text: sections.map((p) => p.text).join("\n\n"),
    html: sections.map((p) => p.html).join("\n"),
  };
  if (
    /\p{Cc}/u.test(result.subject) ||
    result.subject.length > 512 ||
    new TextEncoder().encode(result.html + result.text).length > 65536
  )
    throw Error("Confirmation exceeds message limits");
  return result;
}
export function sampleEmail(template: Template, lang: Language, join: boolean) {
  return renderEmail(template, {
    lang,
    name: "Alex Green",
    host: "Sam Moreno",
    title: lang === "en" ? "Planning session" : "Incontro di pianificazione",
    zone: "Europe/Rome",
    start: Date.UTC(2030, 5, 4, 12),
    duration: 30,
    manage: "https://example.invalid/manage#sample",
    meet: join ? "https://example.invalid/meeting" : undefined,
  });
}
