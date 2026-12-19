import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { verifyPassword } from "../src/runtime/security";

function generate(input: string) {
  const result = spawnSync(process.execPath, ["scripts/verifier.mjs"], {
    input,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}

test("single-line stdin credentials authenticate with or without a terminal line ending", async () => {
  const password = " é!" + randomBytes(16).toString("hex") + " 🐢 ";
  for (const delimiter of ["", "\n", "\r\n"]) {
    const { status, stderr, stdout } = generate(password + delimiter);
    assert.equal(status, 0);
    assert.equal(stderr, "");
    assert.ok(await verifyPassword(stdout.trimEnd(), password));
  }
});

test("verifier rejects embedded or excess line breaks without emitting private input", () => {
  const marker = randomBytes(16).toString("hex");
  for (const part of [
    "\rinside",
    "\ninside",
    "\r\ninside",
    "\n\n",
    "\r\n\r\n",
    "\r",
  ]) {
    const { status, stderr, stdout } = generate(marker + part);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /single-line password/);
    assert.ok(!stderr.includes(marker));
  }
});
