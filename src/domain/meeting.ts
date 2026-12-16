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
export const meetingSettings = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("google_meet"),
    allowGuestOverride: z.boolean(),
  }),
  z.strictObject({
    method: z.literal("custom_url"),
    allowGuestOverride: z.boolean(),
    url: meetingUrl,
  }),
]);
export type MeetingSettings = z.infer<typeof meetingSettings>;
export type MeetingView = {
  method: MeetingSettings["method"];
  source: "host_default" | "guest_override";
  url?: string;
};
export function publicMeeting({ method, allowGuestOverride }: MeetingSettings) {
  return { method, allowGuestOverride };
}
