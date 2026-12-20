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
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const sections = [];
  let openFence;
  for (let i = 0; i < lines.length; i++) {
    const fence = lines[i].match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      const marker = fence[1];
      if (!openFence) openFence = marker;
      else if (
        marker[0] === openFence[0] &&
        marker.length >= openFence.length &&
        /^\s*$/.test(lines[i].slice(fence[0].length))
      )
        openFence = undefined;
      continue;
    }
    if (openFence) continue;
    const heading = lines[i].match(/^ {0,3}##\s+(.+?)\s*#*\s*$/);
    if (heading) sections.push({ index: i, title: heading[1].trim() });
  }
  if (openFence) throw Error("Unclosed fenced block in changelog");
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
    sections.find((section) => section.index > start)?.index ?? lines.length;
  const notes = lines.slice(start, end).join("\n").trim();
  const content = lines
    .slice(start + 1, end)
    .filter((line) => line.trim() && !/^\s*#{1,6}(?:\s|$)/.test(line));
  if (!content.length) throw Error("Empty release section");
  return notes + "\n";
}
