import { marked } from "marked";
import { isIP } from "node:net";
import { extractReleaseNotes } from "./release-notes.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HomePage, ProjectHeader } from "../src/ui/home.tsx";
import {
  copyFileSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  existsSync,
} from "node:fs";
copyFileSync("LICENSE", "dist/license.txt");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
let releaseNotes = null;
try {
  const section = extractReleaseNotes(
    readFileSync("CHANGELOG.md", "utf8"),
    version,
  );
  const inlineText = (tokens) =>
    tokens
      .map((token) => {
        if (token.type === "html") return "";
        if (token.tokens) return inlineText(token.tokens);
        return token.text ?? "";
      })
      .join("");
  const blocks = (tokens) =>
    tokens.flatMap((token) => {
      if (token.type === "list")
        return token.items.flatMap((item) => blocks(item.tokens));
      if (token.type === "paragraph" || token.type === "text")
        return [token.tokens ? inlineText(token.tokens) : token.text];
      if (token.type === "blockquote") return blocks(token.tokens);
      return [];
    });
  const items = blocks(marked.lexer(section));
  const text = items.join("\n\n").trim();
  if (text)
    releaseNotes = {
      version,
      excerpt: text.slice(0, 900),
      truncated: text.length > 900,
    };
} catch {
  // Local and unreleased builds need not have an exact changelog section.
}
writeFileSync("dist/release-notes.json", JSON.stringify(releaseNotes));

const configured = process.env.PUBLIC_ORIGIN;
const parsedOrigin = configured ? new URL(configured) : null;
const origin =
  parsedOrigin &&
  parsedOrigin.origin === configured &&
  parsedOrigin.protocol === "https:" &&
  parsedOrigin.hostname !== "localhost" &&
  !parsedOrigin.hostname.endsWith(".localhost") &&
  !isIP(parsedOrigin.hostname.replace(/^\[|\]$/g, ""))
    ? configured
    : "";
const routes = [
  [
    "/",
    "en",
    "Overlap | Open-source self-hosted scheduling with Google & iCloud",
    "Create booking links for one host, check Google and optional iCloud calendars for conflicts, and manage availability in the Control Center or through MCP.",
    true,
  ],
  [
    "/it/",
    "it",
    "Overlap | Prenotazioni online open source con Google Calendar e iCloud",
    "Crea link di prenotazione per un solo organizzatore, controlla gli impegni su Google Calendar e iCloud facoltativo e gestisci la disponibilità anche tramite MCP.",
    true,
  ],
  [
    "/demo/",
    "en",
    "Try Overlap | Interactive appointment booking demo",
    "Try a simulated booking in Overlap. Choose a time in your own time zone without an account. No calendar event is created and no email is sent.",
    false,
  ],
  [
    "/it/demo/",
    "it",
    "Prova Overlap | Demo di prenotazione appuntamenti",
    "Prova una prenotazione simulata con Overlap, scegliendo un orario nel tuo fuso e senza account. Nessun evento o email viene generato.",
    false,
  ],
  [
    "/guides/install/",
    "en",
    "Self-host Overlap on Cloudflare | Installation guide",
    "Install Overlap on your own Cloudflare infrastructure. Configure Google and optional iCloud calendars, scheduling and owner access.",
    true,
  ],
  [
    "/guides/limits/",
    "en",
    "Overlap capacity and Cloudflare Free plan limits",
    "Understand the capacity assumptions, published limits and synthetic measurements for a self-hosted Overlap installation.",
    true,
  ],
  [
    "/guides/mcp/",
    "en",
    "Overlap MCP server | Delegate scheduling to AI agents",
    "Connect an AI agent to Overlap, grant scoped access to invitations and scheduling, and revoke permissions when needed.",
    true,
  ],
  [
    "/guides/statistics/",
    "en",
    "Overlap booking link analytics | Visits and confirmed bookings",
    "Measure visits, progress through the booking flow and verified bookings for each link with first-party statistics stored in your installation.",
    true,
  ],
];
const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
function metadata(path) {
  const [, lang, title, description, indexable] = routes.find(
    (r) => r[0] === path,
  );
  const demo = path.includes("demo"),
    it = lang === "it";
  const image = origin + (demo ? "/demo-card.png" : "/project.png");
  const alt = demo
    ? it
      ? "Demo di prenotazione Overlap"
      : "Overlap booking demo"
    : it
      ? "Overlap, prenotazioni open source"
      : "Overlap, open-source scheduling";
  let head = "<title>" + escape(title) + "</title>";
  if (!origin) head += '<meta name="robots" content="noindex, nofollow">';
  else if (!indexable) head += '<meta name="robots" content="noindex, follow">';
  for (const [name, value] of Object.entries({
    description,
    "og:type": "website",
    "og:locale": it ? "it_IT" : "en_US",
    "og:title": title,
    "og:description": description,
    "og:url": origin + path,
    "og:site_name": "Overlap",
    "og:image": image,
    "og:image:width": "1200",
    "og:image:height": "630",
    "og:image:alt": alt,
    "twitter:card": "summary_large_image",
    "twitter:title": title,
    "twitter:description": description,
    "twitter:image": image,
    "twitter:image:alt": alt,
  }))
    head +=
      "<meta " +
      (name.startsWith("og:") ? "property" : "name") +
      '="' +
      name +
      '" content="' +
      escape(value) +
      '">';
  head += '<link rel="canonical" href="' + escape(origin + path) + '">';
  if (!path.startsWith("/guides/")) {
    const en = demo ? "/demo/" : "/",
      italian = demo ? "/it/demo/" : "/it/";
    for (const [language, route] of [
      ["en", en],
      ["it", italian],
      ["x-default", en],
    ])
      head +=
        '<link rel="alternate" hreflang="' +
        language +
        '" href="' +
        escape(origin + route) +
        '">';
  }
  return head;
}
rmSync("dist/sitemap.xml", { force: true });
if (existsSync("public/robots.txt"))
  copyFileSync("public/robots.txt", "dist/robots.txt");
if (origin) {
  writeFileSync(
    "dist/sitemap.xml",
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      routes
        .filter(([, , , , indexable]) => indexable)
        .map(([path]) => "<url><loc>" + escape(origin + path) + "</loc></url>")
        .join("") +
      "</urlset>",
  );
  writeFileSync(
    "dist/robots.txt",
    readFileSync("public/robots.txt", "utf8") +
      "\nSitemap: " +
      origin +
      "/sitemap.xml\n",
  );
}
const shell = readFileSync("dist/index.html", "utf8");
for (const slug of ["install", "limits", "mcp", "statistics"]) {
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
    '</nav></main><footer class="home-footer"><nav class="footer-links" aria-label="Homepage language"><a lang="en" href="/">English homepage</a><a lang="it" href="/it/">Home italiana</a></nav><div id="guide-release"><a href="https://github.com/carlocaprini/overlap/releases">Changelog</a></div><div class="preferences" id="guide-theme"></div></footer>';
  const directory = "dist/guides/" + slug;
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    directory + "/index.html",
    shell
      .replace(
        /<!--overlap-meta-->[\s\S]*?<\/title>/,
        "<!--overlap-meta-->" +
          metadata("/guides/" + slug + "/") +
          "<!--end-meta-->",
      )
      .replace('<div id="root"></div>', () => content),
  );
}
// The guide index is discoverable in navigation but is not part of the sitemap.
mkdirSync("dist/guides", { recursive: true });
writeFileSync(
  "dist/guides/index.html",
  shell
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
    .replace(
      /<!--overlap-meta-->[\s\S]*?<\/title>/,
      '<!--overlap-meta--><title>Guides · Overlap</title><meta name="robots" content="noindex, follow"><!--end-meta-->',
    )
    .replace(
      '<div id="root"></div>',
      renderToStaticMarkup(createElement(ProjectHeader, { lang: "en" })) +
        '<main class="project-guide"><h1>Guides</h1><nav aria-label="Guides"><ul>' +
        [
          ["install", "Installation"],
          ["limits", "Capacity and limits"],
          ["mcp", "MCP"],
          ["statistics", "Statistics"],
        ]
          .map(
            ([slug, label]) =>
              '<li><a href="/guides/' + slug + '/">' + label + "</a></li>",
          )
          .join("") +
        "</ul></nav></main>",
    ),
);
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
for (const [path, lang] of routes.slice(0, 4)) {
  const it = lang === "it",
    demo = path.includes("demo");
  const displayTitle = it
    ? "Un po’ di tempo per parlare"
    : "A little time to talk";
  const displayDescription = it
    ? "Prova un invito con disponibilità simulata."
    : "Try a booking invitation with synthetic availability.";
  const content = !demo
    ? renderToStaticMarkup(createElement(HomePage, { lang }))
    : "<main><h1>" +
      displayTitle +
      "</h1><p>" +
      displayDescription +
      '</p><a href="' +
      path +
      '">' +
      (it ? "Prova la demo" : "Try the demo") +
      "</a></main>";
  const html = shell
    .replace(
      /<!--overlap-meta-->[\s\S]*?<\/title>/,
      "<!--overlap-meta-->" + metadata(path) + "<!--end-meta-->",
    )
    .replace('<html lang="en">', '<html lang="' + lang + '">')
    .replace(
      '<div id="root"></div>',
      '<div id="root">' + content + "</div><!--end-overlap-root-->",
    );
  mkdirSync("dist" + path, { recursive: true });
  writeFileSync("dist" + path + "index.html", html);
}
