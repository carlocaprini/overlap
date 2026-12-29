import { type ReactNode } from "react";
import { ReleaseLinks, useInstalledVersion } from "./release";
import type { Locale } from "../domain/config";
import { Brand, LocalePicker, Theme, repo, tr, useLanguage } from "./common";

function authorLink(lang: Locale, destination: "contact" | "creator") {
  const path = destination === "contact" ? "work/" : "";
  return `https://carlocaprini.com/${path}?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_${lang}_${destination}`;
}

export function ProjectHeader({ lang }: { lang: Locale }) {
  return (
    <header className="mast">
      <Brand href={lang === "it" ? "/it/" : "/"} />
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
  const demo = lang === "it" ? "/it/demo/" : "/demo/";
  const nav = (
    <>
      <a href="#how-it-works">{t("How it works", "Come funziona")}</a>
      <a href="#availability">{t("Availability", "Disponibilità")}</a>
      <a href="#focus-time">{t("Focus time", "Tempo di concentrazione")}</a>
      <a href="#business">{t("For businesses", "Per le aziende")}</a>
      <a href={repo}>GitHub</a>
      <a className="home-cta" href={demo}>
        {t("Try the demo", "Prova la demo")}
      </a>
    </>
  );
  const steps = [
    [
      t("Connect calendars", "Collega i calendari"),
      t(
        "Select the Google and optional iCloud calendars Overlap checks for conflicts. Guest appointments go to your chosen Google calendar.",
        "Seleziona i calendari Google e, se vuoi, iCloud che Overlap controlla per individuare gli impegni. Gli appuntamenti degli ospiti vengono aggiunti al calendario Google scelto.",
      ),
    ],
    [
      t("Set your rules", "Imposta le tue regole"),
      t(
        "Set your hours and limits for guest bookings and, separately, focus time.",
        "Imposta orari e limiti per le prenotazioni degli ospiti e, separatamente, per il tempo di concentrazione.",
      ),
    ],
    [
      t("Share or focus", "Condividi o concentrati"),
      t(
        "Share an invitation with a guest, or reserve focus time yourself or with an authorized agent.",
        "Condividi un invito con un ospite oppure riserva tempo di concentrazione direttamente o con un agente autorizzato.",
      ),
    ],
  ];
  return (
    <div className="homepage">
      <div className="home-dark home-top">
        <header className="home-header">
          <Brand href={lang === "it" ? "/it/" : "/"} />
          <nav
            className="home-desktop-nav"
            aria-label={t("Main navigation", "Navigazione principale")}
          >
            {nav}
          </nav>
          <details className="home-menu">
            <summary>{t("Menu", "Menu")}</summary>
            <nav aria-label={t("Main navigation", "Navigazione principale")}>
              {nav}
            </nav>
          </details>
        </header>
      </div>
      <main id="main-content">
        <div className="home-dark home-top">
          <section className="home-hero home-wrap">
            <div>
              <h1>
                {t(
                  "Where our time meets.",
                  "Dove il nostro tempo si incontra.",
                )}
              </h1>
              <h2>
                {t(
                  "Booking links for guests. Focus time with your agent.",
                  "Link di prenotazione per gli ospiti. Tempo di concentrazione con il tuo agente.",
                )}
              </h2>
              <p>
                {t(
                  "Share a booking link with guests, or use an authorized MCP agent to reserve private focus time for your work.",
                  "Condividi un link di prenotazione con i tuoi ospiti oppure usa un agente MCP autorizzato per riservare tempo di concentrazione privato al tuo lavoro.",
                )}
              </p>
              <div className="home-actions">
                <a className="home-cta" href={demo}>
                  {t("Try the demo", "Prova la demo")}
                </a>
                <a className="home-outline" href="#how-it-works">
                  {t("Explore how it works", "Scopri come funziona")}
                </a>
              </div>
              <p className="home-context">
                {t(
                  "Open source · Self-hosted · One host",
                  "Open source · Self-hosted · Per una persona",
                )}
              </p>
            </div>
            <figure className="home-figure">
              <img
                src={`/home-fixtures/consultation-${lang}.png`}
                alt={t(
                  "A consultation booking page showing 60-minute appointments and available times.",
                  "Pagina di prenotazione per una consulenza di 60 minuti con gli orari disponibili.",
                )}
              />
            </figure>
          </section>
        </div>
        <section id="how-it-works" className="home-block home-wrap">
          <h2>
            {t(
              "Made for the way you spend your time",
              "Pensato per il modo in cui gestisci il tuo tempo",
            )}
          </h2>
          <div className="home-steps">
            {steps.map(([title, body], i) => (
              <article key={title}>
                <span className="home-number">{i + 1}</span>
                <h3>{title}</h3>
                <p>{body}</p>
              </article>
            ))}
          </div>
        </section>
        <section id="focus-time" className="home-agent home-dark">
          <div className="home-wrap home-split">
            <div>
              <h2>
                {t(
                  "Focus time, with your agent",
                  "Tempo di concentrazione, con il tuo agente",
                )}
              </h2>
              <p>
                {t(
                  "Tell an authorized MCP agent what you want to work on. It can find an available time and reserve a private block with a title and an optional objective.",
                  "Di’ a un agente MCP autorizzato su cosa vuoi lavorare. Può trovare un orario disponibile e riservare un blocco privato con un titolo e un obiettivo facoltativo.",
                )}
              </p>
              <p>
                {t(
                  "Overlap checks all calendars you explicitly selected for availability and existing reservations against your focus rules. The block goes to your chosen eligible Google or iCloud calendar, which must also be selected for availability; it does not create a guest link or send an invitation.",
                  "Overlap verifica tutti i calendari che hai selezionato esplicitamente per la disponibilità e le prenotazioni esistenti rispetto alle tue regole di concentrazione. Il blocco viene aggiunto al calendario Google o iCloud idoneo che hai scelto, che deve essere selezionato anche per la disponibilità; non crea link per ospiti né invia inviti.",
                )}
              </p>
              <p>
                {t(
                  "iCloud focus writing is experimental; compatibility with iCloud accounts is not yet verified.",
                  "La scrittura del tempo di concentrazione su iCloud è sperimentale; la compatibilità con gli account iCloud non è ancora verificata.",
                )}
              </p>
              <a href="/guides/mcp/" hrefLang="en">
                {t("Read the MCP guide", "Leggi la guida MCP (in inglese)")}
              </a>
            </div>
            <div className="home-dialogue">
              <blockquote>
                {t(
                  "“Find 45 minutes this week; title: Prepare proposal; objective: outline the next steps.”",
                  "«Trova 45 minuti questa settimana; titolo: Prepara la proposta; obiettivo: definire i prossimi passi.»",
                )}
              </blockquote>
              <blockquote>
                {t(
                  "“I found a time that fits your focus rules and selected calendars. Shall I reserve it?”",
                  "«Ho trovato un orario compatibile con le tue regole di concentrazione e i calendari selezionati. Vuoi che lo riservi?»",
                )}
              </blockquote>
            </div>
          </div>
        </section>
        <section id="availability" className="home-block home-wrap">
          <div>
            <h2>
              {t(
                "Availability that works around your life",
                "Disponibilità che rispetta la tua giornata",
              )}
            </h2>
            <p>
              {t(
                "Overlap checks every calendar you explicitly selected for availability, along with existing reservations. Guest invitations and focus time use separate rules while protecting the same time.",
                "Overlap controlla tutti i calendari che hai selezionato esplicitamente per la disponibilità e le prenotazioni esistenti. Gli inviti per gli ospiti e il tempo di concentrazione seguono regole separate, proteggendo gli stessi orari.",
              )}
            </p>
            <p>
              {t(
                "If required calendar coverage is unavailable, Overlap cannot offer verified times.",
                "Se la copertura dei calendari richiesti non è disponibile, Overlap non può proporre orari verificati.",
              )}
            </p>
            <p>
              {t("For guest bookings:", "Per le prenotazioni degli ospiti:")}
            </p>
            <ul className="home-features">
              <li>
                {t(
                  "Weekly hours and date exceptions",
                  "Orari settimanali ed eccezioni",
                )}
              </li>
              <li>
                {t(
                  "Link-specific hours within host availability",
                  "Orari specifici per invito all’interno della disponibilità generale",
                )}
              </li>
              <li>
                {t(
                  "Buffers, minimum notice, booking horizon and start interval",
                  "Pause, preavviso, anticipo massimo e intervallo tra gli orari",
                )}
              </li>
              <li>
                {t(
                  "Daily and weekly limits by meeting count or minutes",
                  "Limiti giornalieri e settimanali per numero di incontri o minuti",
                )}
              </li>
            </ul>
            <p>
              {t(
                "Link hours restrict host hours. Conflicts, the whole meeting and buffer interval, exceptions and limits also affect the times shown.",
                "Gli orari dell’invito restringono quelli generali. Anche impegni, durata completa e pause, eccezioni e limiti influiscono sugli orari mostrati.",
              )}
            </p>
          </div>
        </section>
        <section className="home-block home-wrap home-split">
          <div>
            <h2>{t("Easy for your guests", "Semplice per chi prenota")}</h2>
            <p>
              {t(
                "Guests see available times in their own time zone, book without an account and can reschedule or cancel from their confirmation.",
                "Chi riceve l’invito vede gli orari disponibili nel proprio fuso orario, prenota senza account e può spostare o annullare l’appuntamento dalla conferma.",
              )}
            </p>
            <p>
              {t(
                "Invitations are available in English and Italian. Depending on your settings, use Google Meet, an existing meeting link, a link supplied by your guest, or an in-person location visible on the invitation.",
                "Gli inviti sono disponibili in italiano e inglese. In base alle impostazioni puoi usare Google Meet, un link esistente, un link fornito da chi prenota o un luogo per un incontro di persona visibile nell’invito.",
              )}
            </p>
            <a className="button primary" href={demo}>
              {t("Try the booking demo", "Prova la demo di prenotazione")}
            </a>
          </div>
          <div className="home-phones">
            <figure className="home-figure">
              <img
                src={`/home-fixtures/mobile-${lang}.png`}
                alt={t(
                  "Guest booking page on a phone showing available times.",
                  "Pagina di prenotazione su telefono con gli orari disponibili.",
                )}
              />
              <figcaption>
                {t(
                  "Choose a time on your phone.",
                  "Scegli un orario dal telefono.",
                )}
              </figcaption>
            </figure>
          </div>
        </section>
        <section className="home-block home-wrap home-split">
          <div>
            <h2>
              {t(
                "Understand how your links are used",
                "Capisci come vengono usati i tuoi link",
              )}
            </h2>
            <p>
              {t(
                "See visits, visits reaching the details step and verified bookings for each link. You can turn collection off for individual links.",
                "Consulta le visite, i passaggi ai dettagli e le prenotazioni verificate per ogni link. Puoi disattivare la raccolta per ciascun invito.",
              )}
            </p>
          </div>
          <div>
            <p>
              {t(
                "Counts represent visits, not unique people. Activity by a signed-in owner is excluded; activity without that session can count. Statistics are first-party and stay in your installation, without a third-party analytics service.",
                "I conteggi rappresentano visite, non persone uniche. L’attività del proprietario autenticato è esclusa; quella senza sessione può essere conteggiata. Le statistiche sono raccolte direttamente e restano nell’installazione, senza servizi di analisi esterni.",
              )}
            </p>
            <p>
              {t(
                "Collection starts by default when a link is created or upgraded, and starts again when enabled after being turned off.",
                "La raccolta inizia per impostazione predefinita alla creazione o all’aggiornamento di un invito e riprende quando viene riattivata.",
              )}
            </p>
            <a href="/guides/statistics/" hrefLang="en">
              {t(
                "Read the statistics guide",
                "Leggi la guida alle statistiche (in inglese)",
              )}
            </a>
          </div>
        </section>
        <section className="home-block home-wrap home-split">
          <div>
            <h2>{t("Built in the open", "Costruito in modo aperto")}</h2>
            <p>
              {t(
                "Open source · Self-hosted · One host",
                "Open source · Self-hosted · Per una persona",
              )}
            </p>
          </div>
          <div>
            <p>
              {t(
                "Overlap is an open-source, self-hosted scheduler for one host. Explore the code, run your own installation and contribute to the project. Licensed under MIT.",
                "Overlap è uno strumento di prenotazione open source e self-hosted per una persona. Esplora il codice, gestisci la tua installazione e contribuisci al progetto. Licenza MIT.",
              )}
            </p>
            <a href={repo}>{t("Explore on GitHub", "Esplora su GitHub")}</a>
            <p>
              <a href="/guides/install/" hrefLang="en">
                {t(
                  "Read the installation guide",
                  "Leggi la guida all’installazione (in inglese)",
                )}
              </a>
            </p>
          </div>
        </section>
        <section id="business" className="home-business">
          <div className="home-wrap">
            <h2>
              {t(
                "A scheduling challenge of your own?",
                "Hai un’esigenza simile nella tua azienda?",
              )}
            </h2>
            <p>
              {t(
                "Talk to Carlo, the creator of Overlap, about adopting it or building a solution for your business.",
                "Parla con Carlo, il creatore di Overlap, per valutare come adottarlo o realizzare una soluzione per la tua azienda.",
              )}
            </p>
            <a className="button primary" href={authorLink(lang, "contact")}>
              {t("Contact Carlo", "Contatta Carlo")}
            </a>
          </div>
        </section>
      </main>
      <footer className="home-footer">
        <Brand href={lang === "it" ? "/it/" : "/"} />
        <div className="footer-links">
          <a href={repo}>GitHub</a>
          <a href="/license.txt">{t("MIT license", "Licenza MIT")}</a>
          <span>
            {t("Created by", "Creato da")}{" "}
            <a href={authorLink(lang, "creator")}>Carlo Caprini</a>
          </span>
          <a href={repo + "/issues"}>{t("Feedback", "Segnalazioni")}</a>
          <ReleaseLinks version={version} lang={lang} />
        </div>
        <nav className="footer-links" aria-label={t("Guides", "Guide")}>
          <a href="/guides/" hrefLang="en">
            {t("All guides", "Tutte le guide")}
          </a>
        </nav>
        <div className="preferences">
          {preferences ?? (
            <>
              <a lang="en" href="/">
                English
              </a>
              <a lang="it" href="/it/">
                Italiano
              </a>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}

export function Home() {
  const [lang, setLang] = useLanguage();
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
