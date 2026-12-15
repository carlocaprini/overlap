import { randomBytes, scryptSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
const testing = process.argv.includes("--test");
const root = testing
  ? mkdtempSync(join(tmpdir(), "overlap-test-"))
  : ".wrangler/synthetic";
mkdirSync(root, { recursive: true, mode: 0o700 });
const port = testing ? Number(process.env.OVERLAP_TEST_PORT || 8791) : 8787,
  origin = "http://127.0.0.1:" + port;
const file = join(root, ".dev.vars"),
  passwordFile = join(root, "owner-password");
if (!existsSync(file)) {
  const password = testing
    ? process.env.OVERLAP_TEST_PASSWORD
    : randomBytes(24).toString("base64url");
  if (!password) throw Error("Missing ephemeral test password");
  const salt = randomBytes(16),
    hash = scryptSync(password, salt, 32, {
      N: 32768,
      r: 8,
      p: 3,
      maxmem: 64 * 1024 * 1024,
    });
  const settings = {
    PUBLIC_ORIGIN: origin,
    LOCAL_FIXTURES: "true",
    OWNER_VERIFIER: [
      "scrypt1",
      salt.toString("base64url"),
      hash.toString("base64url"),
    ].join("."),
    CREDENTIAL_KEY: randomBytes(32).toString("base64url"),
    CAPABILITY_KEY: randomBytes(32).toString("base64url"),
  };
  writeFileSync(
    file,
    Object.entries(settings)
      .map(([k, v]) => k + "=" + v)
      .join("\n") + "\n",
    { mode: 0o600 },
  );
  if (!testing) writeFileSync(passwordFile, password + "\n", { mode: 0o600 });
}
if (!testing)
  console.log("Synthetic Control Center password file: " + passwordFile);
const args = [
  "dev",
  "--local",
  "--ip",
  "127.0.0.1",
  "--port",
  String(port),
  "--persist-to",
  join(root, "state"),
  "--show-interactive-dev-session=false",
];
const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
const { resolve } = await import("node:path");
config.main = resolve(testing ? ".build/worker.js" : config.main);
config.assets.directory = resolve("dist");
config.vars = { PUBLIC_ORIGIN: origin };
const cfg = join(root, "worker.json");
writeFileSync(cfg, JSON.stringify(config));
const child = spawn(
  resolve("node_modules/.bin/wrangler"),
  [...args, ...(testing ? ["--no-bundle"] : []), "--config", cfg],
  { stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => {
  if (testing) rmSync(root, { recursive: true, force: true });
  process.exit(code ?? 0);
});
