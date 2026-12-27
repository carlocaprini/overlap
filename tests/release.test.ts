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
    GITHUB_EVENT_NAME: "push",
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
test("publication requires the exact owner-merged version and branch tip", () => {
  verifyAuthority(env, pr, sha, sha, version);
  for (const changed of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_ACTOR: "another" },
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_SHA: "b".repeat(40) },
  ])
    assert.throws(() =>
      verifyAuthority({ ...env, ...changed }, pr, sha, sha, version),
    );
  for (const changed of [
    { merged: false },
    { head: { ...pr.head, ref: "feature" } },
    { head: { ...pr.head, repo: { full_name: "other/overlap" } } },
    { merged_by: { login: "another" } },
  ])
    assert.throws(() =>
      verifyAuthority(env, { ...pr, ...changed }, sha, sha, version),
    );
  assert.throws(() => verifyAuthority(env, pr, sha, "b".repeat(40), version));
});
test("release selection uses exact version pushes and latest manual recovery", async () => {
  // @ts-expect-error Standalone selector runs before dependency installation.
  const { selectRelease } = await import("../scripts/select-release.mjs");
  const selected = { ...pr, number: 7, merged_at: "2026-01-01T00:00:00Z" };
  assert.equal(selectRelease(env, [selected]), selected);
  assert.equal(
    selectRelease(env, [{ ...selected, merge_commit_sha: "b".repeat(40) }]),
    null,
  );
  assert.equal(
    selectRelease(env, [
      { ...selected, head: { ...pr.head, repo: { full_name: "fork/repo" } } },
    ]),
    null,
  );
  assert.equal(
    selectRelease({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }, [
      selected,
    ]),
    selected,
  );
  assert.throws(() =>
    selectRelease({ ...env, GITHUB_REF: "refs/heads/feature" }, [selected]),
  );
  assert.throws(() =>
    selectRelease({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }, []),
  );
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  assert.match(workflow, /push:\s*\n    branches: \[main\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /environment: production/);
  assert.match(workflow, /node \.\.\/control\/scripts\/publish\.mjs publish/);
});
test("release history checks every first-parent merge against allowed files", async (t) => {
  // @ts-expect-error Standalone guard runs in Node.
  const { verifyReleaseHistory } = await import("../scripts/publish.mjs");
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } =
    await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const root = mkdtempSync(join(tmpdir(), "release-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, "product"), "initial");
  git("add", ".");
  git("commit", "-m", "version");
  const candidate = git("rev-parse", "HEAD");
  git("switch", "-c", "recovery");
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/publish.mjs"), "control");
  git("add", ".");
  git("commit", "-m", "control");
  git("switch", "main");
  git("merge", "--no-ff", "recovery", "-m", "merge recovery");
  const runner = (bin: string, args: string[]) => {
    assert.equal(bin, "git");
    return git(...args);
  };
  verifyReleaseHistory(runner, candidate, git("rev-parse", "HEAD"));
  writeFileSync(join(root, "product"), "changed");
  git("add", ".");
  git("commit", "-m", "product");
  assert.throws(
    () => verifyReleaseHistory(runner, candidate, git("rev-parse", "HEAD")),
    /Unexpected change/,
  );
  git("reset", "--hard", "HEAD^1");
  mkdirSync(join(root, "docs"));
  git("mv", "product", "docs/release.md");
  git("commit", "-m", "move product into allowed path");
  assert.throws(
    () => verifyReleaseHistory(runner, candidate, git("rev-parse", "HEAD")),
    /Unexpected change/,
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
  const configure = (url: string, zone: string) =>
    installationConfig(template, url, "meeting-fixture", {}, zone);
  for (const host of ["example.invalid", "calendar.example.invalid"]) {
    const config = configure("https://" + host, "example.invalid");
    assert.deepEqual(config.routes, [
      {
        pattern: host,
        custom_domain: true,
        zone_name: "example.invalid",
        previews_enabled: false,
      },
    ]);
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
  }
  const standard = configure("https://meeting.account.workers.dev", "");
  assert.equal(standard.routes, undefined);
  assert.equal(standard.workers_dev, undefined);
  for (const [url, zone] of [
    ["https://notexample.invalid", "example.invalid"],
    ["https://calendar.example.invalid:8443", "example.invalid"],
    ["https://calendar.example.invalid", "*.example.invalid"],
    ["https://meeting.account.workers.dev", "account.workers.dev"],
  ])
    assert.throws(() => configure(url, zone), /CUSTOM_DOMAIN_ZONE/);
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

test("publication resumes only the exact tested upload and refuses inherited release labels", async (t) => {
  // @ts-expect-error Release verification runs directly as an ES module.
  const { publish } = await import("../scripts/publish.mjs");
  const {
    mkdtempSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    existsSync,
    statSync,
    copyFileSync,
    appendFileSync,
    symlinkSync,
    rmSync,
  } = await import("node:fs");
  const { tmpdir } = await import("node:os"),
    { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "overlap-publisher-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".build"));
  mkdirSync(join(root, "dist"));
  // The publisher is imported from the control checkout, while notes and their
  // pinned dependencies must resolve from the separate candidate checkout.
  mkdirSync(join(root, "scripts"));
  copyFileSync(
    "scripts/release-notes.mjs",
    join(root, "scripts/release-notes.mjs"),
  );
  appendFileSync(
    join(root, "scripts/release-notes.mjs"),
    "\nglobalThis.__candidateNotesFixture = true;\n",
  );
  t.after(() => Reflect.deleteProperty(globalThis, "__candidateNotesFixture"));
  symlinkSync(
    join(process.cwd(), "node_modules"),
    join(root, "node_modules"),
    "dir",
  );
  writeFileSync(join(root, ".build/worker.js"), "tested worker");
  writeFileSync(join(root, "dist/index.html"), "Overlap");
  writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
  writeFileSync(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## " + version + "\n\n### Changes\n\n- Example change.\n",
  );
  writeFileSync(join(root, "wrangler.json"), "{}");
  const origin = "https://publish.example.invalid",
    worker = "scheduler",
    upload = crypto.randomUUID();
  let active: string | null = null,
    main = sha,
    workflowHead = sha,
    historyFile = "scripts/publish.mjs",
    compare = "ahead",
    interruptRelease = true,
    failReceipt = true,
    uploadMarker = "",
    ready = false,
    previews = false,
    extraRoute = false,
    occupiedHostname = false,
    uploads = 0,
    tags = 0,
    releases = 0;
  const { random, validSetup } = await import("../src/runtime/security");
  const credentials = {
    OWNER_VERIFIER: "scrypt1." + random().slice(0, 22) + "." + random(),
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: random(),
    GOOGLE_CLIENT_ID: "sample-id",
    GOOGLE_CLIENT_SECRET: random(),
    TURNSTILE_SITE_KEY: "sample-key",
    TURNSTILE_SECRET: random(),
  };
  const secrets = JSON.stringify(credentials);
  let missingStatus = 404,
    missingCode = 10090;
  const missingCodes = new Set<number>();
  let privatePath = "",
    installedToken = "";
  const comments: { user: { id: number; type: string }; body: string }[] = [];
  const legacyComments: typeof comments = [];
  type ReceiptIssue = {
    number: number;
    title: string;
    body: string;
    user: { id: number; type: string };
  };
  const evidenceIssues: ReceiptIssue[] = [];
  let denyIssue = false,
    denyIntent = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (raw: string, init?: RequestInit) => {
      const u = new URL(raw);
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/zones")
      ) {
        assert.equal(u.searchParams.get("name"), "example.invalid");
        return Response.json({
          success: true,
          result: [
            {
              id: "1".repeat(32),
              status: "active",
              name: "example.invalid",
              account: { id: "f".repeat(32) },
            },
          ],
        });
      }
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/dns_records")
      ) {
        assert.equal(u.searchParams.get("name"), new URL(origin).hostname);
        return Response.json({
          success: true,
          result: occupiedHostname ? [{ type: "CNAME" }] : [],
        });
      }
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/routes")
      ) {
        assert.ok(
          u.pathname.endsWith(
            "/services/" + worker + "/environments/production/routes",
          ),
        );
        return Response.json({
          success: true,
          result: extraRoute ? [{ pattern: "other.example.invalid/*" }] : [],
        });
      }
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/domains")
      ) {
        if (u.searchParams.get("hostname") === new URL(origin).hostname)
          return Response.json({ success: true, result: [] });
        assert.equal(u.searchParams.get("service"), worker);
        assert.equal(u.searchParams.get("environment"), "production");
        return Response.json({
          success: true,
          result: [
            {
              hostname: new URL(origin).hostname,
              zone_name: "example.invalid",
              service: worker,
              environment: "production",
              enabled: true,
              previews_enabled: false,
            },
          ],
        });
      }
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/subdomain")
      )
        return Response.json({
          success: true,
          result: { enabled: false, previews_enabled: previews },
        });
      if (
        !active &&
        u.hostname === "api.cloudflare.com" &&
        (u.pathname.endsWith("/deployments") ||
          u.pathname.endsWith("/versions"))
      ) {
        const code =
          u.pathname.endsWith("/versions") && missingCode === 10090
            ? 10007
            : missingCode;
        missingCodes.add(code);
        return Response.json(
          { success: false, errors: [{ code }] },
          { status: missingStatus },
        );
      }
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/deployments")
      )
        return Response.json({
          success: true,
          result: {
            deployments: active
              ? [{ versions: [{ version_id: active, percentage: 100 }] }]
              : [],
          },
        });
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.endsWith("/versions")
      )
        return Response.json({ success: true, result: { items: [] } });
      if (
        u.hostname === "api.cloudflare.com" &&
        u.pathname.includes("/versions/")
      )
        return Response.json({
          success: true,
          result: {
            id: active,
            number: active === upload ? 1 : 2,
            annotations: { "workers/tag": uploadMarker },
          },
        });
      assert.equal(u.origin, origin);
      if (u.pathname === "/api/v1/version")
        return Response.json({ commit: sha, version, deployment: active });
      if (u.pathname === "/api/v1/readiness") {
        const expected = new Headers(init?.headers).get("Authorization");
        if (!installedToken || expected !== "Bearer " + installedToken)
          return new Response(null, { status: 401 });
        return Response.json({ ready, schema: 3 });
      }
      if (u.pathname === "/api/v1/admin/state")
        return new Response(null, { status: 401 });
      assert.equal(u.pathname, "/");
      return new Response("Overlap");
    },
  );
  const run = (
    bin: string,
    args: string[],
    extra: Record<string, string> = {},
  ) => {
    if (bin === "git") {
      if (args[0] === "-C") return workflowHead;
      if (args[0] === "merge-base" && compare !== "ahead")
        throw Error("Candidate is not a reachable main ancestor");
      if (
        args[0] === "rev-list" &&
        args[1] === "--first-parent" &&
        args.length === 3
      )
        return main + "\n" + sha;
      if (args[0] === "rev-list") return main === sha ? "" : main;
      if (args[0] === "diff") return historyFile;
      return sha;
    }
    if (bin.endsWith("/wrangler")) {
      const config = JSON.parse(
        readFileSync(join(root, ".build/publish.json"), "utf8"),
      );
      assert.equal(config.routes[0].pattern, new URL(origin).hostname);
      assert.equal(config.routes[0].custom_domain, true);
      assert.equal(config.workers_dev, false);
      assert.ok(args.includes("--secrets-file"));
      privatePath = args[args.indexOf("--secrets-file") + 1];
      assert.equal(statSync(privatePath).mode & 0o777, 0o600);
      const installed = JSON.parse(readFileSync(privatePath, "utf8"));
      assert.deepEqual(installed, {
        ...credentials,
        READINESS_TOKEN: "sample",
      });
      assert.ok(validSetup(installed));
      installedToken = installed.READINESS_TOKEN;
      uploadMarker = args[args.indexOf("--tag") + 1];
      active = upload;
      uploads++;
      writeFileSync(
        extra.WRANGLER_OUTPUT_FILE_PATH,
        JSON.stringify({
          type: "deploy",
          version: 1,
          worker_name: worker,
          version_id: upload,
        }) + "\n",
      );
      return "";
    }
    assert.equal(bin, "gh");
    const path = args.find((v) => v.startsWith("repos/")) ?? "";
    if (path.endsWith("pulls/7")) return JSON.stringify(pr);
    if (path.endsWith("issues/8")) return JSON.stringify(issue);
    if (path.endsWith("branches/main"))
      return JSON.stringify({ commit: { sha: main } });
    if (path.includes("/compare/")) return JSON.stringify({ status: compare });
    if (path.includes("/matching-refs/"))
      return JSON.stringify(
        tags
          ? [{ ref: "refs/tags/v" + version, object: { type: "commit", sha } }]
          : [],
      );
    if (path.endsWith("issues?state=all&per_page=100"))
      return JSON.stringify([evidenceIssues]);
    if (path.endsWith("/issues") && args.includes("POST")) {
      if (denyIssue) throw Error("Issue creation forbidden");
      const created = {
        number: 9,
        title: args.find((v) => v.startsWith("title="))!.slice(6),
        body: args.find((v) => v.startsWith("body="))!.slice(5),
        user: { id: 41898282, type: "Bot" },
      };
      evidenceIssues.push(created);
      return JSON.stringify(created);
    }
    if (path.endsWith("/issues/9")) return JSON.stringify(evidenceIssues[0]);
    if (path.includes("/issues/7/comments?"))
      return JSON.stringify([legacyComments]);
    if (path.includes("/issues/9/comments?")) return JSON.stringify([comments]);
    if (path.endsWith("/comments")) {
      assert.ok(path.endsWith("/issues/9/comments"));
      if (denyIntent && args.at(-1)?.startsWith("body=Prepared Worker upload "))
        throw Error("Issue comment forbidden");
      if (
        failReceipt &&
        args.at(-1)?.startsWith("body=Verified Worker upload ")
      )
        throw Error("receipt unavailable");
      comments.push({
        user: { id: 41898282, type: "Bot" },
        body: args.at(-1)!.slice(5),
      });
      return "{}";
    }
    if (path.endsWith("/git/refs")) {
      tags++;
      return "{}";
    }
    if (path.includes("/git/ref/tags/"))
      return JSON.stringify({ object: { type: "commit", sha } });
    if (path.endsWith("/releases?per_page=100"))
      return JSON.stringify([
        [],
        releases ? [{ tag_name: "v" + version, draft: false }] : [],
      ]);
    if (args[0] === "release" && args[1] === "create") {
      const file = args[args.indexOf("--notes-file") + 1];
      assert.equal(
        readFileSync(file, "utf8"),
        "## " + version + "\n\n### Changes\n\n- Example change.\n",
      );
      if (interruptRelease) throw Error("release interrupted");
      releases++;
      return "";
    }
    if (args[0] === "release" && args[1] === "view")
      return JSON.stringify({ isDraft: false, tagName: "v" + version });
    throw Error("Unexpected command");
  };
  const attempt = (
    workflowSha = sha,
    firstBindings = secrets,
    zone = "example.invalid",
    previousVersion = "first",
  ) => {
    workflowHead = workflowSha;
    return publish({
      env: {
        ...env,
        GITHUB_SHA: workflowSha,
        GITHUB_EVENT_NAME: workflowSha === sha ? "push" : "workflow_dispatch",
        VERSION_PR: "7",
        EVIDENCE: "7",
        PUBLIC_ORIGIN: origin,
        WORKER_NAME: worker,
        CUSTOM_DOMAIN_ZONE: zone,
        PREVIOUS_VERSION: previousVersion,
        FIRST_INSTALL_BINDINGS: firstBindings,
        CLOUDFLARE_ACCOUNT_ID: "f".repeat(32),
        READINESS_TOKEN: "sample",
      },
      mode: "publish",
      root,
      run,
    });
  };
  // Authority is checked before installing dependencies or inspecting release notes.
  const authorityEnv = {
    ...env,
    GITHUB_SHA: sha,
    VERSION_PR: "7",
    EVIDENCE: "7",
  };
  await publish({ env: authorityEnv, mode: "verify-authority", root, run });
  await publish({ env: authorityEnv, mode: "verify", root, run });
  assert.equal(Reflect.get(globalThis, "__candidateNotesFixture"), true);
  await assert.rejects(
    publish({
      env: { ...authorityEnv, VERSION_PR: "invalid" },
      mode: "verify-authority",
      root,
      run,
    }),
    /Expected numeric evidence IDs/,
  );
  assert.deepEqual([uploads, tags, releases], [0, 0, 0]);
  main = "b".repeat(40);
  workflowHead = main;
  const recoveryEnv = {
    ...authorityEnv,
    GITHUB_SHA: main,
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  await publish({ env: recoveryEnv, mode: "verify-authority", root, run });
  historyFile = "src/ui/home.tsx";
  await assert.rejects(
    publish({ env: recoveryEnv, mode: "verify-authority", root, run }),
    /Unexpected change/,
  );
  historyFile = "scripts/publish.mjs";
  main = sha;
  workflowHead = sha;
  writeFileSync(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## 0.0.1\n\n- Old release.\n",
  );
  await assert.rejects(attempt(), /Missing or duplicate release section/);
  assert.deepEqual([uploads, tags, releases], [0, 0, 0]);
  writeFileSync(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## " + version + "\n\n### Changes\n\n- Example change.\n",
  );
  await assert.rejects(attempt(sha, secrets, ""), /Set CUSTOM_DOMAIN_ZONE/);
  denyIssue = true;
  await assert.rejects(attempt(), /Issue creation forbidden/);
  assert.deepEqual([uploads, tags, releases], [0, 0, 0]);
  denyIssue = false;
  for (const [status, code] of [
    [404, 12345],
    [403, 10090],
  ]) {
    missingStatus = status;
    missingCode = code;
    await assert.rejects(attempt(), /Cannot verify Cloudflare version state/);
    assert.deepEqual([uploads, tags, releases], [0, 0, 0]);
  }
  missingStatus = 404;
  missingCode = 10090;
  for (const invalid of [
    "",
    "{}",
    JSON.stringify({
      ...credentials,
      CAPABILITY_KEY: credentials.CREDENTIAL_KEY,
    }),
  ])
    await assert.rejects(attempt(sha, invalid), /first-install bindings/);
  assert.equal(uploads, 0);
  assert.equal(comments.length, 0);
  assert.equal(evidenceIssues.length, 1);
  const evidence = evidenceIssues[0];
  evidenceIssues.push({ ...evidence, number: 10 });
  await assert.rejects(attempt(), /Ambiguous release evidence issue/);
  evidenceIssues.pop();
  evidenceIssues[0] = { ...evidence, user: { id: 123, type: "User" } };
  await assert.rejects(attempt(), /Ambiguous release evidence issue/);
  evidenceIssues[0] = {
    ...evidence,
    body: evidence.body.replace(sha, "f".repeat(40)),
  };
  await assert.rejects(attempt(), /Ambiguous release evidence issue/);
  evidenceIssues[0] = evidence;
  denyIntent = true;
  await assert.rejects(attempt(), /Issue comment forbidden/);
  assert.deepEqual([uploads, tags, releases], [0, 0, 0]);
  denyIntent = false;
  legacyComments.push({
    user: { id: 41898282, type: "Bot" },
    body: "Prepared Worker upload legacy",
  });
  await assert.rejects(attempt(), /Uncertain previous upload/);
  legacyComments.pop();
  occupiedHostname = true;
  await assert.rejects(attempt(), /unused custom hostname/);
  assert.equal(uploads, 0);
  assert.equal(comments.length, 0);
  occupiedHostname = false;
  // Manual recovery may perform the first upload when only approved control changes follow the candidate.
  main = "b".repeat(40);
  await assert.rejects(attempt(main), /receipt unavailable/);
  main = sha;
  assert.equal(existsSync(privatePath), false);
  assert.ok(missingCodes.has(10007) && missingCodes.has(10090));
  assert.equal(comments.length, 1);
  assert.equal(uploads, 1);
  // Automatic predecessor discovery must not adopt a changed deployment after
  // an upload intent was recorded but its outcome remains uncertain.
  active = crypto.randomUUID();
  await assert.rejects(
    attempt(sha, secrets, "example.invalid", ""),
    /Uncertain previous upload/,
  );
  assert.equal(uploads, 1);
  active = upload;
  main = "b".repeat(40);
  failReceipt = false;
  active = crypto.randomUUID();
  await assert.rejects(attempt(main), /Uncertain previous upload/);
  active = upload;
  await assert.rejects(attempt(main), /readiness/);
  assert.equal(uploads, 1);
  assert.equal(comments.length, 2);
  legacyComments.push(comments.pop()!);
  main = sha;
  assert.equal(tags, 0);
  ready = true;
  previews = true;
  await assert.rejects(attempt(), /Single-domain routing/);
  assert.equal(tags, 0);
  previews = false;
  extraRoute = true;
  await assert.rejects(attempt(), /Unexpected Worker route/);
  assert.equal(tags, 0);
  extraRoute = false;
  active = crypto.randomUUID();
  await assert.rejects(attempt(), /Uncertain previous upload/);
  active = upload;
  writeFileSync(join(root, "dist/index.html"), "different build");
  await assert.rejects(attempt(), /Uncertain previous upload/);
  assert.equal(uploads, 1);
  assert.equal(releases, 0);
  assert.equal(tags, 0);
  writeFileSync(join(root, "dist/index.html"), "Overlap");
  main = "b".repeat(40);
  active = crypto.randomUUID();
  await assert.rejects(attempt(), /proven active upload/);
  assert.equal(tags, 0);
  assert.equal(uploads, 1);
  active = upload;
  await assert.rejects(attempt(), /release interrupted/);
  assert.equal(tags, 1);
  main = "b".repeat(40);
  interruptRelease = false;
  active = crypto.randomUUID();
  await assert.rejects(attempt(), /proven active upload/);
  active = upload;
  compare = "diverged";
  await assert.rejects(attempt(), /reachable main ancestor/);
  compare = "ahead";
  await attempt();
  await attempt(main);
  assert.equal(uploads, 1);
  assert.equal(releases, 1);
  assert.equal(tags, 1);
});
