export class Fault extends Error {
  constructor(
    public code: string,
    public status = 400,
    public retryAfterSeconds?: number,
  ) {
    super(code);
  }
}
export function check(
  value: unknown,
  code: string,
  status = 400,
): asserts value {
  if (!value) throw new Fault(code, status);
}
const utf8 = new TextEncoder();
export function base64(v: ArrayBuffer | Uint8Array) {
  const bytes = v instanceof Uint8Array ? v : new Uint8Array(v);
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}
export function encode(v: ArrayBuffer | Uint8Array) {
  return base64(v).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const decode = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
export const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
export async function digest(s: string) {
  return encode(await crypto.subtle.digest("SHA-256", utf8.encode(s)));
}
function keyring(secret: string) {
  check(secret, "setup_required", 503);
  const ring: { active: string; keys: Record<string, string> } =
    secret.startsWith("{")
      ? JSON.parse(secret)
      : { active: "initial", keys: { initial: secret } };
  check(
    /^[A-Za-z0-9_-]{1,24}$/.test(ring.active) &&
      Object.hasOwn(ring.keys, ring.active),
    "invalid_keyring",
    503,
  );
  return ring;
}
function selected(secret: string, id: string) {
  const ring = keyring(secret);
  check(Object.hasOwn(ring.keys, id), "key_unavailable", 503);
  const key = decode(ring.keys[id]);
  check(key.length === 32, "invalid_keyring", 503);
  return key;
}
export function validSetup(env: {
  OWNER_VERIFIER?: string;
  CREDENTIAL_KEY: string;
  CAPABILITY_KEY: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  LOCAL_FIXTURES?: string;
}) {
  try {
    const keys = [env.CREDENTIAL_KEY, env.CAPABILITY_KEY].map((v) =>
      encode(selected(v, keyring(v).active)),
    );
    return (
      keys[0] !== keys[1] &&
      /^scrypt1\.[\w-]{22}\.[\w-]{43}$/.test(env.OWNER_VERIFIER ?? "") &&
      Boolean(
        env.GOOGLE_CLIENT_ID &&
        env.GOOGLE_CLIENT_SECRET &&
        env.TURNSTILE_SITE_KEY &&
        env.TURNSTILE_SECRET &&
        env.LOCAL_FIXTURES !== "true",
      )
    );
  } catch {
    return false;
  }
}
export function capabilitySalt(secret: string) {
  return keyring(secret).active + "." + random();
}
export async function capability(secret: string, id: string, salt: string) {
  check(secret, "setup_required", 503);
  const key = await crypto.subtle.importKey(
    "raw",
    selected(secret, salt.includes(".") ? salt.split(".")[0] : "initial"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return encode(
    await crypto.subtle.sign(
      "HMAC",
      key,
      utf8.encode("manage:v1:" + id + ":" + salt),
    ),
  );
}
async function cipher(secret: string, id: string) {
  return crypto.subtle.importKey(
    "raw",
    selected(secret, id),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}
export async function seal(secret: string, context: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    id = keyring(secret).active;
  return [
    "v1",
    id,
    encode(iv),
    encode(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          additionalData: utf8.encode(context + ":" + id),
        },
        await cipher(secret, id),
        utf8.encode(JSON.stringify(value)),
      ),
    ),
  ].join(".");
}
export async function unseal<T>(
  secret: string,
  context: string,
  text: string,
): Promise<T> {
  const [v, id, iv, body, ...extra] = text.split(".");
  check(v === "v1" && !extra.length && Boolean(body), "invalid_envelope");
  return JSON.parse(
    new TextDecoder().decode(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: decode(iv),
          additionalData: utf8.encode(context + ":" + id),
        },
        await cipher(secret, id),
        decode(body),
      ),
    ),
  );
}
export class PasswordGate {
  private active = false;
  async verify(work: () => Promise<boolean>) {
    check(!this.active, "rate_limited", 429);
    this.active = true;
    try {
      return await work();
    } finally {
      this.active = false;
    }
  }
}
export async function verifyPassword(
  verifier: string | undefined,
  password: string,
) {
  if (!verifier || password.length > 256) return false;
  const [version, salt, hash] = verifier.split(".");
  if (version !== "scrypt1" || !salt || !hash) return false;
  const { scrypt, timingSafeEqual } = await import("node:crypto");
  const expected = decode(hash);
  if (expected.length !== 32 || decode(salt).length !== 16) return false;
  const actual = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      decode(salt),
      32,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (e, result) => (e ? reject(e) : resolve(result)),
    ),
  );
  return timingSafeEqual(actual, expected);
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
export async function bounded(source: Request | Response, max: number) {
  check(
    Number(source.headers.get("content-length") || 0) <= max,
    "too_large",
    413,
  );
  const reader = source.body?.getReader();
  if (!reader) return "";
  let size = 0,
    text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Fault("too_large", 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
