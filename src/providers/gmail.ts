import { z } from "zod";
import { base64, bounded, encode } from "../runtime/security";
import { remote, retryAfter } from "./calendar";

export const gmailScope = "https://www.googleapis.com/auth/gmail.send";
export const mailScopes = ["openid", "email", gmailScope];
export function hasMailScopes(value?: string) {
  const actual = new Set(value?.split(/\s+/));
  return (
    actual.has("openid") &&
    actual.has(gmailScope) &&
    (actual.has("email") ||
      actual.has("https://www.googleapis.com/auth/userinfo.email"))
  );
}
const utf8 = new TextEncoder();
function header(value: string) {
  if (!value || /\p{Cc}/u.test(value)) throw Error("Invalid mail header");
  // Each RFC 2047 encoded word must fit in 75 ASCII characters. Split at code points.
  const chunks: string[] = [];
  let chunk = "";
  for (const char of value) {
    if (utf8.encode(chunk + char).length > 42) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  chunks.push(chunk);
  return chunks
    .map((c) => "=?UTF-8?B?" + base64(utf8.encode(c)) + "?=")
    .join("\r\n ");
}
export function mime(
  sender: string,
  name: string,
  to: string,
  msg: { subject: string; text: string; html: string },
  id: string,
) {
  if (
    ![sender, to].every(
      (v) => v.length <= 254 && z.email().safeParse(v).success,
    ) ||
    !z.uuid().safeParse(id).success
  )
    throw Error("Invalid mail envelope");
  const boundary = "overlap_" + crypto.randomUUID();
  const lines = [
    "From: " + header(name) + " <" + sender + ">",
    "To: " + to,
    "Subject: " + header(msg.subject),
    "Message-ID: <" + id + "@" + sender.split("@")[1] + ">",
    "Date: " + new Date().toUTCString(),
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    "",
  ];
  for (const [type, body] of [
    ["plain", msg.text],
    ["html", msg.html],
  ]) {
    lines.push(
      "--" + boundary,
      "Content-Type: text/" + type + "; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      ...(base64(utf8.encode(body.replace(/\r?\n/g, "\r\n"))).match(
        /.{1,76}/g,
      ) ?? []),
    );
  }
  lines.push("--" + boundary + "--", "");
  return encode(utf8.encode(lines.join("\r\n")));
}
export type SendResult =
  | { state: "accepted" | "failed" | "uncertain" | "reauth_required" }
  | { state: "retry"; after: number };
export async function transmit(
  token: string,
  raw: string,
): Promise<SendResult> {
  try {
    const r = await remote(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw }),
      },
    );
    if (r.ok) {
      const ack = JSON.parse(await bounded(r, 8192));
      return {
        state: typeof ack.id === "string" && ack.id ? "accepted" : "uncertain",
      };
    }
    if (r.status === 429) return { state: "retry", after: retryAfter(r) };
    if (r.status === 401) return { state: "reauth_required" };
    if (r.status === 403) {
      const error = JSON.parse(await bounded(r, 8192)).error;
      if (
        error?.errors?.some((e: { reason: string }) =>
          [
            "rateLimitExceeded",
            "userRateLimitExceeded",
            "dailyLimitExceeded",
          ].includes(e.reason),
        )
      )
        return {
          state: "retry",
          after: Math.max(Date.now() + 60000, retryAfter(r, true)),
        };
      return { state: "reauth_required" };
    }
    return {
      state: [400, 404, 413].includes(r.status) ? "failed" : "uncertain",
    };
  } catch {
    return { state: "uncertain" };
  }
}
