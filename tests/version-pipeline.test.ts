import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  cpSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
test("local version pipeline resumes interrupted PR creation and advances a retained merged branch", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "overlap-pipeline-")),
    work = join(dir, "checkout"),
    bare = join(dir, "remote.git"),
    bin = join(dir, "bin"),
    calls = join(dir, "calls");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(work);
  mkdirSync(bin);
  mkdirSync(join(work, "scripts"));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Overlap release automation",
    GIT_COMMITTER_EMAIL: "release@overlap.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    npm_config_offline: "true",
    npm_config_audit: "false",
    PATH: bin + ":" + process.env.PATH,
  };
  const run = (cmd: string, args: string[], extra = {}) =>
    execFileSync(cmd, args, {
      cwd: work,
      env: { ...env, ...extra },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const git = (...args: string[]) => run("git", args);
  git("init", "--bare", "--initial-branch=main", bare);
  git("init", "--initial-branch=main");
  git("remote", "add", "origin", bare);
  mkdirSync(join(work, ".changeset"));
  for (const p of [
    ".changeset/config.json",
    "package.json",
    "package-lock.json",
    "scripts/prepare-version.mjs",
  ])
    cpSync(resolve(p), join(work, p), { recursive: true });
  writeFileSync(
    join(work, ".changeset", "fixture.md"),
    '---\n"overlap-scheduler": minor\n---\n\nPrepare the fixture.\n',
  );
  for (const filename of ["package.json", "package-lock.json"]) {
    const path = join(work, filename),
      data = JSON.parse(readFileSync(path, "utf8"));
    data.version = "0.0.0";
    if (data.packages) data.packages[""].version = data.version;
    writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  }
  symlinkSync(resolve("node_modules"), join(work, "node_modules"), "dir");
  writeFileSync(join(work, ".gitignore"), "node_modules\n");
  git("add", ".");
  git("commit", "-m", "Add initial candidate");
  git("push", "-u", "origin", "main");
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const fs=require("node:fs"),args=process.argv.slice(2);
if(args[0]==="pr" && args[1]==="list"){console.log("[]");process.exit(0);}
if(args[0]==="pr" && args[1]==="create"){if(process.env.FAIL_CREATE==="yes")process.exit(1);fs.appendFileSync(process.env.TEST_CALLS,args[args.indexOf("--title")+1]+"\\n");process.exit(0);}
process.exit(2);`,
    { mode: 0o755 },
  );
  const prepare = (fail = false) =>
    run(process.execPath, ["scripts/prepare-version.mjs"], {
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: git("rev-parse", "HEAD"),
      GITHUB_EVENT_NAME: "workflow_dispatch",
      TEST_CALLS: calls,
      FAIL_CREATE: fail ? "yes" : "no",
      GIT_AUTHOR_NAME: "Overlap release automation",
      GIT_AUTHOR_EMAIL: "release@overlap.invalid",
    });
  // Manual preparation only accepts the current integrated main commit.
  for (const extra of [
    { GITHUB_REF: "refs/heads/feature", GITHUB_SHA: git("rev-parse", "HEAD") },
    { GITHUB_REF: "refs/heads/main", GITHUB_SHA: "f".repeat(40) },
  ]) {
    assert.throws(() =>
      run(process.execPath, ["scripts/prepare-version.mjs"], {
        ...extra,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        TEST_CALLS: calls,
      }),
    );
  }
  const fresh = () => {
    git("restore", "--source=HEAD", "--staged", "--worktree", ".");
  };
  assert.throws(() => prepare(true));
  fresh();
  git("fetch", "origin");
  const initial = git("rev-parse", "origin/changeset-release/main");
  prepare();
  fresh();
  assert.equal(git("rev-parse", "origin/changeset-release/main"), initial);
  git("merge", "--ff-only", initial);
  git("push", "origin", "main");
  writeFileSync(
    join(work, ".changeset", "update.md"),
    '---\n"overlap-scheduler": patch\n---\n\nUpdate the installation.\n',
  );
  git("add", ".changeset/update.md");
  git("commit", "-m", "Update installation");
  git("push", "origin", "main");
  prepare();
  assert.equal(readFileSync(calls, "utf8"), "Release v0.1.0\nRelease v0.1.1\n");
});
