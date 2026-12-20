import { marked } from "marked";

const semver =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function extractReleaseNotes(markdown, version) {
  if (
    typeof version !== "string" ||
    version.length > 128 ||
    !semver.test(version)
  )
    throw Error("Invalid release version");
  const prerelease = version.split("+")[0].split("-").slice(1).join("-");
  if (
    prerelease
      .split(".")
      .some(
        (part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith("0"),
      )
  )
    throw Error("Invalid release version");
  const tokens = marked.lexer(markdown.replace(/\r\n?/g, "\n"));
  const sections = tokens
    .map((token, index) => ({ token, index }))
    .filter(({ token }) => token.type === "heading" && token.depth === 2)
    .map(({ token, index }) => ({ index, title: token.text.trim() }));
  if (
    sections.some(
      (section) =>
        section.title !== version && section.title.startsWith(version + " "),
    )
  )
    throw Error("Malformed release heading");
  const matches = sections.filter((section) => section.title === version);
  if (matches.length !== 1) throw Error("Missing or duplicate release section");
  const start = matches[0].index;
  const end =
    sections.find((section) => section.index > start)?.index ?? tokens.length;
  const selected = tokens.slice(start, end);
  const substantive = (token) => {
    if (
      token.type === "space" ||
      token.type === "heading" ||
      token.type === "hr"
    )
      return false;
    if (token.type === "list")
      return token.items
        .map((item) => item.tokens.map(substantive).some(Boolean))
        .some(Boolean);
    if (token.type === "blockquote")
      return token.tokens.map(substantive).some(Boolean);
    if (token.type === "code") {
      const opening = token.raw.match(/^ {0,3}(`{3,}|~{3,})/);
      if (opening) {
        const lines = token.raw.trimEnd().split("\n");
        const closing =
          lines.length > 1 && lines.at(-1).match(/^ {0,3}(`{3,}|~{3,})\s*$/);
        if (
          !closing ||
          closing[1][0] !== opening[1][0] ||
          closing[1].length < opening[1].length
        )
          throw Error("Unclosed fenced block in changelog");
      }
      return Boolean(token.text.trim());
    }
    const text = token.text ?? token.raw ?? "";
    return Boolean(
      text
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<[^>]*>/g, "")
        .trim(),
    );
  };
  // Visit all selected tokens even after finding content so malformed fences fail.
  const hasContent = selected.slice(1).map(substantive).some(Boolean);
  if (!hasContent) throw Error("Empty release section");
  return (
    selected
      .map((token) => token.raw)
      .join("")
      .trim() + "\n"
  );
}
