import { useEffect, useState, type ReactNode } from "react";
import type { Locale } from "../domain/config";
export const repo = "https://github.com/carlocaprini/overlap";
export const language = (): Locale => {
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
        u.searchParams.set("lang", next);
      } else u.searchParams.set("lang", next);
      history.replaceState(null, "", u);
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
  const data = (await r.json()) as T & { error?: string; fields?: unknown };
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
export function Brand() {
  return (
    <a className="brand" href="/" aria-label="Overlap">
      <img src="/mark.svg" alt="" />
      overlap<span>.</span>
    </a>
  );
}
export function Theme({ lang = "en" }: { lang?: Locale }) {
  const [mode, set] = useState(
    () => localStorage.getItem("overlap.theme") || "system",
  );
  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    localStorage.setItem("overlap.theme", mode);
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
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="notice">
      {children}
    </p>
  );
}
export function Home() {
  const [lang, setLang] = useLanguage();
  const t = (a: string, b: string) => tr(lang, a, b);
  const demo = lang === "it" ? "/it/demo/" : "/demo/?lang=en";
  return (
    <>
      <header className="mast">
        <Brand />
        <nav>
          <LocalePicker lang={lang} onChange={setLang} />
          <Theme lang={lang} />
          <a href={repo}>GitHub ↗</a>
        </nav>
      </header>
      <main className="home">
        <section className="hero">
          <div>
            <h1>
              {t("Where our", "Dove il nostro")}
              <br />
              <em>{t("time meets.", "tempo si incontra.")}</em>
            </h1>
            <p>
              {t(
                "Share a booking link that respects your calendar, your working hours and the time you keep for yourself.",
                "Condividi un invito che rispetta il tuo calendario, i tuoi orari e il tempo che tieni per te.",
              )}
            </p>
            <div className="actions">
              <a className="button primary" href={demo}>
                {t("Try the demo", "Prova la demo")} ↗
              </a>
              <a href={repo + "#installation"}>
                {t("Install your own", "Installa Overlap")} →
              </a>
            </div>
          </div>
          <div className="poster" aria-hidden="true">
            <div className="poster-top">
              overlap. <span>○ ○</span>
            </div>
            <div className="orbit">
              <i />
              <b />
            </div>
            <div className="poster-bottom">
              <strong>10:00</strong>
              <span>———</span>
              <strong>10:30</strong>
            </div>
          </div>
        </section>
        <section className="feature-grid">
          {[
            [
              t("Your calendars", "I tuoi calendari"),
              t(
                "Choose the calendars to check from one Google account and optionally one iCloud account. Overlap uses one Google calendar for appointments.",
                "Scegli i calendari di un account Google e, se vuoi, di un account iCloud. Gli appuntamenti usano un solo calendario Google.",
              ),
            ],
            [
              t("Your availability", "La tua disponibilità"),
              t(
                "Set weekly windows, breaks between meetings and daily or weekly limits. Share a different invitation for each kind of meeting.",
                "Imposta orari settimanali, pause e limiti giornalieri o settimanali. Crea un invito per ogni tipo di incontro.",
              ),
            ],
            [
              t("Your installation", "La tua installazione"),
              t(
                "Run the open-source application on your Cloudflare account. Manage it in the Control Center or with scoped MCP tools.",
                "Ospita il progetto open source sul tuo account Cloudflare. Gestiscilo dal Control Center o tramite strumenti MCP con permessi mirati.",
              ),
            ],
          ].map(([h, p]) => (
            <article key={h}>
              <h2>{h}</h2>
              <p>{p}</p>
            </article>
          ))}
        </section>
      </main>
      <footer>
        <Brand />
        <a href={repo + "/graphs/contributors"}>
          {t(
            "Built by Overlap contributors",
            "Realizzato dai contributori di Overlap",
          )}
        </a>
        <a href={repo + "/blob/main/LICENSE"}>MIT</a>
        <a href={repo + "/issues"}>{t("Feedback", "Segnalazioni")}</a>
      </footer>
    </>
  );
}
