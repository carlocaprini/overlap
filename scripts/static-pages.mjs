import { marked } from "marked";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HomePage, ProjectHeader } from "../src/ui/home.tsx";
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
copyFileSync("LICENSE", "dist/license.txt");
const shell = readFileSync("dist/index.html", "utf8");
for (const [slug, title] of [
  ["install", "Installation"],
  ["limits", "Capacity and cost assumptions"],
  ["mcp", "Delegated MCP access"],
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
        if (token.type === "link" && token.href === "mcp.md") {
          token.href = "/guides/mcp/";
        }
      },
    }) +
    '<nav aria-label="Related guides">' +
    otherGuide +
    '</nav></main><footer class="home-footer"><nav class="footer-links" aria-label="Homepage language"><a lang="en" href="/?lang=en">English homepage</a><a lang="it" href="/it/">Home italiana</a></nav><div class="preferences" id="guide-theme"></div></footer>';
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
        ? "Condividi inviti personali e gestisci il tuo tempo."
        : "Share a personal booking invitation and manage your availability.";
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
      '"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="' +
      asset +
      '">' +
      (origin
        ? '<link rel="canonical" href="' + escape(origin + path) + '">'
        : "") +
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
