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
        "Choose the Google and optional iCloud calendars Overlap checks for conflicts. New appointments go to your selected Google calendar.",
        "Scegli i calendari Google e, se vuoi, iCloud che Overlap controlla per individuare gli impegni. I nuovi appuntamenti vengono aggiunti al calendario Google selezionato.",
      ),
    ],
    [
      t("Set your rules", "Imposta le tue regole"),
      t(
        "Define your hours, exceptions and limits, then tailor individual invitations.",
        "Definisci orari, eccezioni e limiti, poi adatta i singoli inviti.",
      ),
    ],
    [
      t("Share an invitation", "Condividi un invito"),
      t(
        "Send a link. Your guest chooses a suitable time and books without creating an account.",
        "Invia un link. Chi lo riceve sceglie un orario e prenota senza creare un account.",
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
                  "Share your availability, on your terms.",
                  "Condividi la tua disponibilità, alle tue condizioni.",
                )}
              </h2>
              <p>
                {t(
                  "Share booking links and reserve private focus time from one self-hosted scheduler, directly or with an authorized agent.",
                  "Condividi link di prenotazione e riserva tempo di concentrazione da un unico strumento self-hosted, direttamente o con un agente autorizzato.",
                )}
              </p>
              <p>
                {t(
                  "Find a 45-minute focus slot this week.",
                  "Trova uno spazio di 45 minuti per concentrarmi questa settimana.",
                )}
              </p>
              <p>
                {t(
                  "Choose a time and confirm it with an agent you authorize. Focus time is optional and uses your configured calendars.",
                  "Scegli un orario e confermalo con un agente autorizzato. Il tempo di concentrazione è facoltativo e usa i calendari che hai configurato.",
                )}
              </p>
              <p>
                {t(
                  "iCloud focus writing is experimental and has not been verified with a real account.",
                  "La scrittura del tempo di concentrazione su iCloud è sperimentale e non è stata verificata con un account reale.",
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
                src={`/home-fixtures/intro-${lang}.png`}
                alt={t(
                  "A simulated 30-minute invitation with available times in UTC.",
                  "Un invito simulato di 30 minuti con orari disponibili in UTC.",
                )}
              />
              <figcaption>
                {t(
                  "Simulated data. The demo sends no emails and creates no calendar events.",
                  "Dati simulati. La demo non invia email e non crea eventi nel calendario.",
                )}
              </figcaption>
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
        <section className="home-block home-wrap">
          <h2>
            {t(
              "An invitation for every conversation",
              "Un invito per ogni conversazione",
            )}
          </h2>
          <p className="home-lede">
            {t(
              "Create booking links with different durations, availability and presentation.",
              "Crea link di prenotazione con durate, disponibilità e presentazioni diverse.",
            )}
          </p>
          <div className="home-examples">
            <article>
              <h3>{t("Intro call", "Prima conversazione")}</h3>
              <figure className="home-figure">
                <img
                  src={`/home-fixtures/intro-${lang}.png`}
                  alt={t(
                    "Simulated intro call: five 30-minute starts on Tuesday in UTC.",
                    "Prima conversazione simulata: cinque orari da 30 minuti di martedì in UTC.",
                  )}
                />
                <figcaption>
                  {t(
                    "Synthetic example · Tuesday and Thursday, 10:00–12:30 · 24 hours’ notice",
                    "Esempio simulato · martedì e giovedì, 10:00–12:30 · 24 ore di preavviso",
                  )}
                  {" · "}
                  <a href={`/home-fixtures/intro-${lang}.png`}>
                    {t(
                      "View intro call at full size",
                      "Apri la prima conversazione a dimensione intera",
                    )}
                  </a>
                </figcaption>
              </figure>
            </article>
            <article>
              <h3>{t("Consultation", "Consulenza")}</h3>
              <figure className="home-figure">
                <img
                  src={`/home-fixtures/consultation-${lang}.png`}
                  alt={t(
                    "Simulated consultation: eight available 60-minute starts on Tuesday in UTC.",
                    "Consulenza simulata: otto orari disponibili da 60 minuti di martedì in UTC.",
                  )}
                />
                <figcaption>
                  {t(
                    "Synthetic example · Tuesday and Thursday, 10:00–13:00 · 15-minute after-buffer · maximum three meetings a day",
                    "Esempio simulato · martedì e giovedì, 10:00–13:00 · 15 minuti di pausa dopo · massimo tre incontri al giorno",
                  )}
                  {" · "}
                  <a href={`/home-fixtures/consultation-${lang}.png`}>
                    {t(
                      "View consultation at full size",
                      "Apri la consulenza a dimensione intera",
                    )}
                  </a>
                </figcaption>
              </figure>
            </article>
          </div>
        </section>
        <section id="availability" className="home-block home-wrap home-split">
          <div>
            <h2>
              {t(
                "Availability that works around your life",
                "Disponibilità che rispetta la tua giornata",
              )}
            </h2>
            <p>
              {t(
                "Start with your general hours and tailor each invitation. Overlap checks your chosen calendars and shows times that fit your rules.",
                "Parti dalla tua disponibilità generale e adatta ogni invito. Overlap controlla i calendari scelti e mostra gli orari compatibili con le tue regole.",
              )}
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
          <figure className="home-figure">
            <img
              src="/home-fixtures/availability.png"
              alt={t(
                "Synthetic Control Center host availability, weekly hours and booking limits.",
                "Disponibilità generale sintetica nel Control Center: orari settimanali e limiti di prenotazione.",
              )}
            />
            <figcaption>
              {t(
                "Synthetic Control Center example · interface in English",
                "Esempio simulato del Control Center · interfaccia in inglese",
              )}
              {" · "}
              <a href="/home-fixtures/availability.png">
                {t(
                  "View availability at full size",
                  "Apri la disponibilità a dimensione intera",
                )}
              </a>
            </figcaption>
          </figure>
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
                "Invitations are available in English and Italian. Depending on your settings, use Google Meet, an existing meeting link or an optional link supplied by your guest.",
                "Gli inviti sono disponibili in italiano e inglese. In base alle impostazioni puoi usare Google Meet, un link esistente o un link fornito da chi prenota.",
              )}
            </p>
            <a className="button primary" href={demo}>
              {t("Try a simulated booking", "Prova una prenotazione simulata")}
            </a>
          </div>
          <div className="home-phones">
            <figure className="home-figure">
              <img
                src={`/home-fixtures/mobile-${lang}.png`}
                alt={t(
                  "Simulated mobile time selection.",
                  "Scelta simulata dell’orario su cellulare.",
                )}
              />
              <figcaption>
                {t("Simulated time selection", "Scelta simulata dell’orario")}
              </figcaption>
            </figure>
            <figure className="home-figure">
              <img
                src={`/home-fixtures/receipt-${lang}.png`}
                alt={t(
                  "Separate simulated confirmed booking with calendar download.",
                  "Conferma simulata separata con download per il calendario.",
                )}
              />
              <figcaption>
                {t(
                  "Separate simulated confirmation",
                  "Conferma simulata separata",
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
        <section className="home-agent home-dark">
          <div className="home-wrap home-split">
            <div>
              <h2>{t("Work with your agent", "Lavora con il tuo agente")}</h2>
              <p>
                {t(
                  "Use Overlap’s built-in MCP server to manage invitations and availability with an agent. Choose its permissions and revoke access when you need to.",
                  "Usa il server MCP integrato per gestire inviti e disponibilità con un agente. Scegli i permessi e revoca l’accesso quando vuoi.",
                )}
              </p>
              <a href="/guides/mcp/" hrefLang="en">
                {t("Read the MCP guide", "Leggi la guida MCP (in inglese)")}
              </a>
            </div>
            <div className="home-dialogue">
              <blockquote>
                {t(
                  "“Duplicate my consultation invitation, set it to 60 minutes and leave it disabled.”",
                  "«Duplica il mio invito per le consulenze, impostalo a 60 minuti e lascialo disattivato.»",
                )}
              </blockquote>
              <blockquote>
                {t(
                  "“A disabled 60-minute copy is ready to review.”",
                  "«La copia disattivata da 60 minuti è pronta da controllare.»",
                )}
              </blockquote>
            </div>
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
