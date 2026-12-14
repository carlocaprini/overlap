import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installationConfig } from "./install-config.mjs";
export function verifyAuthority(
  env,
  pr,
  issue,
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
    (!completingTag && (main !== sha || env.GITHUB_SHA !== sha)) ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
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
  if (
    issue.user.login !== env.GITHUB_REPOSITORY_OWNER ||
    issue.state !== "closed" ||
    issue.pull_request ||
    !issue.body.split(/\r?\n/).includes("Verified release candidate " + sha)
  )
    throw Error("Missing owner verification for this candidate");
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
  if (!/^\d+$/.test(env.VERSION_PR) || !/^\d+$/.test(env.EVIDENCE))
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
    const historical = main !== sha || env.GITHUB_SHA !== sha;
    const completionOnly = historical || existingTag;
    if (historical) {
      for (const tip of new Set([main, env.GITHUB_SHA])) {
        if (
          tip !== sha &&
          rest("compare/" + sha + "..." + tip).status !== "ahead"
        )
          throw Error("Candidate is not a reachable main ancestor");
      }
    }
    verifyAuthority(
      env,
      rest("pulls/" + env.VERSION_PR),
      rest("issues/" + env.EVIDENCE),
      run("git", ["rev-parse", "HEAD"]),
      main,
      pkg.version,
      completionOnly,
    );
    return completionOnly;
  };
  const completionOnly = verify();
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
  const deployed = async () => {
    if (!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID || ""))
      throw Error("Invalid Cloudflare account");
    const u =
      "https://api.cloudflare.com/client/v4/accounts/" +
      env.CLOUDFLARE_ACCOUNT_ID +
      "/workers/scripts/" +
      env.WORKER_NAME +
      "/deployments";
    const response = await fetch(u, {
      headers: { Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (response.status === 404 && data.errors?.some((e) => e.code === 10007))
      return null;
    if (!response.ok || !data.success)
      throw Error("Cannot verify active Cloudflare deployment");
    return activeVersion(data.result.deployments);
  };
  const artifact = artifactDigest(root),
    target = [origin, env.CLOUDFLARE_ACCOUNT_ID, env.WORKER_NAME];
  const proofFor = (id) => uploadProof(target, sha, artifact, id);
  const receipts = () =>
    JSON.parse(
      gh(
        "api",
        "--paginate",
        "--slurp",
        "repos/" +
          env.GITHUB_REPOSITORY +
          "/issues/" +
          env.EVIDENCE +
          "/comments?per_page=100",
      ),
    )
      .flat()
      .filter((row) => row.user?.id === 41898282 && row.user?.type === "Bot")
      .map((row) => row.body);
  const before = await deployed();
  let active = before ? await readActive() : null;
  if (before && active?.deployment !== before)
    throw Error("Origin and Worker deployment disagree");
  const recovered =
    before && active?.commit === sha && receipts().includes(proofFor(before));
  if (completionOnly && !recovered)
    throw Error("Historical release requires the proven active upload");
  if (!recovered && (before || "first") !== env.PREVIOUS_VERSION)
    throw Error("Previous deployment changed");
  if (!env.READINESS_TOKEN)
    throw Error("Missing deployment readiness credential");
  let provedVersion = recovered ? before : null;
  if (!recovered) {
    const config = installationConfig(
      JSON.parse(readFileSync(resolve(root, "wrangler.json"), "utf8")),
      origin,
      env.WORKER_NAME,
      { RELEASE_COMMIT: sha, RELEASE_VERSION: pkg.version },
    );
    writeFileSync(resolve(root, ".build/publish.json"), JSON.stringify(config));
    if (verify()) throw Error("Main advanced before upload");
    const output = resolve(
      mkdtempSync(resolve(root, ".build/upload-")),
      "result.jsonl",
    );
    if ((await deployed()) !== before)
      throw Error("Previous deployment changed");
    run(
      "node_modules/.bin/wrangler",
      [
        "deploy",
        "--no-bundle",
        "--config",
        ".build/publish.json",
        "--keep-vars",
      ],
      { WRANGLER_OUTPUT_FILE_PATH: output },
    );
    provedVersion = uploadedVersion(
      readFileSync(output, "utf8"),
      env.WORKER_NAME,
    );
    if ((await deployed()) !== provedVersion)
      throw Error("Uploaded version is not active");
    const proof = proofFor(provedVersion);
    gh(
      "api",
      "--method",
      "POST",
      "repos/" +
        env.GITHUB_REPOSITORY +
        "/issues/" +
        env.EVIDENCE +
        "/comments",
      "-f",
      "body=" + proof,
    );
    if (!receipts().includes(proof))
      throw Error("Upload proof readback failed");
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
  const published = JSON.parse(
    gh(
      "api",
      "--paginate",
      "--slurp",
      "repos/" + env.GITHUB_REPOSITORY + "/releases?per_page=100",
    ),
  )
    .flat()
    .find((r) => r.tag_name === tag);
  if (published?.draft)
    throw Error("Existing draft release needs owner review");
  if ((await deployed()) !== provedVersion)
    throw Error("Active version changed before release");
  if (!published)
    gh(
      "release",
      "create",
      tag,
      "--verify-tag",
      "--title",
      tag,
      "--notes-file",
      "CHANGELOG.md",
    );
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
