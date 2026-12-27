import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error This shared Markdown module is written in JavaScript.
import { extractReleaseNotes } from "../scripts/release-notes.mjs";

test("extracts exact complete release sections, respecting fenced headings", () => {
  const text =
    "# Changelog\r\n\r\n## 1.2.0\r\n\r\n### Minor\r\n\r\n- One\r\n  continued\r\n\r\n```md\r\n## 9.9.9\r\n```\r\n\r\n## 1.1.0\r\n\r\n- Two\r\n";
  assert.equal(
    extractReleaseNotes(text, "1.2.0"),
    "## 1.2.0\n\n### Minor\n\n- One\n  continued\n\n```md\n## 9.9.9\n```\n",
  );
  assert.equal(extractReleaseNotes(text, "1.1.0"), "## 1.1.0\n\n- Two\n");
  assert.throws(
    () => extractReleaseNotes(text, "1.2"),
    /Invalid release version/,
  );
  assert.throws(
    () => extractReleaseNotes(text, "1.2.0-01"),
    /Invalid release version/,
  );
  assert.throws(() => extractReleaseNotes(text, "1.2.1"), /Missing/);
  assert.throws(
    () => extractReleaseNotes("## 1.2.0\n- a\n## 1.2.0\n- b", "1.2.0"),
    /duplicate/,
  );
  assert.throws(
    () => extractReleaseNotes("## 1.2.0\n### Changes\n", "1.2.0"),
    /Empty/,
  );
  assert.throws(
    () => extractReleaseNotes("## 1.2.0\n```\n- a", "1.2.0"),
    /Unclosed/,
  );
  assert.equal(
    extractReleaseNotes("## 2.0.0-rc.1\n- preview", "2.0.0-rc.1"),
    "## 2.0.0-rc.1\n- preview\n",
  );
});

test("preserves nested Markdown and comments, and stops at Setext headings", () => {
  const text =
    "## 1.2.0\n\n- Details\n  ## Nested\n  More text\n\n<!--\n## Not a release\n-->\n\n- After comment\n\n1.1.0\n-----\n- Old notes\n";
  assert.equal(
    extractReleaseNotes(text, "1.2.0"),
    "## 1.2.0\n\n- Details\n  ## Nested\n  More text\n\n<!--\n## Not a release\n-->\n\n- After comment\n",
  );
  assert.equal(
    extractReleaseNotes(text, "1.1.0"),
    "1.1.0\n-----\n- Old notes\n",
  );
  assert.throws(
    () => extractReleaseNotes("## 1.2.0\n<!--\n## Hidden\n-->\n", "1.2.0"),
    /Empty/,
  );
  assert.throws(
    () => extractReleaseNotes("## 1.2.0\n```\n```\n", "1.2.0"),
    /Empty/,
  );
  assert.throws(
    () => extractReleaseNotes("## 1.2.0\n<!-- inline -->\n", "1.2.0"),
    /Empty/,
  );
});

test("rejects unclosed fences after substantive nested content", () => {
  for (const body of [
    "- Substantive item\n\n  ```md\n  unfinished\n",
    "> Substantive quote\n>\n> ```md\n> unfinished\n",
    "- First item\n- Second item\n\n  ```md\n  unfinished\n",
  ]) {
    assert.throws(
      () => extractReleaseNotes("## 1.2.0\n\n" + body, "1.2.0"),
      /Unclosed/,
    );
  }
});

test("the generated public artifact contains only bounded installed release notes", () => {
  const root = mkdtempSync(join(tmpdir(), "overlap-release-artifact-"));
  try {
    mkdirSync(join(root, "dist"));
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "LICENSE"), "Synthetic license");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ version: "9.8.7" }),
    );
    writeFileSync(
      join(root, "dist/index.html"),
      '<html lang="en"><title>Fixture</title><div id="root"></div></html>',
    );
    for (const guide of ["install", "limits", "mcp", "statistics"])
      writeFileSync(join(root, "docs", guide + ".md"), "# Synthetic guide\n");
    const changelog = (text: string) =>
      "# Changelog\n\n## Unreleased\n- pending-sentinel\n\n## 9.9.0\n- newer-sentinel\n\n## 9.8.7\n\n### Changes\n\n<!-- private-comment-sentinel -->\n\n- " +
      "<!-- novita -->" +
      text +
      "<!-- /novita -->" +
      "\n\n## 9.8.6\n- older-sentinel\n";
    writeFileSync(join(root, "CHANGELOG.md"), changelog("Public improvement"));
    const script = fileURLToPath(
      new URL("../scripts/static-pages.mjs", import.meta.url),
    );
    const generate = () =>
      execFileSync(
        process.execPath,
        ["--import", import.meta.resolve("tsx"), script],
        {
          cwd: root,
          stdio: "pipe",
          env: {
            ...process.env,
            PUBLIC_ORIGIN: "",
            TSX_TSCONFIG_PATH: fileURLToPath(
              new URL("../tsconfig.json", import.meta.url),
            ),
          },
        },
      );
    generate();
    const raw = readFileSync(join(root, "dist/release-notes.json"), "utf8");
    const artifact = JSON.parse(raw);
    assert.equal(artifact.version, "9.8.7");
    assert.equal(artifact.truncated, false);
    assert.equal(artifact.excerpt, "Public improvement");
    for (const forbidden of [
      "pending-sentinel",
      "newer-sentinel",
      "older-sentinel",
      "private-comment-sentinel",
    ])
      assert.equal(raw.includes(forbidden), false);
    writeFileSync(
      join(root, "CHANGELOG.md"),
      changelog("Public improvement " + "x".repeat(950)),
    );
    generate();
    const bounded = JSON.parse(
      readFileSync(join(root, "dist/release-notes.json"), "utf8"),
    );
    assert.equal(bounded.version, "9.8.7");
    assert.equal(bounded.truncated, true);
    assert.equal(bounded.excerpt.length, 900);
    writeFileSync(
      join(root, "CHANGELOG.md"),
      "# Changelog\n\n## 9.8.7\n- Technical-only change.\n",
    );
    generate();
    assert.equal(
      JSON.parse(readFileSync(join(root, "dist/release-notes.json"), "utf8")),
      null,
    );
    writeFileSync(
      join(root, "CHANGELOG.md"),
      "# Changelog\n\n## 9.8.6\n- Older\n",
    );
    generate();
    assert.equal(
      JSON.parse(readFileSync(join(root, "dist/release-notes.json"), "utf8")),
      null,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
