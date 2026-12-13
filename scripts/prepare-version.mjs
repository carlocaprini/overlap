import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
const run = (bin, args) => execFileSync(bin, args, { encoding: "utf8" }).trim();
const git = (...args) => run("git", args),
  gh = (...args) => run("gh", args);
const branch = "changeset-release/main",
  base = git("rev-parse", "HEAD");
if (
  process.env.GITHUB_REF !== "refs/heads/main" ||
  base !== process.env.GITHUB_SHA
)
  throw Error("Expected the integrated main commit");
if (git("rev-parse", "origin/main") !== base) {
  console.log("Newer main is already available.");
  process.exit(0);
}
if (
  !readdirSync(".changeset").some((p) => p.endsWith(".md") && p !== "README.md")
) {
  console.log("No version changes requested.");
  process.exit(0);
}
const prs = JSON.parse(
  gh(
    "pr",
    "list",
    "--head",
    branch,
    "--base",
    "main",
    "--json",
    "number,isDraft,headRefOid,author,isCrossRepository",
  ),
);
const remote = git(
  "ls-remote",
  "--heads",
  "origin",
  "refs/heads/" + branch,
).split(/\s/)[0];
if (remote) {
  if (
    prs.length !== 1 ||
    prs[0].headRefOid !== remote ||
    prs[0].isCrossRepository ||
    !["github-actions[bot]", "app/github-actions"].includes(prs[0].author.login)
  )
    throw Error("Version branch requires reconciliation");
  if (!prs[0].isDraft) gh("pr", "ready", String(prs[0].number), "--undo");
  if (
    !JSON.parse(gh("pr", "view", String(prs[0].number), "--json", "isDraft"))
      .isDraft
  )
    throw Error("Version draft required");
  if (git("log", "-1", "--format=%s", remote) !== "chore: prepare version")
    throw Error("Version branch contains manual edits");
}
run("npm", ["run", "version:prepare"]);
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
git(
  "add",
  "--",
  ".changeset",
  "CHANGELOG.md",
  "package.json",
  "package-lock.json",
);
const tree = git("write-tree");
if (remote && tree === git("rev-parse", remote + "^{tree}")) {
  console.log("Version draft is current.");
  process.exit(0);
}
git("config", "user.name", "Overlap release automation");
git("config", "user.email", "release@overlap.invalid");
const parents = ["-p", base, ...(remote ? ["-p", remote] : [])];
const commit = git(
  "commit-tree",
  tree,
  ...parents,
  "-m",
  "chore: prepare version",
);
git("push", "origin", commit + ":refs/heads/" + branch);
const title = "Release v" + version,
  body =
    "Review the version, compatibility evidence and changelog before approving publication. See docs/release.md.";
if (!remote)
  gh(
    "pr",
    "create",
    "--draft",
    "--base",
    "main",
    "--head",
    branch,
    "--title",
    title,
    "--body",
    body,
  );
else gh("pr", "edit", String(prs[0].number), "--title", title);
