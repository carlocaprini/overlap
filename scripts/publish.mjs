import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { installationConfig } from "./install-config.mjs";
export function verifyAuthority(
  env,
  pr,
  checked,
  main,
  version,
  completingTag = false,
) {
  const sha = env.CANDIDATE,
    repo = env.GITHUB_REPOSITORY;
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    checked !== sha ||
    (!completingTag && main !== env.GITHUB_SHA) ||
    (env.GITHUB_EVENT_NAME === "push" && env.GITHUB_SHA !== sha) ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) ||
    env.GITHUB_ACTOR !== env.GITHUB_REPOSITORY_OWNER ||
    env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_ACTOR
  )
    throw Error("Unverified release authority");
  if (
    !pr.merged ||
    pr.head.repo.full_name !== repo ||
    pr.base.repo.full_name !== repo ||
    pr.head.ref !== "changeset-release/main" ||
    pr.base.ref !== "main" ||
    pr.merge_commit_sha !== sha ||
    pr.merged_by.login !== env.GITHUB_REPOSITORY_OWNER ||
    pr.title !== "Release v" + version
  )
    throw Error("Expected owner-merged version PR");
}
export function verifyReleaseHistory(run, sha, main) {
  if (main !== sha) {
    run("git", ["merge-base", "--is-ancestor", sha, main]);
    if (
      !run("git", ["rev-list", "--first-parent", main])
        .split("\n")
        .includes(sha)
    )
      throw Error("Candidate is not on first-parent main history");
    const allowed = new Set([
      ".github/workflows/release.yml",
      "scripts/publish.mjs",
      "scripts/select-release.mjs",
      "tests/release.test.ts",
      "docs/release.md",
    ]);
    const commits = run("git", [
      "rev-list",
      "--first-parent",
      "--reverse",
      sha + ".." + main,
    ])
      .split("\n")
      .filter(Boolean);
    if (!commits.length) throw Error("Candidate is not a main ancestor");
    for (const commit of commits) {
      const files = run("git", [
        "diff",
        "--no-renames",
        "--name-only",
        commit + "^1",
        commit,
      ])
        .split("\n")
        .filter(Boolean);
      if (!files.length || files.some((file) => !allowed.has(file)))
        throw Error("Unexpected change after release candidate");
    }
  }
}
export function activeVersion(deployments) {
  if (!Array.isArray(deployments)) throw Error("Unknown deployment response");
  if (deployments.length === 0) return null;
  const versions = deployments[0].versions;
  if (
    versions?.length !== 1 ||
    versions[0].percentage !== 100 ||
    !versions[0].version_id
  )
    throw Error("Mixed or ambiguous deployment");
  return versions[0].version_id;
}
export async function checkInstallation(origin, token) {
  const readiness = await fetch(origin + "/api/v1/readiness", {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  const status = readiness.ok && (await readiness.json());
  if (status?.ready !== true || status.schema !== 3)
    throw Error("Installation readiness failed");
  const home = await fetch(origin, { redirect: "error" }),
    privateState = await fetch(origin + "/api/v1/admin/state", {
      redirect: "error",
    });
  if (
    !home.ok ||
    !(await home.text()).includes("Overlap") ||
    privateState.status !== 401
  )
    throw Error("Smoke check failed");
}
// Include the exact tested bundle and every served asset in upload recovery evidence.
export function artifactDigest(root = resolve(".")) {
  const hash = createHash("sha256");
  function include(path) {
    const bytes = readFileSync(resolve(root, path));
    hash.update(JSON.stringify([path, bytes.length]) + "\n");
    hash.update(bytes);
  }
  function visit(path) {
    for (const entry of readdirSync(resolve(root, path), {
      withFileTypes: true,
    }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const child = path + "/" + entry.name;
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) include(child);
      else throw Error("Unexpected asset");
    }
  }
  include(".build/worker.js");
  visit("dist");
  return hash.digest("hex");
}
export function uploadProof(target, commit, artifact, versionId) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(versionId))
    throw Error("Invalid Worker version identity");
  return (
    "Verified Worker upload " +
    createHash("sha256")
      .update(JSON.stringify([target, commit, artifact, versionId]))
      .digest("hex")
  );
}
export function uploadedVersion(lines, worker) {
  const uploads = lines
    .trim()
    .split(/\n/)
    .map((line) => JSON.parse(line))
    .filter(
      (row) =>
        row.type === "deploy" &&
        row.version === 1 &&
        row.worker_name === worker,
    );
  if (uploads.length !== 1 || !uploads[0].version_id)
    throw Error("Missing unique Worker upload receipt");
  return uploads[0].version_id;
}
async function initialBindings(env) {
  const names = [
    "OWNER_VERIFIER",
    "CREDENTIAL_KEY",
    "CAPABILITY_KEY",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "TURNSTILE_SITE_KEY",
    "TURNSTILE_SECRET",
  ];
  let settings;
  try {
    settings = JSON.parse(env.FIRST_INSTALL_BINDINGS);
  } catch {
    throw Error("Missing or invalid first-install bindings");
  }
  if (
    !settings ||
    typeof settings !== "object" ||
    Object.keys(settings).length !== names.length ||
    !names.every(
      (name) => typeof settings[name] === "string" && settings[name].trim(),
    )
  )
    throw Error("Invalid first-install bindings");
  const require = createRequire(resolve(process.cwd(), "package.json"));
  const { tsImport } = await import(
    pathToFileURL(require.resolve("tsx/esm/api"))
  );
  const { validSetup } = await tsImport(
    pathToFileURL(resolve(process.cwd(), "src/runtime/security.ts")).href,
    import.meta.url,
  );
  if (!validSetup(settings)) throw Error("Invalid first-install bindings");
  return { ...settings, READINESS_TOKEN: env.READINESS_TOKEN };
}

export async function publish({
  env = process.env,
  mode = process.argv[2],
  root = process.cwd(),
  run = (bin, args, childEnv = {}) =>
    execFileSync(bin, args, {
      cwd: root,
      env: { ...env, ...childEnv },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim(),
} = {}) {
  const gh = (...args) => run("gh", args),
    rest = (p) =>
      JSON.parse(gh("api", "repos/" + env.GITHUB_REPOSITORY + "/" + p));
  if (!/^\d+$/.test(env.VERSION_PR) || env.EVIDENCE !== env.VERSION_PR)
    throw Error("Expected numeric evidence IDs");
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")),
    tag = "v" + pkg.version,
    sha = env.CANDIDATE;
  // A failed API call must abort. An empty matching-refs array proves absence.
  const tagRefs = () => {
    const refs = rest("git/matching-refs/tags/" + tag).filter(
      (r) => r.ref === "refs/tags/" + tag,
    );
    if (
      refs.length &&
      (refs.length !== 1 ||
        refs[0].object.type !== "commit" ||
        refs[0].object.sha !== sha)
    )
      throw Error("Tag already identifies another revision");
    return refs;
  };
  const verify = () => {
    const main = rest("branches/main").commit.sha;
    const existingTag = tagRefs().length > 0;
    const completionOnly = main !== env.GITHUB_SHA || existingTag;
    if (
      run("git", ["-C", "../control", "rev-parse", "HEAD"]) !== env.GITHUB_SHA
    )
      throw Error("Unverified release control checkout");
    verifyReleaseHistory(run, sha, main);
    verifyAuthority(
      env,
      rest("pulls/" + env.VERSION_PR),
      run("git", ["rev-parse", "HEAD"]),
      main,
      pkg.version,
      completionOnly,
    );
    return completionOnly;
  };
  const completionOnly = verify();
  if (mode === "verify-authority") return;
  const publishedReleases = () =>
    JSON.parse(
      gh(
        "api",
        "--paginate",
        "--slurp",
        "repos/" + env.GITHUB_REPOSITORY + "/releases?per_page=100",
      ),
    ).flat();
  const existingRelease = publishedReleases().find((r) => r.tag_name === tag);
  if (existingRelease?.draft)
    throw Error("Existing draft release needs owner review");
  // Validate notes before upload or deployment for new releases. Existing releases
  // remain untouched during historical recovery.
  const { extractReleaseNotes } = await import(
    pathToFileURL(resolve(root, "scripts/release-notes.mjs")).href
  );
  const notes = existingRelease
    ? null
    : extractReleaseNotes(
        readFileSync(resolve(root, "CHANGELOG.md"), "utf8"),
        pkg.version,
      );
  if (mode === "verify") return;
  if (mode !== "publish") throw Error("Expected publish mode");
  const configured = new URL(env.PUBLIC_ORIGIN),
    origin = configured.origin;
  if (
    configured.protocol !== "https:" ||
    origin !== env.PUBLIC_ORIGIN ||
    !env.WORKER_NAME?.match(/^[a-z0-9-]+$/)
  )
    throw Error("Invalid production bindings");
  if (!env.CUSTOM_DOMAIN_ZONE && !configured.hostname.endsWith(".workers.dev"))
    throw Error("Set CUSTOM_DOMAIN_ZONE for a protected custom-domain release");
  const endpoint = origin + "/api/v1/version",
    readActive = async () => {
      const r = await fetch(endpoint, {
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (r.status === 404) return null;
      if (!r.ok) throw Error("Deployment state unknown");
      const data = await r.json();
      return data;
    };
  const desired = { commit: sha, version: pkg.version };
  const cloudflare = async (path) => {
    if (!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID || ""))
      throw Error("Invalid Cloudflare account");
    const u = "https://api.cloudflare.com/client/v4/" + path;
    const response = await fetch(u, {
      headers: { Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (
      response.status === 404 &&
      data.success === false &&
      Array.isArray(data.errors) &&
      data.errors.length &&
      data.errors.every((e) => [10007, 10090].includes(e.code))
    )
      return null;
    if (!response.ok || !data.success)
      throw Error("Cannot verify Cloudflare version state");
    return data;
  };
  const providerResource = (
    path,
    collection = "scripts/" + env.WORKER_NAME + "/",
  ) =>
    cloudflare(
      "accounts/" + env.CLOUDFLARE_ACCOUNT_ID + "/workers/" + collection + path,
    );
  const requireUnusedHostname = async () => {
    const zones = await cloudflare(
      "zones?" +
        new URLSearchParams({
          name: env.CUSTOM_DOMAIN_ZONE,
          "account.id": env.CLOUDFLARE_ACCOUNT_ID,
        }),
    );
    const zone = zones?.result?.[0];
    if (
      zones?.result?.length !== 1 ||
      zone.name !== env.CUSTOM_DOMAIN_ZONE ||
      zone.account?.id !== env.CLOUDFLARE_ACCOUNT_ID ||
      zone.status !== "active" ||
      !/^[a-f0-9]{32}$/.test(zone.id)
    )
      throw Error("Cannot verify custom domain zone");
    const records = await cloudflare(
      "zones/" +
        zone.id +
        "/dns_records?" +
        new URLSearchParams({ name: configured.hostname }),
    );
    const domains = await providerResource(
      "domains?" + new URLSearchParams({ hostname: configured.hostname }),
      "",
    );
    if (records?.result?.length !== 0 || domains?.result?.length !== 0)
      throw Error("First install requires an unused custom hostname");
  };
  const deployed = async () => {
    const data = await providerResource("deployments");
    return data ? activeVersion(data.result.deployments) : null;
  };
  const customDomain = async () => {
    const query = new URLSearchParams({
      service: env.WORKER_NAME,
      environment: "production",
    });
    const domains = await providerResource("domains?" + query, "");
    const routes = await providerResource(
      "routes?show_zonename=true",
      "services/" + env.WORKER_NAME + "/environments/production/",
    );
    if (
      !Array.isArray(routes?.result) ||
      routes.result.length ||
      (routes.result_info?.total_count ?? 0) !== 0
    )
      throw Error("Unexpected Worker route on the single-domain installation");
    const [domain] = domains?.result ?? [];
    if (
      domains?.result?.length !== 1 ||
      (domains.result_info?.total_count ?? 1) !== 1 ||
      domain.hostname !== configured.hostname ||
      domain.zone_name !== env.CUSTOM_DOMAIN_ZONE ||
      domain.service !== env.WORKER_NAME ||
      domain.environment !== "production"
    )
      throw Error("Expected the configured Worker custom domain");
    return domain;
  };
  const nextVersionNumber = async () => {
    let highest = 0;
    for (let page = 1; page <= 100; page++) {
      const data = await providerResource("versions?per_page=100&page=" + page);
      if (!data) {
        if (page !== 1) throw Error("Incomplete Worker version history");
        return 1;
      }
      const items = data.result?.items;
      if (
        !Array.isArray(items) ||
        items.some((v) => !Number.isSafeInteger(v.number) || v.number < 1)
      )
        throw Error("Invalid Worker version history");
      for (const row of items) highest = Math.max(highest, row.number);
      if (
        data.result_info?.total_pages != null
          ? page >= data.result_info.total_pages
          : items.length < 100
      )
        return highest + 1;
    }
    throw Error("Worker version history is incomplete");
  };
  const artifact = artifactDigest(root),
    target = [origin, env.CLOUDFLARE_ACCOUNT_ID, env.WORKER_NAME];
  if (env.CUSTOM_DOMAIN_ZONE) target.push(env.CUSTOM_DOMAIN_ZONE);
  const proofFor = (id) => uploadProof(target, sha, artifact, id);
  // Commit to a one-use tag and the next immutable provider version number
  // before activation. A later upload that copies the tag has a different number.
  const intentFor = (number, marker) =>
    "Prepared Worker upload " +
    createHash("sha256")
      .update(JSON.stringify([target, sha, artifact, number, marker]))
      .digest("hex");
  // One bot-owned issue per exact version PR and candidate. Legacy PR receipts
  // are always read too, so migrating stores cannot hide an uncertain upload.
  const evidenceTitle = "Release evidence " + tag;
  const evidenceBody =
    "Automated release evidence for " +
    env.GITHUB_REPOSITORY +
    " version PR #" +
    env.VERSION_PR +
    " and candidate " +
    sha +
    ".";
  const validIssue = (issue) =>
    issue &&
    !issue.pull_request &&
    Number.isSafeInteger(issue.number) &&
    issue.title === evidenceTitle &&
    issue.body === evidenceBody &&
    issue.user?.id === 41898282 &&
    issue.user?.type === "Bot";
  const evidenceIssues = () =>
    JSON.parse(
      gh(
        "api",
        "--paginate",
        "--slurp",
        "repos/" + env.GITHUB_REPOSITORY + "/issues?state=all&per_page=100",
      ),
    )
      .flat()
      .filter((issue) => issue.title === evidenceTitle);
  let matchingIssues = evidenceIssues();
  if (
    matchingIssues.length > 1 ||
    (matchingIssues.length && !validIssue(matchingIssues[0]))
  )
    throw Error("Ambiguous release evidence issue");
  if (!matchingIssues.length) {
    const created = JSON.parse(
      gh(
        "api",
        "--method",
        "POST",
        "repos/" + env.GITHUB_REPOSITORY + "/issues",
        "-f",
        "title=" + evidenceTitle,
        "-f",
        "body=" + evidenceBody,
      ),
    );
    if (!validIssue(created)) throw Error("Invalid release evidence issue");
    matchingIssues = evidenceIssues();
    if (
      matchingIssues.length !== 1 ||
      matchingIssues[0].number !== created.number ||
      !validIssue(matchingIssues[0])
    )
      throw Error("Cannot verify unique release evidence issue");
  }
  const issueNumber = matchingIssues[0].number;
  const commentsFor = (number) =>
    JSON.parse(
      gh(
        "api",
        "--paginate",
        "--slurp",
        "repos/" +
          env.GITHUB_REPOSITORY +
          "/issues/" +
          number +
          "/comments?per_page=100",
      ),
    )
      .flat()
      .filter((row) => row.user?.id === 41898282 && row.user?.type === "Bot")
      .map((row) => row.body);
  const receipts = () => {
    if (!validIssue(rest("issues/" + issueNumber)))
      throw Error("Release evidence issue changed");
    const current = evidenceIssues();
    if (
      current.length !== 1 ||
      current[0].number !== issueNumber ||
      !validIssue(current[0])
    )
      throw Error("Ambiguous release evidence issue");
    return [...commentsFor(env.VERSION_PR), ...commentsFor(issueNumber)];
  };
  const record = (body) => {
    if (!receipts().includes(body))
      gh(
        "api",
        "--method",
        "POST",
        "repos/" +
          env.GITHUB_REPOSITORY +
          "/issues/" +
          issueNumber +
          "/comments",
        "-f",
        "body=" + body,
      );
    if (!receipts().includes(body)) throw Error("Upload proof readback failed");
  };
  const before = await deployed();
  env.PREVIOUS_VERSION ||= before || "first";
  if (before && env.CUSTOM_DOMAIN_ZONE) await customDomain();
  let active = before ? await readActive() : null;
  if (before && active?.deployment !== before)
    throw Error("Origin and Worker deployment disagree");
  const recorded = receipts();
  let recovered = Boolean(
    before &&
    active?.commit === sha &&
    active?.version === pkg.version &&
    recorded.includes(proofFor(before)),
  );
  if (
    !recovered &&
    before &&
    active?.commit === sha &&
    active?.version === pkg.version &&
    recorded.some((row) => row.startsWith("Prepared Worker upload "))
  ) {
    const metadata = (await providerResource("versions/" + before))?.result;
    const marker = metadata?.annotations?.["workers/tag"];
    if (
      metadata?.id === before &&
      Number.isSafeInteger(metadata.number) &&
      typeof marker === "string" &&
      recorded.includes(intentFor(metadata.number, marker))
    ) {
      if ((await deployed()) !== before)
        throw Error("Active version changed during recovery");
      record(proofFor(before));
      recovered = true;
    }
  }
  if (completionOnly && !recovered)
    throw Error("Historical release requires the proven active upload");
  if (
    !recovered &&
    recorded.some((row) => row.startsWith("Prepared Worker upload "))
  )
    throw Error(
      "Uncertain previous upload; reconcile deployment before retrying",
    );
  if (!recovered && (before || "first") !== env.PREVIOUS_VERSION)
    throw Error("Previous deployment changed");
  if (!env.READINESS_TOKEN)
    throw Error("Missing deployment readiness credential");
  let provedVersion = recovered ? before : null;
  if (!recovered) {
    const bootstrap = before ? null : await initialBindings(env);
    const config = installationConfig(
      JSON.parse(readFileSync(resolve(root, "wrangler.json"), "utf8")),
      origin,
      env.WORKER_NAME,
      { RELEASE_COMMIT: sha, RELEASE_VERSION: pkg.version },
      env.CUSTOM_DOMAIN_ZONE,
    );
    writeFileSync(resolve(root, ".build/publish.json"), JSON.stringify(config));
    if (verify()) throw Error("Main advanced before upload");
    const output = resolve(
      mkdtempSync(resolve(root, ".build/upload-")),
      "result.jsonl",
    );
    const marker = randomUUID();
    if (!before && env.CUSTOM_DOMAIN_ZONE) await requireUnusedHostname();
    const intent = intentFor(await nextVersionNumber(), marker);
    record(intent);
    const intents = new Set(
      receipts().filter((row) => row.startsWith("Prepared Worker upload ")),
    );
    if (intents.size !== 1 || !intents.has(intent))
      throw Error("Conflicting upload intents; reconcile before uploading");
    if (verify()) throw Error("Main advanced before upload");
    if ((await deployed()) !== before)
      throw Error("Previous deployment changed");
    const args = [
      "deploy",
      "--no-bundle",
      "--config",
      ".build/publish.json",
      "--keep-vars",
      "--tag",
      marker,
    ];
    const privateDir = bootstrap
      ? mkdtempSync(resolve(tmpdir(), "overlap-bindings-"))
      : null;
    try {
      if (privateDir) {
        const path = resolve(privateDir, "bindings.json");
        writeFileSync(path, JSON.stringify(bootstrap), {
          mode: 0o600,
          flag: "wx",
        });
        args.push("--secrets-file", path);
      }
      run("node_modules/.bin/wrangler", args, {
        WRANGLER_OUTPUT_FILE_PATH: output,
      });
    } finally {
      if (privateDir) rmSync(privateDir, { recursive: true, force: true });
    }
    provedVersion = uploadedVersion(
      readFileSync(output, "utf8"),
      env.WORKER_NAME,
    );
    if ((await deployed()) !== provedVersion)
      throw Error("Uploaded version is not active");
    record(proofFor(provedVersion));
    active = await readActive();
  }
  if (
    active?.commit !== desired.commit ||
    active?.version !== desired.version ||
    !provedVersion ||
    active?.deployment !== provedVersion ||
    active.deployment !== (await deployed())
  )
    throw Error("Deployment readback failed");
  if (env.CUSTOM_DOMAIN_ZONE) {
    const domain = await customDomain();
    const subdomain = (await providerResource("subdomain"))?.result;
    if (
      domain.enabled !== true ||
      domain.previews_enabled !== false ||
      subdomain?.enabled !== false ||
      subdomain.previews_enabled !== false
    )
      throw Error("Single-domain routing is not active");
  }
  await checkInstallation(origin, env.READINESS_TOKEN);
  verify();
  if ((await deployed()) !== provedVersion)
    throw Error("Active version changed after verification");
  if (!tagRefs().length) {
    // A verified, active upload can outlive the main tip. Never redeploy it.
    // Recheck authority, artifact receipt and the deployment before a missing tag.
    verify();
    if (
      !receipts().includes(proofFor(provedVersion)) ||
      (await deployed()) !== provedVersion
    )
      throw Error("Cannot verify upload before tagging");
    gh(
      "api",
      "--method",
      "POST",
      "repos/" + env.GITHUB_REPOSITORY + "/git/refs",
      "-f",
      "ref=refs/tags/" + tag,
      "-f",
      "sha=" + sha,
    );
  }
  const exact = rest("git/ref/tags/" + tag);
  if (exact.object.type !== "commit" || exact.object.sha !== sha)
    throw Error("Tag readback failed");
  const published = publishedReleases().find((r) => r.tag_name === tag);
  if (published?.draft)
    throw Error("Existing draft release needs owner review");
  if ((await deployed()) !== provedVersion)
    throw Error("Active version changed before release");
  if (!published) {
    if (!notes) throw Error("Release disappeared during publication");
    const directory = mkdtempSync(resolve(tmpdir(), "overlap-notes-"));
    try {
      const file = resolve(directory, "notes.md");
      writeFileSync(file, notes, { mode: 0o600 });
      gh(
        "release",
        "create",
        tag,
        "--verify-tag",
        "--title",
        tag,
        "--notes-file",
        file,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  const release = JSON.parse(
    gh("release", "view", tag, "--json", "isDraft,tagName"),
  );
  if (release.isDraft !== false || release.tagName !== tag)
    throw Error("Release readback failed");
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await publish();
