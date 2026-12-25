import { marked } from "marked";
import { extractReleaseNotes } from "./release-notes.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HomePage, ProjectHeader } from "../src/ui/home.tsx";
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
copyFileSync("LICENSE", "dist/license.txt");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
let releaseNotes = null;
try {
  const section = extractReleaseNotes(readFileSync("CHANGELOG.md", "utf8"), version);
  const inlineText = (tokens) => tokens.map((token) => {
    if (token.type === "html") return "";
    if (token.tokens) return inlineText(token.tokens);
    return token.text ?? "";
  }).join("");
  const blocks = (tokens) => tokens.flatMap((token) => {
    if (token.type === "list") return token.items.flatMap((item) => blocks(item.tokens));
    if (token.type === "paragraph" || token.type === "text")
      return [token.tokens ? inlineText(token.tokens) : token.text];
    if (token.type === "blockquote") return blocks(token.tokens);
    return [];
  });
  const items = blocks(marked.lexer(section));
  const text = items.join("\n\n").trim();
  if (text) releaseNotes = { version, excerpt: text.slice(0, 900), truncated: text.length > 900 };
} catch {
  // Local and unreleased builds need not have an exact changelog section.
}
writeFileSync("dist/release-notes.json", JSON.stringify(releaseNotes));

const shell = readFileSync("dist/index.html", "utf8");
for (const [slug, title] of [
  ["install", "Installation"],
  ["limits", "Capacity and cost assumptions"],
  ["mcp", "Delegated MCP access"],
  ["statistics", "Booking link statistics"],
]) {
  const otherGuide =
    slug === "install"
      ? '<a href="/guides/limits/">Capacity and Free-plan limits</a>'
      : '<a href="/guides/install/">Installation guide</a>';
  const content =
    renderToStaticMarkup(createElement(ProjectHeader, { lang: "en" })) +
    '<main class="project-guide">' +
    marked.parse(readFileSync("docs/" + slug + ".md", "utf8"), {
      walkTokens(token) {
        if (
          token.type === "link" &&
          ["mcp.md", "statistics.md"].includes(token.href)
        ) {
          token.href = "/guides/" + token.href.slice(0, -3) + "/";
        }
      },
    }) +
    '<nav aria-label="Related guides">' +
    otherGuide +
    '</nav></main><footer class="home-footer"><nav class="footer-links" aria-label="Homepage language"><a lang="en" href="/?lang=en">English homepage</a><a lang="it" href="/it/">Home italiana</a></nav><div id="guide-release"><a href="https://github.com/carlocaprini/overlap/releases">Changelog</a></div><div class="preferences" id="guide-theme"></div></footer>';
  const directory = "dist/guides/" + slug;
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    directory + "/index.html",
    shell
      .replace(
        /<title>[^<]*<\/title>/,
        "<title>" + title + " · Overlap</title>",
      )
      .replace('<div id="root"></div>', () => content),
  );
}
// A plain HTML destination also works when guest scripts or browser storage are blocked.
for (const lang of ["en", "it"]) {
  const it = lang === "it";
  const directory = it ? "dist/it/privacy" : "dist/privacy";
  const heading = it ? "Privacy delle prenotazioni" : "Booking privacy";
  const paragraphs = it
    ? [
        "L’organizzatore usa i dati che inserisci per gestire l’appuntamento e l’invito di calendario.",
        "Per ogni link, le statistiche sono attive dalla creazione o dall’aggiornamento. L’organizzatore può disattivarle. L’installazione conserva conteggi giornalieri delle visite, dei passaggi ai dettagli, delle conferme e delle cancellazioni verificate.",
        "Per contare una visita una sola volta, la pagina associa un codice casuale alla voce della cronologia del browser. Il server lo usa per un massimo di 24 ore. I conteggi aggregati restano nell’installazione anche quando la raccolta viene disattivata. Le statistiche escludono dati di contatto, indirizzi IP e attività del proprietario autenticato e non utilizzano servizi di analisi esterni.",
        "Per limitare gli abusi, il servizio conserva temporaneamente un codice derivato dall’indirizzo IP e dalla data, separato dalle statistiche.",
        "Per informazioni sul trattamento dei dati di questa prenotazione, contatta chi ti ha inviato il link.",
      ]
    : [
        "The host uses the details you enter to manage the appointment and its calendar invitation.",
        "Statistics start when each booking link is created or the installation is upgraded. The host can turn them off. The installation keeps daily totals for visits, visits reaching guest details, verified confirmations and verified cancellations.",
        "To count a visit once, the page associates a random code with its browser history entry. The server uses it for up to 24 hours. Aggregate counts stay in the installation when collection is turned off. Statistics exclude contact information, IP addresses and signed-in owner activity and use no external analytics service.",
        "To limit abuse, the service temporarily stores a code derived from the IP address and date, separately from statistics.",
        "For questions about how your booking data is handled, contact the person who sent the invitation.",
      ];
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    directory + "/index.html",
    shell
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
      .replace('<html lang="en">', '<html lang="' + lang + '">')
      .replace(
        /<title>[^<]*<\/title>/,
        "<title>" + heading + " · Overlap</title>",
      )
      .replace(
        '<div id="root"></div>',
        '<main class="project-guide"><h1>' +
          heading +
          "</h1>" +
          paragraphs.map((p) => "<p>" + p + "</p>").join("") +
          "</main>",
      ),
  );
}
const configured = process.env.PUBLIC_ORIGIN;
const origin =
  configured && new URL(configured).origin === configured ? configured : "";
for (const lang of ["en", "it"])
  for (const demo of [false, true]) {
    const it = lang === "it",
      path = (it ? "/it" : "") + (demo ? "/demo" : "") + "/";
    const title = demo
      ? it
        ? "Demo di prenotazione"
        : "Booking demo"
      : it
        ? "Dove il nostro tempo si incontra"
        : "Where our time meets";
    const description = demo
      ? it
        ? "Prova un invito con disponibilità simulata."
        : "Try a booking invitation with synthetic availability."
      : it
        ? "Crea inviti di prenotazione con Overlap, uno strumento open source e self-hosted per una persona."
        : "Create booking invitations with Overlap, an open-source, self-hosted scheduler for one host.";
    const escape = (s) =>
      s
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;");
    const asset = escape(origin + (demo ? "/demo-card.png" : "/project.png"));
    const head =
      "<title>" +
      title +
      ' · Overlap</title><meta name="description" content="' +
      description +
      '"><meta property="og:type" content="website"><meta property="og:title" content="' +
      title +
      '"><meta property="og:description" content="' +
      description +
      '"><meta property="og:image" content="' +
      asset +
      '"><meta property="og:locale" content="' +
      (it ? "it_IT" : "en_US") +
      '"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' +
      title +
      '"><meta name="twitter:description" content="' +
      description +
      '"><meta name="twitter:image" content="' +
      asset +
      '">' +
      '<link rel="canonical" href="' + escape(origin + path) + '">' +
      '<link rel="alternate" hreflang="en" href="' +
      escape(origin + (demo ? "/demo/" : "/")) +
      '"><link rel="alternate" hreflang="it" href="' +
      escape(origin + (demo ? "/it/demo/" : "/it/")) +
      '">';
    const content = !demo
      ? renderToStaticMarkup(createElement(HomePage, { lang }))
      : "<main><h1>" +
        title +
        "</h1><p>" +
        description +
        '</p><a href="' +
        (it ? "/it/demo/" : "/demo/") +
        '">' +
        (it ? "Prova la demo" : "Try the demo") +
        "</a></main>";
    const html = shell
      .replace(
        /<!--overlap-meta-->[\s\S]*?<\/title>/,
        "<!--overlap-meta-->" + head + "<!--end-meta-->",
      )
      .replace('<html lang="en">', '<html lang="' + lang + '">')
      .replace(
        '<div id="root"></div>',
        '<div id="root">' + content + "</div><!--end-overlap-root-->",
      );
    mkdirSync("dist" + path, { recursive: true });
    writeFileSync("dist" + path + "index.html", html);
  }
