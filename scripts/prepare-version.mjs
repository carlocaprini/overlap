import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  mkdtempSync,
  symlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const run = (bin, args, cwd = process.cwd()) =>
  execFileSync(bin, args, { cwd, encoding: "utf8" }).trim();
const git = (...args) => run("git", args),
  gh = (...args) => run("gh", args);
const branch = "changeset-release/main",
  base = git("rev-parse", "HEAD");
const files = [
  ".changeset",
  "CHANGELOG.md",
  "package.json",
  "package-lock.json",
];
function generatedTree(cwd) {
  run("npm", ["run", "version:prepare"], cwd);
  run("git", ["add", "--", ...files], cwd);
  return run("git", ["write-tree"], cwd);
}
// Reproduce the generated tree at its recorded main parent before adopting an existing branch.
function verifyPrevious(commit, dir) {
  const parent = git("rev-parse", commit + "^1");
  git("merge-base", "--is-ancestor", parent, base);
  if (
    git("show", "-s", "--format=%s%n%ae", commit) !==
    "chore: prepare version\nrelease@overlap.invalid"
  )
    throw Error("Unexpected version commit");
  git("worktree", "add", "--detach", dir, parent);
  try {
    symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
    if (generatedTree(dir) !== git("rev-parse", commit + "^{tree}"))
      throw Error("Version branch contains unrelated changes");
  } finally {
    git("worktree", "remove", "--force", dir);
  }
}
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
const temp = mkdtempSync(join(tmpdir(), "overlap-version-"));
try {
  const prs = JSON.parse(
    gh(
      "pr",
      "list",
      "--state",
      "open",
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
  const pr = prs[0];
  if (
    prs.length > 1 ||
    (pr &&
      (pr.isCrossRepository ||
        !["github-actions[bot]", "app/github-actions"].includes(
          pr.author.login,
        ) ||
        pr.headRefOid !== remote))
  )
    throw Error("Unexpected version pull request");
  if (remote) {
    git("fetch", "origin", "refs/heads/" + branch);
    if (git("rev-parse", "FETCH_HEAD") !== remote)
      throw Error("Version branch changed");
    verifyPrevious(remote, join(temp, "previous"));
  }
  if (pr && !pr.isDraft) {
    gh("pr", "ready", String(pr.number), "--undo");
    if (
      !JSON.parse(gh("pr", "view", String(pr.number), "--json", "isDraft"))
        .isDraft
    )
      throw Error("Draft required");
  }
  const tree = generatedTree(process.cwd()),
    version = JSON.parse(readFileSync("package.json", "utf8")).version;
  if (!remote || tree !== git("rev-parse", remote + "^{tree}")) {
    git("config", "user.name", "Overlap release automation");
    git("config", "user.email", "release@overlap.invalid");
    const commit = git(
      "commit-tree",
      tree,
      "-p",
      base,
      ...(remote ? ["-p", remote] : []),
      "-m",
      "chore: prepare version",
    );
    git("push", "origin", commit + ":refs/heads/" + branch);
  }
  if (pr) gh("pr", "edit", String(pr.number), "--title", "Release v" + version);
  else {
    const body = join(temp, "description.md");
    writeFileSync(
      body,
      "Review the version, compatibility evidence and changelog before approving publication. See docs/release.md.\n",
    );
    gh(
      "pr",
      "create",
      "--draft",
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      "Release v" + version,
      "--body-file",
      body,
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
