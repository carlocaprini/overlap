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
