import { randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
if (/[\r\n]/.test(password)) {
  console.error("Provide a single-line password without embedded line breaks");
  process.exit(1);
}
if (password.length < 16 || password.length > 256)
  throw Error("Provide a password of 16 to 256 characters via stdin");
const salt = randomBytes(16);
console.log(
  [
    "scrypt1",
    salt.toString("base64url"),
    scryptSync(password, salt, 32, {
      N: 32768,
      r: 8,
      p: 3,
      maxmem: 64 * 1024 * 1024,
    }).toString("base64url"),
  ].join("."),
);
