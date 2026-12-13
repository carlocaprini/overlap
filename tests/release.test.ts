import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error The release guard is a standalone Node module used before installing packages.
import { verifyAuthority } from "../scripts/publish.mjs";
const sha = "a".repeat(40),
  repo = "example/overlap",
  version = "0.1.0",
  env = {
    CANDIDATE: sha,
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: sha,
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_ACTOR: "owner",
    GITHUB_REPOSITORY_OWNER: "owner",
    GITHUB_TRIGGERING_ACTOR: "owner",
  };
const pr = {
  merged: true,
  base: { ref: "main", repo: { full_name: repo } },
  head: { ref: "changeset-release/main", repo: { full_name: repo } },
  merge_commit_sha: sha,
  merged_by: { login: "owner" },
  title: "Release v" + version,
};
const issue = {
  user: { login: "owner" },
  state: "closed",
  body: "Verified release candidate " + sha,
};
test("publication requires the exact owner-verified version merge, branch tip and evidence", () => {
  verifyAuthority(env, pr, issue, sha, sha, version);
  for (const changed of [
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_TRIGGERING_ACTOR: "different" },
  ])
    assert.throws(() =>
      verifyAuthority({ ...env, ...changed }, pr, issue, sha, sha, version),
    );
  for (const changed of [
    { merged: false },
    { head: { ...pr.head, ref: "feature" } },
    { head: { ...pr.head, repo: { full_name: "other/overlap" } } },
    { merged_by: { login: "another" } },
  ])
    assert.throws(() =>
      verifyAuthority(env, { ...pr, ...changed }, issue, sha, sha, version),
    );
  assert.throws(() =>
    verifyAuthority(env, pr, { ...issue, state: "open" }, sha, sha, version),
  );
  assert.throws(() =>
    verifyAuthority(env, pr, issue, sha, "b".repeat(40), version),
  );
});
test("publication rejects mixed or incomplete active deployment evidence", async () => {
  // @ts-expect-error The guard runs with Node before dependency installation.
  const { activeVersion } = await import("../scripts/publish.mjs");
  assert.equal(activeVersion([]), null);
  assert.equal(
    activeVersion([{ versions: [{ version_id: "fixture", percentage: 100 }] }]),
    "fixture",
  );
  assert.throws(() =>
    activeVersion([
      {
        versions: [
          { version_id: "a", percentage: 50 },
          { version_id: "b", percentage: 50 },
        ],
      },
    ]),
  );
  assert.throws(() => activeVersion({}));
});

test("self-host runtime and static configuration use the chosen origin on installation and repeat upgrade", async () => {
  // @ts-expect-error Shared build configuration is a standalone Node module.
  const { installationConfig } = await import("../scripts/install-config.mjs");
  const { readFileSync } = await import("node:fs"),
    template = JSON.parse(readFileSync("wrangler.json", "utf8"));
  for (let attempt = 0; attempt < 2; attempt++) {
    const config = installationConfig(
      template,
      "https://calendar.example.invalid",
      "meeting-fixture",
    );
    assert.equal(config.vars.PUBLIC_ORIGIN, "https://calendar.example.invalid");
    assert.equal(config.name, "meeting-fixture");
    assert.equal(config.keep_vars, true);
    assert.deepEqual(config.durable_objects, template.durable_objects);
  }
  assert.throws(() =>
    installationConfig(template, "http://localhost:8787", "test"),
  );
});
test("publication probes the configured origin and rejects incomplete readiness", async (t) => {
  // @ts-expect-error Release verification runs directly as an ES module.
  const { checkInstallation } = await import("../scripts/publish.mjs");
  const origin = "https://installation.example.invalid",
    paths: string[] = [];
  let ready = true;
  t.mock.method(globalThis, "fetch", async (raw: string, init: RequestInit) => {
    const u = new URL(raw);
    assert.equal(u.origin, origin);
    assert.equal(init.method ?? "GET", "GET");
    paths.push(u.pathname);
    if (u.pathname === "/api/v1/readiness") {
      assert.equal(
        new Headers(init.headers).get("Authorization"),
        "Bearer sample",
      );
      return Response.json({ ready, schema: 3 });
    }
    if (u.pathname === "/api/v1/admin/state")
      return new Response(null, { status: 401 });
    assert.equal(u.pathname, "/");
    return new Response("Overlap");
  });
  await checkInstallation(origin, "sample");
  assert.deepEqual(paths, ["/api/v1/readiness", "/", "/api/v1/admin/state"]);
  ready = false;
  await assert.rejects(checkInstallation(origin, "sample"), /readiness/);
});
