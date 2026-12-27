import {
  useEffect,
  useState,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { optionalStorage } from "./storage";
const themeStorage = optionalStorage("localStorage");
import type { Locale } from "../domain/config";
export const repo = "https://github.com/carlocaprini/overlap";
export const language = (): Locale => {
  if (
    ["/", "/it/", "/demo", "/demo/", "/it/demo", "/it/demo/"].includes(
      location.pathname,
    )
  )
    return location.pathname.startsWith("/it/") ? "it" : "en";
  const value = new URLSearchParams(location.search).get("lang");
  return value === "it" ||
    (!value &&
      (location.pathname.startsWith("/it/") ||
        navigator.language.startsWith("it")))
    ? "it"
    : "en";
};
export function useLanguage(syncDocument = true) {
  const [lang, set] = useState<Locale>(language);
  useEffect(() => {
    if (syncDocument) document.documentElement.lang = lang;
  }, [lang, syncDocument]);
  return [
    lang,
    (next: Locale) => {
      set(next);
      const u = new URL(location.href);
      if (["/", "/it/", "/demo", "/demo/", "/it/demo/"].includes(u.pathname)) {
        u.pathname =
          (next === "it" ? "/it" : "") +
          (u.pathname.includes("demo") ? "/demo" : "") +
          "/";
        u.searchParams.delete("lang");
        history.replaceState(history.state, "", u);
        void fetch(u.pathname)
          .then((response) => {
            if (!response.ok) throw new Error("Localized page unavailable");
            return response.text();
          })
          .then((html) => {
            if (location.pathname !== u.pathname) return;
            const parsed = new DOMParser().parseFromString(html, "text/html");
            const canonical = parsed
              .querySelector('link[rel="canonical"]')
              ?.getAttribute("href");
            if (
              !parsed.title ||
              !canonical ||
              new URL(canonical, location.origin).pathname !== u.pathname
            )
              throw new Error("Invalid localized metadata");
            document.title = parsed.title;
            const selector =
              'meta[name="description"], meta[name="robots"], meta[property^="og:"], meta[name^="twitter:"], link[rel="canonical"], link[rel="alternate"][hreflang]';
            document.head
              .querySelectorAll(selector)
              .forEach((element) => element.remove());
            parsed.head
              .querySelectorAll(selector)
              .forEach((element) =>
                document.head.insertAdjacentHTML(
                  "beforeend",
                  element.outerHTML,
                ),
              );
          })
          .catch(() => {
            if (location.pathname === u.pathname) location.assign(u.href);
          });
        return;
      } else u.searchParams.set("lang", next);
      history.replaceState(history.state, "", u);
    },
  ] as const;
}
export type Pair = [string, string];
export const tr = (lang: Locale, en: string, it: string) =>
  lang === "it" ? it : en;
export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public retryAfterSeconds?: number,
    public fields: string[] = [],
  ) {
    super(code);
  }
}
export async function api<T>(
  path: string,
  body?: unknown,
  csrf?: string,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch("/api/v1" + path, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined
        ? {}
        : {
            "Content-Type": "application/json",
            ...(csrf ? { "X-CSRF": csrf } : {}),
          },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  let payload: unknown;
  if (!r.ok && (path === "/login" || path === "/admin/state")) {
    // Owner sign-in can recover using HTTP status alone. Guest writes need an explicit application outcome.
    payload = (await r.json().catch(() => null)) ?? {};
  } else {
    payload = await r.json();
  }
  const data = payload as T & { error?: string; fields?: unknown };
  if (!r.ok) {
    const delay = Number(r.headers.get("Retry-After"));
    throw new ApiError(
      data.error || "unavailable",
      r.status,
      Number.isInteger(delay) && delay > 0 ? delay : undefined,
      Array.isArray(data.fields)
        ? data.fields
            .slice(0, 8)
            .filter((v): v is string => typeof v === "string")
        : [],
    );
  }
  return data;
}
export function Brand({
  href = "/",
  onClick,
}: {
  href?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  return (
    <a className="brand" href={href} onClick={onClick} aria-label="Overlap">
      <img src="/mark.svg" alt="" />
      overlap<span>.</span>
    </a>
  );
}
export function Theme({ lang = "en" }: { lang?: Locale }) {
  const [mode, set] = useState(
    () => themeStorage.getItem("overlap.theme") || "system",
  );
  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    themeStorage.setItem("overlap.theme", mode);
  }, [mode]);
  return (
    <label className="compact">
      {tr(lang, "Theme", "Tema")}{" "}
      <select
        aria-label={tr(lang, "Theme", "Tema")}
        value={mode}
        onChange={(e) => set(e.target.value)}
      >
        {[
          ["system", "System", "Sistema"],
          ["light", "Light", "Chiaro"],
          ["dark", "Dark", "Scuro"],
        ].map(([value, en, it]) => (
          <option key={value} value={value}>
            {tr(lang, en, it)}
          </option>
        ))}
      </select>
    </label>
  );
}
export function LocalePicker({
  lang,
  onChange,
}: {
  lang: Locale;
  onChange: (l: Locale) => void;
}) {
  return (
    <label className="compact">
      <span className="sr">{tr(lang, "Language", "Lingua")}</span>
      <select value={lang} onChange={(e) => onChange(e.target.value as Locale)}>
        <option value="en">English</option>
        <option value="it">Italiano</option>
      </select>
    </label>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      {label}
      {children}
    </label>
  );
}
export type NoticeTone = "info" | "error" | "warning";

export function Notice({
  children,
  tone = "info",
}: {
  children: ReactNode;
  tone?: NoticeTone;
}) {
  return (
    <p role="status" className="notice" data-tone={tone}>
      {children}
    </p>
  );
}
