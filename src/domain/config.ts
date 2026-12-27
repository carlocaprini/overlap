import { linkEmail, hostEmail } from "./email";
import { generatedMeeting, meetingSettings } from "./meeting";
import { z } from "zod";
import { Temporal } from "@js-temporal/polyfill";

export const locale = z.enum(["en", "it"]);
export const zone = z
  .string()
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value);
    } catch {
      return false;
    }
  }, "Expected an IANA timezone");
const date = z.iso.date();
const count = z.number().int().positive().max(10080).nullable();
export const limits = z.strictObject({
  dayCount: count,
  weekCount: count,
  dayMinutes: count,
  weekMinutes: count,
});
export const unlimited = {
  dayCount: null,
  weekCount: null,
  dayMinutes: null,
  weekMinutes: null,
};
const minute = z.number().int().min(0).max(1440);
const windowSchema = z
  .tuple([minute, minute])
  .refine(([a, b]) => a < 1440 && b > 0 && a !== b, "Empty window");
const windows = z.array(windowSchema).max(8);
export const week = z.array(windows).length(7);
const override = z
  .strictObject({ from: date, through: date, windows })
  .superRefine((row, context) => {
    if (row.from > row.through)
      context.addIssue({
        code: "custom",
        path: ["through"],
        message: "The end date must be on or after the start date.",
      });
    row.windows.forEach(([start, end], index) => {
      if (start > end)
        context.addIssue({
          code: "custom",
          path: ["windows", index],
          message:
            "A dated time window must end after it starts. Split overnight hours across dates.",
        });
    });
  });
const overrides = z
  .array(override)
  .max(64)
  .superRefine((rows, context) => {
    if (rows.length > 64) return;
    for (let i = 0; i < rows.length; i++) {
      const current = rows[i];
      for (let j = 0; j < i; j++) {
        const other = rows[j];
        if (
          (current.from === current.through) !==
            (other.from === other.through) ||
          current.from > other.through ||
          other.from > current.through
        )
          continue;
        const message = `Exception ${j + 1} (${other.from} – ${other.through}) overlaps exception ${i + 1} (${current.from} – ${current.through}). Adjust or remove one of these exceptions.`;
        for (const index of [j, i])
          context.addIssue({ code: "custom", path: [index, "from"], message });
        break;
      }
    }
  });
export const schedule = z.strictObject({
  weekly: week.nullable(),
  overrides,
  limits,
});
// A focus policy is private to the single host and does not inherit guest hours.
export const focusPolicySchema = z
  .strictObject({
    enabled: z.boolean(),
    destination: z
      .strictObject({
        provider: z.enum(["google", "icloud"]),
        id: z.string().min(1).max(500),
      })
      .nullable(),
    weekly: week,
    overrides: schedule.shape.overrides,
    dayCount: z.number().int().min(1).max(48),
    horizon: z.number().int().min(1).max(90),
    notice: z.number().int().min(0).max(129600),
    before: z.number().int().min(0).max(240),
    after: z.number().int().min(0).max(240),
  })
  .superRefine((policy, context) => {
    if (!policy.enabled) return;
    if (!policy.destination)
      context.addIssue({
        code: "custom",
        path: ["destination"],
        message: "Select a destination before enabling focus time.",
      });
    if (
      !policy.weekly.some((day) => day.length) &&
      !policy.overrides.some((row) => row.windows.length)
    )
      context.addIssue({
        code: "custom",
        path: ["weekly"],
        message: "Configure focus hours before enabling focus time.",
      });
  });
export function defaultFocusPolicy(): FocusPolicy {
  return {
    enabled: false,
    destination: null,
    weekly: Array.from({ length: 7 }, () => []),
    overrides: [],
    dayCount: 1,
    horizon: 30,
    notice: 0,
    before: 0,
    after: 0,
  };
}

export type FocusPolicy = z.infer<typeof focusPolicySchema>;

const short = z.string().trim().max(100);
const copy = z.strictObject({
  title: short,
  description: z.string().max(400),
  welcome: z.string().max(800),
  socialTitle: short,
  socialDescription: z.string().max(240),
  imageAlt: z.string().max(150),
  image: z.enum(["intersection", "horizon"]).nullable(),
});
const titlePlaceholder = /{{(?:host\.name|guest\.name)}}/g;
export const eventTitleTemplate = z
  .string()
  .trim()
  .max(200)
  .refine((value) => {
    const tokens = value.match(titlePlaceholder) ?? [];
    const literal = value.replace(titlePlaceholder, "");
    return (
      !/[{}\r\n]/.test(literal) && literal.length + tokens.length * 100 <= 1024
    );
  }, "Use only {{host.name}} and {{guest.name}} and keep the rendered title within 1024 characters.");
export function renderEventTitle(
  template: string,
  host: string,
  guest: string,
) {
  return template.replace(titlePlaceholder, (token) =>
    token === "{{host.name}}" ? host : guest,
  );
}
export const linkSchema = z
  .strictObject({
    slug: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(60)
      .nullable(),
    enabled: z.boolean(),
    confirmationEmail: linkEmail.optional(),
    text: z.strictObject({ en: copy, it: copy }),
    eventTitle: z
      .strictObject({
        en: eventTitleTemplate.default(""),
        it: eventTitleTemplate.default(""),
      })
      .optional(),
    shareLocale: locale,
    preview: z.boolean(),
    meeting: meetingSettings.default(generatedMeeting),
    note: z.boolean(),
    theme: z.strictObject({
      version: z.literal(1),
      preset: z.enum(["indigo", "plum", "apricot", "raspberry"]),
    }),
    duration: z.number().int().min(1).max(60),
    step: z.number().int().min(1).max(120),
    notice: z.number().int().min(0).max(129600),
    horizon: z.number().int().min(1).max(90),
    before: z.number().int().min(0).max(240),
    after: z.number().int().min(0).max(240),
    schedule,
  })
  .refine(
    (link) => Boolean(link.text.en.title || link.text.it.title),
    "Provide a title",
  );
const selected = z
  .array(z.string().min(1).max(500))
  .max(12)
  .refine((ids) => new Set(ids).size === ids.length);
export const calendars = z.strictObject({
  google: selected,
  icloud: selected,
  destination: z.string().min(1).max(500).nullable(),
});
export const profile = z.strictObject({
  name: short.min(1),
  locale,
  zone,
  retentionDays: z.number().int().min(1).max(365),
});
export const hostSchema = z.strictObject({
  confirmationEmail: hostEmail.optional(),
  profile,
  paused: z.boolean(),
  schedule: schedule.extend({ weekly: week }),
  calendars,
});
export const legacyFileSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    host: hostSchema,
    links: z
      .array(
        z.strictObject({
          id: z.uuid(),
          config: linkSchema,
          statistics: z.boolean().optional(),
        }),
      )
      .max(128),
  })
  .refine(
    (f) =>
      new Set(f.links.map((l) => l.id)).size === f.links.length &&
      new Set(f.links.map((l) => l.config.slug).filter(Boolean)).size ===
        f.links.filter((l) => l.config.slug).length,
    "Duplicate link",
  )
  .refine((f) => {
    // Preserve the v1 budget for links that use the implicit default.
    const compact = JSON.stringify(f, (key, value) =>
      key === "statistics" ||
      (key === "meeting" &&
        value.method === "google_meet" &&
        !value.allowGuestOverride)
        ? undefined
        : value,
    );
    return new TextEncoder().encode(compact).length <= 96000;
  }, "Configuration exceeds 96 KB");
export const focusFileSchema = z
  .strictObject({
    schemaVersion: z.literal(2),
    host: hostSchema.extend({ focus: focusPolicySchema }),
    links: legacyFileSchema.shape.links,
  })
  .refine((file) => {
    const { focus, ...host } = file.host;
    const destination = focus.destination;
    return (
      legacyFileSchema.safeParse({ schemaVersion: 1, host, links: file.links })
        .success &&
      (!destination ||
        host.calendars[destination.provider].includes(destination.id))
    );
  }, "Invalid legacy settings or focus destination not selected")
  .refine((file) => {
    const compact = JSON.stringify(file, (key, value) =>
      key === "statistics" ||
      (key === "meeting" &&
        value.method === "google_meet" &&
        !value.allowGuestOverride)
        ? undefined
        : value,
    );
    return new TextEncoder().encode(compact).length <= 128000;
  }, "Configuration exceeds 128 KB");
export const fileSchema = z
  .union([legacyFileSchema, focusFileSchema])
  .transform((value) =>
    value.schemaVersion === 2
      ? value
      : {
          ...value,
          schemaVersion: 2 as const,
          host: { ...value.host, focus: defaultFocusPolicy() },
        },
  );
export function upgradeFocusConfig(input: unknown) {
  return fileSchema.parse(input);
}
export type Config = z.infer<typeof fileSchema>;
export type Host = Config["host"];
export type Link = z.infer<typeof linkSchema>;
export type Schedule = z.infer<typeof schedule>;
export type Locale = z.infer<typeof locale>;
export const emptyCopy = {
  title: "",
  description: "",
  welcome: "",
  socialTitle: "",
  socialDescription: "",
  imageAlt: "",
  image: null,
};
export function defaultLink(): Link {
  return {
    slug: null,
    enabled: false,
    text: {
      en: { ...emptyCopy, title: "Meeting" },
      it: { ...emptyCopy, title: "Incontro" },
    },
    shareLocale: "en",
    preview: true,
    meeting: { ...generatedMeeting },
    note: false,
    theme: { version: 1, preset: "indigo" },
    duration: 30,
    step: 15,
    notice: 1440,
    horizon: 30,
    before: 0,
    after: 0,
    schedule: { weekly: null, overrides: [], limits: { ...unlimited } },
  };
}
export function emptyConfig(): Config {
  return {
    schemaVersion: 2,
    host: {
      focus: defaultFocusPolicy(),
      profile: { name: "Host", zone: "UTC", locale: "en", retentionDays: 90 },
      paused: true,
      schedule: {
        weekly: Array.from({ length: 7 }, () => []),
        overrides: [],
        limits: { ...unlimited },
      },
      calendars: { google: [], icloud: [], destination: null },
    },
    links: [],
  };
}
export function translate(link: Link, lang: Locale) {
  const local = link.text[lang],
    other = link.text[lang === "en" ? "it" : "en"];
  const copy = Object.fromEntries(
    Object.entries(local).map(([k, v]) => [
      k,
      v || other[k as keyof typeof other] || "",
    ]),
  ) as Record<keyof typeof local, string>;
  // Prefer presentation in the requested language before borrowing another locale.
  return {
    ...copy,
    socialTitle:
      local.socialTitle || local.title || copy.socialTitle || copy.title,
    socialDescription:
      local.socialDescription ||
      local.description ||
      copy.socialDescription ||
      copy.description,
    imageAlt: local.imageAlt || local.title || copy.imageAlt || copy.title,
  };
}
// Keep the event title in its original booking language for later provider operations.
export function bookingPresentation(
  link: Link,
  name: string,
  language: Locale,
) {
  function copy(lang: Locale) {
    const { title, welcome, description } = translate(link, lang);
    return { title, welcome, description };
  }
  const localized = { en: copy("en"), it: copy("it") };
  return {
    name,
    title: localized[language].title,
    localized,
    theme: link.theme,
  };
}
export function mergePatch(original: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const merged: Record<string, unknown> = Object.assign(
    Object.create(null),
    original,
  );
  for (const [k, v] of Object.entries(patch))
    merged[k] = mergePatch(merged[k], v);
  return merged;
}
export function localDate(ms: number, timeZone: string) {
  return Temporal.Instant.fromEpochMilliseconds(ms)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
}

export function invitationPath(
  key: string,
  slug: string | null,
  language?: Locale,
) {
  return (
    "/b/" +
    encodeURIComponent(key) +
    (slug ? "/" + encodeURIComponent(slug) : "") +
    (language ? "?lang=" + language : "")
  );
}
