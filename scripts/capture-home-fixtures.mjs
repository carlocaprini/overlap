// Run against an isolated `node scripts/local.mjs --test` server with synthetic data.
// Example: OVERLAP_TEST_PORT=8799 OVERLAP_TEST_PASSWORD=<synthetic password> node --import tsx scripts/capture-home-fixtures.mjs
import { chromium } from "playwright";
import { defaultLink, emptyConfig } from "../src/domain/config.ts";
import { slots } from "../src/domain/availability.ts";

const port = Number(process.env.OVERLAP_TEST_PORT || 8799);
const password = process.env.OVERLAP_TEST_PASSWORD;
if (!Number.isInteger(port) || port < 1 || port > 65535 || !password)
  throw new Error(
    "An isolated local port and synthetic test password are required",
  );
const origin = `http://127.0.0.1:${port}`;
const now = Date.parse("2027-02-01T08:00:00Z");
const host = emptyConfig().host;
host.paused = false;
host.schedule.weekly = Array.from({ length: 7 }, () => [[600, 780]]);
const browser = await chromium.launch({ headless: true });
try {
  for (const kind of ["intro", "consultation"]) {
    const link = defaultLink();
    link.enabled = true;
    link.duration = kind === "intro" ? 30 : 60;
    link.step = kind === "intro" ? 30 : 15;
    link.after = kind === "intro" ? 0 : 15;
    link.notice = 1440;
    const end = kind === "intro" ? 750 : 780;
    link.schedule.weekly = [[], [[600, end]], [], [[600, end]], [], [], []];
    if (kind === "consultation") link.schedule.limits.dayCount = 3;
    const times = slots(
      host,
      link,
      "example",
      now,
      [now, Date.parse("2027-02-08T00:00:00Z")],
      [],
      [],
    );
    for (const lang of ["en", "it"]) {
      const context = await browser.newContext({
        viewport: { width: 1050, height: 840 },
        timezoneId: "UTC",
        colorScheme: "light",
      });
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(now));
      await page.route("**/api/v1/invites/example?*", (r) =>
        r.fulfill({
          json: {
            id: "example",
            lang,
            host: "Studio Loop",
            title:
              kind === "intro"
                ? lang === "en"
                  ? "Intro call"
                  : "Prima conversazione"
                : lang === "en"
                  ? "Consultation"
                  : "Consulenza",
            description: "",
            welcome: "",
            duration: link.duration,
            note: false,
            theme: { version: 1, preset: "indigo" },
            paused: false,
            revision: 1,
            horizon: 14,
          },
        }),
      );
      await page.route("**/api/v1/invites/example/slots?*", (r) =>
        r.fulfill({
          json: {
            slots: times,
            until: Date.parse("2027-02-15T00:00:00Z"),
            revision: 1,
          },
        }),
      );
      await page.goto(`${origin}/b/example?lang=${lang}`);
      await page
        .getByRole("button", {
          name: lang === "en" ? /Pick earliest/ : /Scegli il primo/,
        })
        .waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page
        .locator("main")
        .screenshot({ path: `public/home-fixtures/${kind}-${lang}.png` });
      await context.close();
    }
  }
  for (const lang of ["en", "it"]) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 900 },
      timezoneId: "UTC",
      colorScheme: "dark",
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2027-02-02T08:00:00Z"));
    await page.goto(`${origin}/demo/?lang=${lang}`);
    await page
      .getByRole("button", {
        name: lang === "en" ? /Pick earliest/ : /Scegli il primo/,
      })
      .waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `public/home-fixtures/mobile-${lang}.png` });
    await page.route("**/api/v1/status*", (r) =>
      r.fulfill({
        json: {
          id: "example",
          link: "example",
          version: 2,
          state: "confirmed",
          start: Date.UTC(2027, 1, 2, 14),
          duration: 30,
          meet: "https://example.invalid/meeting",
          conference: "ready",
          csrf: "",
          revision: 1,
          operation: { kind: "create", phase: "done" },
          presentation: {
            name: "Studio Loop",
            title: lang === "en" ? "Consultation" : "Consulenza",
          },
        },
      }),
    );
    await page.goto(`${origin}/status?lang=${lang}`);
    await page
      .getByRole("heading", {
        name: lang === "en" ? /Booking confirmed/ : /Prenotazione confermata/,
      })
      .waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page
      .locator("main")
      .screenshot({ path: `public/home-fixtures/receipt-${lang}.png` });
    await context.close();
  }
  const page = await browser.newPage({
    viewport: { width: 1200, height: 1000 },
    colorScheme: "light",
  });
  await page.goto(`${origin}/admin`);
  await page.getByLabel("Owner password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page
    .getByRole("navigation", { name: "Control Center sections" })
    .getByRole("button", { name: "Availability" })
    .click();
  for (const day of ["Tuesday", "Thursday"]) {
    await page.getByRole("button", { name: `Add window for ${day}` }).click();
    await page.getByLabel(`Window start, ${day}, interval 1`).fill("10:00");
    await page
      .getByLabel(`Window end (00:00 means midnight), ${day}, interval 1`)
      .fill("13:00");
  }
  await page.locator(".admin-content h2").click();
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator(".admin-content")
    .screenshot({ path: "public/home-fixtures/availability.png" });
} finally {
  await browser.close();
}
