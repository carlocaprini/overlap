import { useEffect, type ReactNode } from "react";
import { ReleaseLinks, useInstalledVersion } from "./release";
import type { Locale } from "../domain/config";
import { Brand, LocalePicker, Theme, repo, tr, useLanguage } from "./common";

function TimePoster({ lang }: { lang: Locale }) {
  return (
    <svg
      className="poster"
      viewBox="0 0 480 380"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <pattern
          id="poster-grid"
          width="60"
          height="380"
          patternUnits="userSpaceOnUse"
        >
          <path d="M.5 0v380" stroke="#241b2f" opacity=".14" />
        </pattern>
      </defs>
      <rect width="480" height="380" rx="22" fill="#ffb79b" />
      <rect width="480" height="380" rx="22" fill="url(#poster-grid)" />
      <g fill="#241b2f" fontWeight="700">
        <text x="32" y="46" fontSize="24">
          overlap.
        </text>
        <image href="/mark.svg" x="85" y="57" width="310" height="210" />
        <text x="32" y="286" fontSize="18">
          {lang === "it" ? "Scegli un orario" : "Choose a time"}
        </text>
        {["10:00", "10:30", "11:00"].map((time, i) => (
          <g key={time} transform={`translate(${32 + i * 143} 303)`}>
            <rect
              width="126"
              height="48"
              rx="10"
              fill={i === 0 ? "var(--primary)" : "var(--surface)"}
              stroke={i === 0 ? "var(--primary)" : "var(--control-border)"}
            />
            <text
              x="63"
              y="32"
              textAnchor="middle"
              fontSize="25"
              fill={i === 0 ? "var(--on-primary)" : "var(--text)"}
            >
              {time}
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}

export function ProjectHeader({ lang }: { lang: Locale }) {
  return (
    <header className="mast">
      <Brand href={lang === "it" ? "/it/" : "/?lang=en"} />
      <nav aria-label={tr(lang, "Project", "Progetto")}>
        <a className="github-link" href={repo}>
          <span aria-hidden="true" />
          GitHub
        </a>
      </nav>
    </header>
  );
}

export function HomePage({
  lang,
  preferences,
}: {
  lang: Locale;
  preferences?: ReactNode;
}) {
  const version = useInstalledVersion();
  const t = (en: string, it: string) => tr(lang, en, it);
  const steps = [
    [
      t("Connect your calendars", "Collega i tuoi calendari"),
      t(
        "Choose which calendars count as busy from one Google account and, if you use it, one iCloud account. Overlap writes appointments to the Google calendar you choose. iCloud is read-only.",
        "Scegli quali calendari controllare nel tuo account Google e, se lo usi, in un account iCloud. Gli appuntamenti vengono salvati nel calendario Google che indichi. iCloud viene consultato solo per la disponibilità.",
      ),
    ],
    [
      t("Set the terms of each invitation", "Decidi quando ricevere"),
      t(
        "In the private Control Center, set your weekly hours, days off, breaks and booking limits. Share a short link for a quick call or a longer appointment for a consultation.",
        "Nel Control Center privato imposti orari settimanali, giorni di chiusura, pause e limiti di prenotazione. Puoi creare un invito da 15 minuti per una chiamata e uno da 60 per una consulenza.",
      ),
    ],
    [
      t("Let your guest choose a time", "Lascia scegliere a chi prenota"),
      t(
        "Guests see free times in their own time zone and book without an account. Their confirmation lets them reschedule or cancel. The invitation can include a Google Meet link.",
        "Chi riceve il link vede gli orari liberi nel proprio fuso orario e prenota senza creare un account. Dalla conferma può spostare o annullare l’incontro. L’invito può includere un link Google Meet.",
      ),
    ],
  ];
  return (
    <>
      <ProjectHeader lang={lang} />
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
                "An open-source scheduler you host yourself. Share a booking link that respects your working hours and the time you keep for yourself.",
                "Overlap è un’agenda open source che puoi installare sulla tua infrastruttura. Condividi un invito che rispetta i tuoi orari e il tempo che tieni per te.",
              )}
            </p>
            <div className="actions">
              <a
                className="button primary"
                href={lang === "it" ? "/it/demo/" : "/demo/?lang=en"}
              >
                {t("Try the demo", "Prova la demo")}
              </a>
              <a className="button" href="#installation">
                {t("Install Overlap", "Installa Overlap")}
              </a>
              <a href="#how-it-works">{t("How it works", "Come funziona")}</a>
            </div>
          </div>
          <TimePoster lang={lang} />
        </section>
        <section id="how-it-works" className="home-section">
          <h2>{t("How Overlap works", "Come funziona Overlap")}</h2>
          <article className="agent-intro">
            <div>
              <h3>
                {t(
                  "Manage Overlap from your agent",
                  "Gestisci Overlap dal tuo agente",
                )}
              </h3>
              <p>
                {t(
                  "Overlap has a built-in Model Context Protocol (MCP) server. In the Control Center, choose what your agent can do: create invitations, change your availability, pause bookings or check the calendar connections.",
                  "Overlap nasce con un server MCP (Model Context Protocol) integrato. Dal Control Center scegli cosa può fare il tuo agente: creare inviti, modificare gli orari, sospendere le prenotazioni o controllare le connessioni ai calendari.",
                )}
              </p>
              <a href="/guides/mcp/" hrefLang="en">
                {t(
                  "Connect your agent",
                  "Guida per collegare il tuo agente (in inglese)",
                )}
              </a>
            </div>
            <blockquote>
              {t(
                "“Create a 30-minute consultation link and leave 15 minutes free after each appointment.”",
                "«Crea un invito da 30 minuti per le consulenze e lasciami 15 minuti liberi dopo ogni appuntamento.»",
              )}
            </blockquote>
          </article>
          <div className="feature-grid">
            {steps.map(([title, body]) => (
              <article key={title}>
                <h3>{title}</h3>
                <p>{body}</p>
              </article>
            ))}
          </div>
        </section>
        <section className="home-section project-info">
          <div>
            <h2>{t("What your guests see", "Cosa vede chi prenota")}</h2>
            <p>
              {t(
                "Each link opens its own invitation, in English or Italian. Guests see the available times and the details you’ve chosen to share. Your event titles, calendar names and other guests’ bookings stay private.",
                "Ogni link apre il suo invito, in italiano o in inglese. Chi prenota vede gli orari disponibili e i dettagli che hai scelto di condividere. I titoli degli eventi, i nomi dei calendari e gli appuntamenti degli altri ospiti restano privati.",
              )}
            </p>
          </div>
          <div id="installation">
            <h2>{t("Run your own Overlap", "Installa il tuo Overlap")}</h2>
            <p>
              {t(
                "Overlap is open source under the MIT license. Each installation serves one host. To run it on Cloudflare Workers, you need a Cloudflare account, Turnstile keys, a private owner password and Google OAuth credentials for calendar access.",
                "Overlap è open source con licenza MIT. Ogni installazione gestisce l’agenda di una persona. Per ospitarlo su Cloudflare Workers servono un account Cloudflare, le chiavi Turnstile, una password privata per il Control Center e credenziali Google OAuth per l’accesso ai calendari.",
              )}
            </p>
            <p>
              {t(
                "You can try the app locally with simulated calendars.",
                "Puoi provarlo in locale con calendari simulati.",
              )}
            </p>
            <a href="/guides/install/" hrefLang="en">
              {t(
                "Read the installation guide",
                "Leggi la guida all’installazione (in inglese)",
              )}
            </a>
          </div>
        </section>
      </main>
      <footer className="home-footer">
        <Brand href={lang === "it" ? "/it/" : "/?lang=en"} />
        <div className="footer-links">
          <span>
            {t("Created by", "Creato da")}{" "}
            <a href="https://carlocaprini.com/">Carlo Caprini</a>
          </span>
          <a href="/license.txt">{t("MIT license", "Licenza MIT")}</a>
          <a href={repo + "/issues"}>{t("Feedback", "Segnalazioni")}</a>
          <ReleaseLinks version={version} lang={lang} />
        </div>
        <div className="preferences">
          {preferences ?? (
            <>
              <a lang="en" href="/?lang=en">
                English
              </a>
              <a lang="it" href="/it/">
                Italiano
              </a>
            </>
          )}
        </div>
      </footer>
    </>
  );
}

export function Home() {
  const [lang, setLang] = useLanguage();
  useEffect(() => {
    document.title =
      tr(lang, "Where our time meets", "Dove il nostro tempo si incontra") +
      " · Overlap";
  }, [lang]);
  return (
    <HomePage
      lang={lang}
      preferences={
        <>
          <LocalePicker lang={lang} onChange={setLang} />
          <Theme lang={lang} />
        </>
      }
    />
  );
}
