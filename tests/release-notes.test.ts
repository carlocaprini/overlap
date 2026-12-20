import { test } from "node:test";
import assert from "node:assert/strict";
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
