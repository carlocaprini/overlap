import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { XMLParser } from "fast-xml-parser";

const routes = [
  "/",
  "/it/",
  "/demo/",
  "/it/demo/",
  "/guides/install/",
  "/guides/limits/",
  "/guides/mcp/",
  "/guides/statistics/",
];
const expected = [
  [
    "Overlap | Open-source self-hosted scheduling with Google & iCloud",
    "Create booking links for one host, check Google and optional iCloud calendars for conflicts, and manage availability in the Control Center or through MCP.",
  ],
  [
    "Overlap | Prenotazioni online open source con Google Calendar e iCloud",
    "Crea link di prenotazione per un solo organizzatore, controlla gli impegni su Google Calendar e iCloud facoltativo e gestisci la disponibilità anche tramite MCP.",
  ],
  [
    "Try Overlap | Interactive appointment booking demo",
    "Try a simulated booking in Overlap. Choose a time in your own time zone without an account. No calendar event is created and no email is sent.",
  ],
  [
    "Prova Overlap | Demo di prenotazione appuntamenti",
    "Prova una prenotazione simulata con Overlap, scegliendo un orario nel tuo fuso e senza account. Nessun evento o email viene generato.",
  ],
  [
    "Self-host Overlap on Cloudflare | Installation guide",
    "Install Overlap on your own Cloudflare infrastructure. Configure Google and optional iCloud calendars, scheduling and owner access.",
  ],
  [
    "Overlap capacity and Cloudflare Free plan limits",
    "Understand the capacity assumptions, published limits and synthetic measurements for a self-hosted Overlap installation.",
  ],
  [
    "Overlap MCP server | Delegate scheduling to AI agents",
    "Connect an AI agent to Overlap, grant scoped access to invitations and scheduling, and revoke permissions when needed.",
  ],
  [
    "Overlap booking link analytics | Visits and confirmed bookings",
    "Measure visits, progress through the booking flow and verified bookings for each link with first-party statistics stored in your installation.",
  ],
];
const escaped = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
test("public metadata and sitemap share the configured origin and route manifest", () => {
  const root = mkdtempSync(join(tmpdir(), "overlap-seo-"));
  try {
    for (const dir of ["dist", "docs", "public"]) mkdirSync(join(root, dir));
    writeFileSync(join(root, "LICENSE"), "Synthetic license");
    writeFileSync(join(root, "package.json"), '{"version":"0.0.0"}');
    writeFileSync(join(root, "public/robots.txt"), "User-agent: *\n");
    const shell =
      '<html lang="en"><head><!--overlap-meta--><title>Fixture</title></head><body><div id="root"></div></body></html>';
    for (const guide of ["install", "limits", "mcp", "statistics"])
      writeFileSync(join(root, "docs", guide + ".md"), "# Synthetic guide\n");
    const script = fileURLToPath(
      new URL("../scripts/static-pages.mjs", import.meta.url),
    );
    const generate = (origin: string | undefined) => {
      writeFileSync(join(root, "dist/index.html"), shell);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TSX_TSCONFIG_PATH: fileURLToPath(
          new URL("../tsconfig.json", import.meta.url),
        ),
      };
      if (origin === undefined) delete env.PUBLIC_ORIGIN;
      else env.PUBLIC_ORIGIN = origin;
      execFileSync(
        process.execPath,
        ["--import", import.meta.resolve("tsx"), script],
        { cwd: root, env, stdio: "pipe" },
      );
    };
    generate("https://scheduler.example");
    const xml = new XMLParser().parse(
      readFileSync(join(root, "dist/sitemap.xml"), "utf8"),
    );
    assert.deepEqual(
      xml.urlset.url.map((x: { loc: string }) => x.loc),
      routes
        .filter((path) => !path.includes("demo"))
        .map((path) => "https://scheduler.example" + path),
    );
    assert.match(
      readFileSync(join(root, "dist/robots.txt"), "utf8"),
      /Sitemap: https:\/\/scheduler\.example\/sitemap\.xml/,
    );
    assert.doesNotMatch(
      readFileSync(join(root, "dist/robots.txt"), "utf8"),
      /Disallow: \/(?:it\/)?demo/,
    );
    const titles = new Set<string>();
    for (const [index, path] of routes.entries()) {
      const html = readFileSync(
        join(root, "dist", path.slice(1), "index.html"),
        "utf8",
      );
      assert.ok(
        html.includes(
          'rel="canonical" href="https://scheduler.example' + path + '"',
        ),
      );
      if (path === "/" || path === "/it/") {
        const lang = path === "/" ? "en" : "it";
        for (const [destination, suffix] of [
          ["work/", "contact"],
          ["", "creator"],
        ]) {
          const href = `https://carlocaprini.com/${destination}?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_${lang}_${suffix}`;
          assert.equal(html.split(`href="${escaped(href)}"`).length - 1, 1);
        }
        assert.equal(
          (html.match(/https:\/\/carlocaprini\.com\//g) ?? []).length,
          2,
        );
      }
      if (path.includes("demo"))
        assert.match(html, /name="robots" content="noindex, follow"/);
      else assert.doesNotMatch(html, /name="robots" content="noindex/);
      assert.equal((html.match(/<title>/g) ?? []).length, 1);
      assert.equal((html.match(/name="description"/g) ?? []).length, 1);
      assert.match(html, /property="og:image:width" content="1200"/);
      assert.ok(
        html.includes(
          'property="og:locale" content="' +
            (path.startsWith("/it/") ? "it_IT" : "en_US") +
            '"',
        ),
      );
      if (path.startsWith("/guides/")) {
        assert.ok(html.includes('href="/">English homepage'));
        assert.ok(!html.includes("/?lang=en"));
      }
      assert.match(html, /name="twitter:image:alt"/);
      const [title, description] = expected[index];
      assert.ok(html.includes("<title>" + escaped(title) + "</title>"));
      assert.ok(
        html.includes(
          'name="description" content="' + escaped(description) + '"',
        ),
      );
      for (const field of [
        "og:type",
        "og:title",
        "og:description",
        "og:url",
        "og:site_name",
        "og:image",
        "og:image:width",
        "og:image:height",
        "og:image:alt",
      ])
        assert.ok(html.includes('property="' + field + '"'));
      for (const field of [
        "twitter:card",
        "twitter:title",
        "twitter:description",
        "twitter:image",
        "twitter:image:alt",
      ])
        assert.ok(html.includes('name="' + field + '"'));
      titles.add(html.match(/<title>(.*?)<\/title>/)![1]);
      assert.equal(
        (html.match(/hreflang=/g) ?? []).length,
        path.startsWith("/guides/") ? 0 : 3,
      );
    }
    assert.equal(titles.size, 8);
    generate(undefined);
    assert.match(
      readFileSync(join(root, "dist/index.html"), "utf8"),
      /name="robots" content="noindex, nofollow"/,
    );
    assert.throws(() => readFileSync(join(root, "dist/sitemap.xml")));
    generate("https://[::1]");
    assert.throws(() => readFileSync(join(root, "dist/sitemap.xml")));
    assert.match(
      readFileSync(join(root, "dist/index.html"), "utf8"),
      /name="robots" content="noindex, nofollow"/,
    );
    assert.throws(() => generate("not an origin"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
