import { useEffect, useState } from "react";
import { optionalStorage } from "./storage";
import { repo } from "./common";
import type { Locale } from "../domain/config";

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
function validVersion(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 128 ||
    !versionPattern.test(value)
  )
    return false;
  const prerelease = value.split("+")[0].split("-").slice(1).join("-");
  return !prerelease
    .split(".")
    .some(
      (part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith("0"),
    );
}
const releases = repo + "/releases";
const storage = optionalStorage("localStorage");

export function useInstalledVersion(enabled = true) {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) {
      setVersion(null);
      return;
    }
    const controller = new AbortController();
    void fetch("/api/v1/version", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((result: unknown) => {
        if (controller.signal.aborted) return;
        const value =
          result && typeof result === "object"
            ? (result as { version?: unknown }).version
            : null;
        setVersion(validVersion(value) ? value : null);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [enabled]);
  return version;
}

export function ReleaseLinks({
  version,
  lang = "en",
}: {
  version: string | null;
  lang?: Locale;
}) {
  return (
    <>
      {version && (
        <a href={releases + "/tag/v" + encodeURIComponent(version)}>
          v{version}
        </a>
      )}
      <a href={releases}>{lang === "it" ? "Novità" : "Changelog"}</a>
    </>
  );
}

export function GuideRelease() {
  const version = useInstalledVersion();
  return <ReleaseLinks version={version} />;
}

export function WhatsNew({ version }: { version: string | null }) {
  const [notes, setNotes] = useState<{
    version: string;
    excerpt: string;
    truncated: boolean;
  } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    setNotes(null);
    setDismissed(false);
    if (!version) return;
    if (storage.getItem("overlap.release.dismissed") === version) {
      setDismissed(true);
      return;
    }
    const controller = new AbortController();
    void fetch("/release-notes.json", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        if (controller.signal.aborted || !data || typeof data !== "object")
          return;
        const item = data as Record<string, unknown>;
        if (
          item.version === version &&
          typeof item.excerpt === "string" &&
          item.excerpt.length > 0 &&
          item.excerpt.length <= 900 &&
          typeof item.truncated === "boolean"
        )
          setNotes({
            version,
            excerpt: item.excerpt,
            truncated: item.truncated,
          });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [version]);
  if (!version || !notes || notes.version !== version || dismissed) return null;
  return (
    <section className="release-notes">
      <h3>What's new in v{version}</h3>
      <p>
        {notes.excerpt}
        {notes.truncated ? "…" : ""}
      </p>
      <a href={releases + "/tag/v" + encodeURIComponent(version)}>
        Read release notes
      </a>{" "}
      <button
        type="button"
        onClick={() => {
          storage.setItem("overlap.release.dismissed", version);
          setDismissed(true);
        }}
      >
        Dismiss
      </button>
    </section>
  );
}
