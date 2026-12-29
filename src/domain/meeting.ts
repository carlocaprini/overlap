import { z } from "zod";

export function validMeetingUrl(input: string) {
  const value = input.trim();
  if (
    /[\p{Cc}\p{Cs}]/u.test(input) ||
    !/^https:\/\/[^/\\?#@\s]+(?:[/?#]|$)/i.test(value) ||
    /[\s\\<>"{}|`^]/u.test(value) ||
    /%(?![\da-f]{2})/i.test(value) ||
    new TextEncoder().encode(value).length > 2048
  )
    return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
    return false;
  }
}

export const meetingUrl = z
  .string()
  .refine(
    validMeetingUrl,
    "Enter an absolute HTTPS meeting URL without credentials.",
  )
  .transform((value) => value.trim());
export const generatedMeeting = {
  method: "google_meet" as const,
  allowGuestOverride: false,
};

// Keep physical locations as plain text. Count Unicode code points rather than
// UTF-16 code units so the limits apply consistently to supplementary symbols.
function locationText(max: number, multiline = false) {
  return z
    .string()
    .refine(
      (value) =>
        !/[\p{Cc}\p{Cs}]/u.test(multiline ? value.replaceAll("\n", "") : value),
      "Enter plain text without control characters.",
    )
    .transform((value) => value.trim())
    .refine((value) => Array.from(value).length <= max, "Text is too long.");
}
const optionalLocationText = (max: number, multiline = false) =>
  locationText(max, multiline)
    .optional()
    .transform((value) => value || undefined);

const inPersonVariant = z.strictObject({
  method: z.literal("in_person"),
  address: locationText(300).refine(Boolean, "Enter an address."),
  venue: optionalLocationText(120),
  instructions: optionalLocationText(1000, true),
});
const stripEmptyLocation = <
  T extends { venue?: string; instructions?: string },
>(
  value: T,
): T => {
  if (value.venue === undefined) delete value.venue;
  if (value.instructions === undefined) delete value.instructions;
  return value;
};
export const inPersonMeeting = inPersonVariant.transform(stripEmptyLocation);
export const meetingSettings = z
  .discriminatedUnion("method", [
    z.strictObject({
      method: z.literal("google_meet"),
      allowGuestOverride: z.boolean(),
    }),
    z.strictObject({
      method: z.literal("custom_url"),
      allowGuestOverride: z.boolean(),
      url: meetingUrl,
    }),
    inPersonVariant,
  ])
  .transform((value) =>
    value.method === "in_person" ? stripEmptyLocation(value) : value,
  );
export type MeetingSettings = z.infer<typeof meetingSettings>;
export type MeetingView = {
  method: MeetingSettings["method"];
  source: "host_default" | "guest_override";
  url?: string;
  venue?: string;
  address?: string;
  instructions?: string;
};
export function publicMeeting(meeting: MeetingSettings) {
  if (meeting.method === "in_person")
    return {
      method: meeting.method,
      address: meeting.address,
      ...(meeting.venue ? { venue: meeting.venue } : {}),
      ...(meeting.instructions ? { instructions: meeting.instructions } : {}),
      allowGuestOverride: false as const,
    };
  return {
    method: meeting.method,
    allowGuestOverride: meeting.allowGuestOverride,
  };
}
