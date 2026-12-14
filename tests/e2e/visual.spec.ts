import { test, expect, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
async function controlContrast(control: Locator) {
  return control.evaluate((el) => {
    const luminance = (rgb: string) => {
      const [r, g, b] = rgb
        .match(/\d+/g)!
        .slice(0, 3)
        .map((v) => Number(v) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const css = getComputedStyle(el),
      a = luminance(css.backgroundColor),
      b = luminance(css.borderTopColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}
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
  expect(
    await controlContrast(page.getByLabel("Owner password")),
  ).toBeGreaterThanOrEqual(3);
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
  let scriptLoads = 0;
  await page.route("https://challenges.cloudflare.com/**", (r) =>
    ++scriptLoads === 1
      ? r.abort("failed")
      : r.fulfill({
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
        note: true,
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
  expect(
    await controlContrast(page.locator("textarea")),
  ).toBeGreaterThanOrEqual(3);
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  await expect(confirm).toBeDisabled();
  await page.getByRole("button", { name: "Retry verification" }).click();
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

test("an interrupted confirmation recovers its original receipt before offering more slots", async ({
  page,
}) => {
  const time = Date.now() + 86400000;
  let request = "",
    books = 0,
    statusAvailable = false;
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Consultation",
        host: "Studio Loop",
        lang: "en",
        duration: 30,
        horizon: 21,
        revision: 1,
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
    request = r.request().postDataJSON().request;
    books++;
    return r.abort("connectionreset");
  });
  await page.route("**/api/v1/status?*", (r) => {
    expect(new URL(r.request().url()).searchParams.get("attempt")).toBe(
      request,
    );
    if (!statusAvailable)
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    return r.fulfill({
      json: {
        state: "confirmed",
        link: "example",
        id: "original",
        start: time,
        version: 1,
        duration: 30,
        csrf: "test",
        revision: 1,
        operation: { kind: "create", phase: "done" },
      },
    });
  });
  await page.goto("/b/example?lang=en");
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await page.getByRole("button", { name: "Confirm booking" }).click();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Pick earliest|Confirm booking/ }),
  ).toHaveCount(0);
  statusAvailable = true;
  await retry.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("attempt")).toBe(request);
  expect(books).toBe(1);
});

test("invitation metadata and earliest search remain distinct from empty weeks and manual browsing", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2027-02-02T08:00:00Z"));
  let release!: () => void;
  const waiting = new Promise<void>((r) => {
      release = r;
    }),
    days: string[] = [];
  await page.route("**/api/v1/invites/example?*", async (r) => {
    await waiting;
    await r.fulfill({
      json: {
        id: "example",
        title: "Consultation",
        host: "Studio Loop",
        duration: 30,
        horizon: 30,
        revision: 1,
      },
    });
  });
  await page.route("**/api/v1/invites/example/slots?*", (r) => {
    const d = new URL(r.request().url()).searchParams.get("date")!;
    days.push(d);
    return r.fulfill({
      json: {
        slots: d === "2027-02-16" ? [Date.parse("2027-02-17T10:00:00Z")] : [],
        revision: 1,
      },
    });
  });
  await page.goto("/b/example?lang=en");
  await expect(page.getByText("Loading your invitation…")).toBeVisible();
  await expect(page.getByText(/No times available/)).toHaveCount(0);
  release();
  const earliest = page.getByRole("button", { name: /Pick earliest/ });
  await expect(earliest).toBeVisible();
  expect(days).toEqual(["2027-02-02", "2027-02-09", "2027-02-16"]);
  await expect(page.getByLabel("Starting date")).toHaveValue("2027-02-16");
  const zone = page.getByLabel("Time zone");
  await zone.fill("Invalid/Zone");
  await zone.press("Tab");
  await expect(zone).toHaveValue("UTC");
  await earliest.click();
  await zone.fill("Invalid/Zone");
  await zone.press("Tab");
  await expect(zone).toHaveValue("UTC");
  await page.getByRole("button", { name: /Change time/ }).click();
  await page.getByRole("button", { name: /Earlier/ }).click();
  await expect(page.getByText(/No times available/)).toBeVisible();
  expect(days.at(-1)).toBe("2027-02-09");
});

test.describe("guest-local dates and language preference", () => {
  test.use({ timezoneId: "Europe/Rome", locale: "it-IT" });
  test("explicit English persists into the demo and after reload", async ({
    page,
  }) => {
    await page.goto("/it/");
    await page.getByLabel("Lingua").selectOption("en");
    await page.reload();
    await page.getByRole("link", { name: /Try the demo/ }).click();
    await expect(
      page.getByRole("button", { name: /Pick earliest time/ }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
  test("final partial week and changed invitation terms stay selectable at their common revision", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2027-01-01T12:00Z"));
    let revision = 1;
    const until = Date.parse("2027-01-08T08:00Z");
    await page.route("**/api/v1/invites/example?*", (r) =>
      r.fulfill({
        json: {
          id: "example",
          title: "Meeting",
          host: "Studio Loop",
          revision,
          duration: revision === 1 ? 30 : 60,
          horizon: 7,
        },
      }),
    );
    await page.route("**/api/v1/invites/example/slots?*", (r) => {
      const first =
        new URL(r.request().url()).searchParams.get("date") === "2027-01-01";
      revision = first ? 1 : 2;
      return r.fulfill({
        json: {
          slots: [
            Date.parse(first ? "2027-01-02T18:00Z" : "2027-01-08T04:00Z"),
          ],
          revision,
          until,
        },
      });
    });
    await page.goto("/b/example?lang=en");
    await expect(
      page.getByRole("button", { name: /Pick earliest/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Later/ }).click();
    await expect(page.getByLabel("Starting date")).toHaveValue("2027-01-08");
    await expect(page.getByLabel("Starting date")).toHaveAttribute(
      "max",
      "2027-01-08",
    );
    await expect(page.getByRole("button", { name: /Later/ })).toBeDisabled();
    await page.getByRole("button", { name: /Pick earliest/ }).click();
    await expect(page.locator("main")).toContainText("60 min");
    await expect(
      page.getByRole("button", { name: "Confirm booking" }),
    ).toBeVisible();
  });
});
test("a dropped create with an absent receipt retries under its original UUID", async ({
  page,
}) => {
  const time = Date.now() + 86400000,
    keys: string[] = [];
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Meeting",
        host: "Studio Loop",
        duration: 30,
        revision: 1,
        horizon: 7,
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
    keys.push(r.request().postDataJSON().request);
    return keys.length === 1
      ? r.abort("connectionreset")
      : r.fulfill({ json: { phase: "done" } });
  });
  await page.route("**/api/v1/status?*", (r) =>
    keys.length === 1
      ? r.fulfill({ status: 404, json: { error: "status_unavailable" } })
      : r.fulfill({
          json: {
            id: "booking",
            link: "example",
            state: "confirmed",
            version: 1,
            duration: 30,
            start: time,
            csrf: "test",
            operation: { kind: "create", phase: "done" },
          },
        }),
  );
  await page.goto("/b/example?lang=en");
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  await confirm.click();
  await expect.poll(() => keys.length).toBe(1);
  await page.reload();
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await confirm.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(keys.length).toBe(2);
  expect(keys[0]).toBe(keys[1]);
});
