import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync } from "node:fs";
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);
const forbidden = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\bgh[pousr]_[A-Za-z0-9]{28,}\b/u,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/u,
  /\bAKIA[A-Z0-9]{16}\b/u,
  new RegExp("/" + "Users/[^/\\s]+/"),
  new RegExp("/" + "home/[^/\\s]+/"),
];
const failures = [];
for (const file of files) {
  if (
    /(^|\/)(?:\.env(?:$|\.)|\.dev\.vars|\.wrangler|node_modules|\.build|test-results)(?:$|\/)/.test(
      file,
    ) ||
    lstatSync(file).isSymbolicLink()
  ) {
    failures.push(file);
    continue;
  }
  const bytes = readFileSync(file);
  if (file.endsWith(".png")) {
    if (bytes.subarray(1, 4).toString() !== "PNG") failures.push(file);
    for (let p = 8; p + 12 <= bytes.length;) {
      const n = bytes.readUInt32BE(p),
        type = bytes.subarray(p + 4, p + 8).toString();
      if (["eXIf", "iTXt", "tEXt", "zTXt"].includes(type)) failures.push(file);
      p += n + 12;
    }
    continue;
  }
  const source = bytes.toString("utf8");
  if (forbidden.some((p) => p.test(source))) failures.push(file);
}
if (failures.length)
  throw Error("Review public content in: " + [...new Set(failures)].join(", "));
console.log("Inspected " + files.length + " repository paths.");
