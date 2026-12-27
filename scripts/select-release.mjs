import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function selectRelease(env, prs) {
  if (
    env.GITHUB_REF !== "refs/heads/main" ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)
  )
    throw Error("Expected main release event");
  if (!Array.isArray(prs)) throw Error("Invalid PR response");
  const candidates = prs.filter(
    (pr) =>
      pr.merged_at &&
      pr.base?.ref === "main" &&
      pr.base?.repo?.full_name === env.GITHUB_REPOSITORY &&
      pr.head?.ref === "changeset-release/main" &&
      pr.head?.repo?.full_name === env.GITHUB_REPOSITORY &&
      /^Release v\d+\.\d+\.\d+$/.test(pr.title),
  );
  if (env.GITHUB_EVENT_NAME === "push") {
    const matches = candidates.filter(
      (pr) => pr.merge_commit_sha === env.GITHUB_SHA,
    );
    if (matches.length > 1) throw Error("Ambiguous version PR");
    return matches[0] ?? null;
  }
  candidates.sort((a, b) => b.merged_at.localeCompare(a.merged_at));
  if (
    !candidates.length ||
    (candidates[1] && candidates[0].merged_at === candidates[1].merged_at)
  )
    throw Error("Cannot select latest version PR");
  return candidates[0];
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const env = process.env;
  const endpoint =
    env.GITHUB_EVENT_NAME === "push"
      ? `commits/${env.GITHUB_SHA}/pulls`
      : "pulls?state=closed&per_page=100";
  const output = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${env.GITHUB_REPOSITORY}/${endpoint}`,
    ],
    { encoding: "utf8" },
  );
  const pr = selectRelease(env, JSON.parse(output).flat());
  if (pr) {
    if (
      !/^[a-f0-9]{40}$/.test(pr.merge_commit_sha) ||
      !Number.isSafeInteger(pr.number)
    )
      throw Error("Invalid selected PR");
    appendFileSync(
      env.GITHUB_OUTPUT,
      `candidate=${pr.merge_commit_sha}\npr=${pr.number}\n`,
    );
  }
}
