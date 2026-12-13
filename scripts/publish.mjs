import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installationConfig } from "./install-config.mjs";
export function verifyAuthority(env, pr, issue, checked, main, version) {
  const sha = env.CANDIDATE,
    repo = env.GITHUB_REPOSITORY;
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    checked !== sha ||
    main !== sha ||
    env.GITHUB_SHA !== sha ||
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
async function publish() {
  const env = process.env,
    run = (bin, args) =>
      execFileSync(bin, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      }).trim();
  const gh = (...args) => run("gh", args),
    rest = (p) =>
      JSON.parse(gh("api", "repos/" + env.GITHUB_REPOSITORY + "/" + p));
  if (!/^\d+$/.test(env.VERSION_PR) || !/^\d+$/.test(env.EVIDENCE))
    throw Error("Expected numeric evidence IDs");
  const pkg = JSON.parse(readFileSync("package.json", "utf8")),
    tag = "v" + pkg.version,
    sha = env.CANDIDATE;
  const verify = () =>
    verifyAuthority(
      env,
      rest("pulls/" + env.VERSION_PR),
      rest("issues/" + env.EVIDENCE),
      run("git", ["rev-parse", "HEAD"]),
      rest("branches/main").commit.sha,
      pkg.version,
    );
  verify();
  if (process.argv[2] === "verify") return;
  if (process.argv[2] !== "publish") throw Error("Expected publish mode");
  const configured = new URL(env.PUBLIC_ORIGIN),
    origin = configured.origin;
  if (
    configured.protocol !== "https:" ||
    origin !== env.PUBLIC_ORIGIN ||
    !env.WORKER_NAME?.match(/^[a-z0-9-]+$/)
  )
    throw Error("Invalid production bindings");
  // A failed API call must abort. An empty matching-refs array proves absence.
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
  const before = await deployed();
  let active = before ? await readActive() : null;
  if (before && active?.deployment !== before)
    throw Error("Origin and Worker deployment disagree");
  if (active?.commit !== sha && (before || "first") !== env.PREVIOUS_VERSION)
    throw Error("Previous deployment changed");
  if (!env.READINESS_TOKEN)
    throw Error("Missing deployment readiness credential");
  if (active?.commit !== sha) {
    const config = installationConfig(
      JSON.parse(readFileSync("wrangler.json", "utf8")),
      origin,
      env.WORKER_NAME,
      { RELEASE_COMMIT: sha, RELEASE_VERSION: pkg.version },
    );
    writeFileSync(".build/publish.json", JSON.stringify(config));
    verify();
    run("node_modules/.bin/wrangler", [
      "deploy",
      "--no-bundle",
      "--config",
      ".build/publish.json",
      "--keep-vars",
    ]);
    active = await readActive();
  }
  if (
    active?.commit !== desired.commit ||
    active?.version !== desired.version ||
    !active?.deployment ||
    active.deployment !== (await deployed())
  )
    throw Error("Deployment readback failed");
  await checkInstallation(origin, env.READINESS_TOKEN);
  verify();
  if (!refs.length)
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
  const exact = rest("git/ref/tags/" + tag);
  if (exact.object.sha !== sha) throw Error("Tag readback failed");
  const published = JSON.parse(
    gh("release", "list", "--limit", "100", "--json", "tagName,isDraft"),
  ).find((r) => r.tagName === tag);
  if (published?.isDraft)
    throw Error("Existing draft release needs owner review");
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
  if (
    JSON.parse(gh("release", "view", tag, "--json", "isDraft,tagName")).isDraft
  )
    throw Error("Release readback failed");
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await publish();
