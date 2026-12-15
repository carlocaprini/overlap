import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
const meta = JSON.parse(readFileSync(".build/bundle-meta.json", "utf8")),
  packages = new Map();
for (const input of Object.keys(meta.inputs)) {
  if (!input.includes("node_modules/")) continue;
  let dir = dirname(resolve(input));
  while (dir.includes("node_modules") && !existsSync(join(dir, "package.json")))
    dir = dirname(dir);
  if (!dir.includes("node_modules")) continue;
  let pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  while (!pkg.name && dir.includes("node_modules")) {
    dir = dirname(dir);
    if (existsSync(join(dir, "package.json")))
      pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  }
  if (!pkg.name || !dir.includes("node_modules")) continue;
  const name = pkg.name + "@" + pkg.version;
  if (packages.has(name)) continue;
  const licenses = readdirSync(dir).filter((p) =>
    /^(licen[cs]e|copying|notice)(\.|$)/i.test(p),
  );
  const licenseText =
    name === "@nodable/entities@3.1.0"
      ? readFileSync("docs/licenses/nodable-entities.txt", "utf8")
      : licenses.map((p) => readFileSync(join(dir, p), "utf8")).join("\n");
  if (!licenseText)
    throw Error(
      "Missing packaged license: " +
        name +
        " in " +
        relative(process.cwd(), dir),
    );
  packages.set(name, name + " (" + pkg.license + ")\n" + licenseText);
}
mkdirSync("dist/licenses", { recursive: true });
writeFileSync(
  "dist/licenses/worker.txt",
  [...packages.values()].sort().join("\n\n"),
);
for (const name of readdirSync("docs/licenses"))
  copyFileSync("docs/licenses/" + name, "dist/licenses/" + name);
