import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
for (const config of [
  { width: 1280, lang: "en", mode: "light" },
  { width: 390, lang: "it", mode: "dark" },
  { width: 768, lang: "it", mode: "light" },
  { width: 320, lang: "en", mode: "dark" },
] as const) {
  test(
    "guest layout " + config.width + " " + config.lang + " " + config.mode,
    async ({ page }) => {
      await page.setViewportSize({ width: config.width, height: 840 });
      await page.emulateMedia({
        colorScheme: config.mode,
        reducedMotion: "reduce",
      });
      await page.clock.setFixedTime(new Date("2027-02-02T08:00:00Z"));
      await page.goto("/demo/?lang=" + config.lang);
      await expect(
        page.getByRole("button", {
          name: config.lang === "it" ? /Scegli il primo/ : /Pick earliest/,
        }),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      if (config.width < 400)
        await expect(
          page.getByRole("button", { name: /Pick earliest|Scegli il primo/ }),
        ).toBeInViewport({ ratio: 1 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
      ).toEqual([]);
      await expect(page).toHaveScreenshot(
        "guest-" +
          config.width +
          "-" +
          config.lang +
          "-" +
          config.mode +
          ".png",
      );
    },
  );
}
test("owner sign-in supports narrow view, keyboard and zoom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await page.getByLabel("Owner password").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeFocused();
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
for (const [state, phase, conference] of [
  ["pending", "intent", "pending"],
  ["confirmed", "done", "failed"],
  ["confirmed", "done", "ready"],
  ["cancelled", "done", "not_applicable"],
]) {
  test("persisted status " + state + " / " + conference, async ({ page }) => {
    await page.route("**/api/v1/status", (route) =>
      route.fulfill({
        json: {
          id: "example",
          link: "example",
          version: 2,
          state,
          start: Date.UTC(2027, 1, 2, 14),
          duration: 30,
          meet:
            conference === "ready"
              ? "https://meet.google.com/aaa-bbbb-ccc"
              : "",
          conference,
          csrf: "",
          revision: 1,
          operation: { kind: "create", phase },
          presentation: { name: "Studio Loop", title: "Consultation" },
        },
      }),
    );
    await page.goto("/status?lang=it");
    await expect(
      page.getByRole("heading", {
        name:
          state === "pending"
            ? "Verifica in corso"
            : state === "confirmed"
              ? "Prenotazione confermata"
              : "Prenotazione annullata",
      }),
    ).toBeVisible();
    expect(await page.locator(".converge").count()).toBe(0);
    if (conference === "failed")
      await expect(
        page.getByText("L’organizzatore deve verificare Meet."),
      ).toBeVisible();
  });
}
test("phone invitation keeps a long welcome accessible and renews a consumed challenge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const time = Date.now() + 86400000,
    tokens: string[] = [];
  await page.route("https://challenges.cloudflare.com/**", (r) =>
    r.fulfill({
      contentType: "application/javascript",
      body: 'let count=0;window.turnstile={render(el,opt){opt.callback("proof"+(++count));return String(count)},remove(){}}',
    }),
  );
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        lang: "en",
        host: "Studio Loop",
        title:
          "A long invitation for a conversation about the next design research and planning session",
        welcome: "Welcome to our scheduling page. ".repeat(24),
        duration: 30,
        note: false,
        theme: "indigo",
        siteKey: "sample",
        paused: false,
        revision: 1,
        horizon: 14,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", (r) =>
    r.fulfill({ json: { slots: [time], revision: 1 } }),
  );
  await page.route("**/api/v1/draft", (r) =>
    r.fulfill({ json: { csrf: "test" } }),
  );
  await page.route("**/api/v1/invites/example/book", (r) => {
    const token = r.request().postDataJSON().challenge;
    expect(tokens).not.toContain(token);
    tokens.push(token);
    return tokens.length === 1
      ? r.fulfill({ status: 503, json: { error: "booking_unavailable" } })
      : r.fulfill({ json: { phase: "done" } });
  });
  await page.route("**/api/v1/status?*", (r) =>
    r.fulfill({
      json: {
        state: "confirmed",
        link: "example",
        id: "booking",
        start: time,
        version: 1,
        duration: 30,
        csrf: "test",
        revision: 1,
        operation: { kind: "create", phase: "done" },
      },
    }),
  );
  await page.goto("/b/example?lang=en");
  const earliest = page.getByRole("button", { name: /Pick earliest/ });
  await expect(earliest).toBeInViewport({ ratio: 1 });
  await page.getByText("Invitation details", { exact: true }).click();
  await expect(page.locator("details p")).toBeVisible();
  await page.getByText("Invitation details", { exact: true }).click();
  await earliest.click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  await confirm.click();
  await expect(page.getByText(/cannot verify availability/)).toBeVisible();
  await confirm.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(tokens).toEqual(["proof1", "proof2"]);
});
for (const scope of ["manage", "status"]) {
  test(
    scope + " shows private receipt loading and recovers after retry",
    async ({ page }) => {
      let release!: () => void;
      const waiting = new Promise<void>((r) => {
        release = r;
      });
      let calls = 0;
      await page.route(
        "**/api/v1/" + (scope === "manage" ? "manage/status" : "status"),
        async (r) => {
          if (!calls++) {
            await waiting;
            return r.fulfill({ status: 503, json: { error: "unavailable" } });
          }
          return r.fulfill({
            json: {
              id: "test",
              link: "example",
              state: "cancelled",
              start: Date.now(),
              version: 2,
              duration: 30,
              csrf: "test",
              revision: 1,
              operation: { kind: "cancel", phase: "done" },
            },
          });
        },
      );
      await page.goto("/" + scope + "?lang=en");
      await expect(page.getByText("Checking your booking…")).toBeVisible();
      await expect(page.getByText("Find a time")).toHaveCount(0);
      release();
      await page.getByRole("button", { name: "Retry" }).click();
      await expect(page.getByText("Booking cancelled")).toBeVisible();
      await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
    },
  );
}
