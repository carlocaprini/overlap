import { test, expect, type Route } from "@playwright/test";
import { isIP } from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { Temporal } from "@js-temporal/polyfill";
import { midnight, slots } from "../../src/domain/availability";
import { defaultLink, emptyConfig } from "../../src/domain/config";

test("localized public demo works without API traffic and supports reduced motion", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2027-01-04T07:00Z"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/") && !r.url().endsWith("/api/v1/version"))
      calls.push(r.url());
  });
  await page.goto("/?lang=it");
  await expect(
    page.getByRole("link", { name: "Prova la demo", exact: true }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
  await page.getByRole("link", { name: "Prova la demo", exact: true }).click();
  const firstSlot = Number(
    await page.locator("[data-slot]").first().getAttribute("data-slot"),
  );
  await page.getByRole("button", { name: /Scegli il primo/ }).click();
  await page.getByLabel("Nome", { exact: true }).fill("Demo Guest");
  await page.getByLabel("Email", { exact: true }).fill("demo@example.invalid");
  const override = page.getByLabel(/Usa un altro link/);
  const url = page.getByLabel("URL dell’incontro", { exact: true });
  await override.check();
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(url).toBeFocused();
  await expect(url).toHaveAccessibleDescription(/URL HTTPS valido/);
  await url.fill("https://room.example.invalid/demo");
  await override.uncheck();
  await expect(url).toHaveCount(0);
  await override.check();
  await expect(url).toHaveValue("");
  await url.fill("https://room.example.invalid/demo");
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(
    page.getByRole("link", { name: "Partecipa all’incontro" }),
  ).toHaveAttribute("href", "https://room.example.invalid/demo");
  await expect(
    page.getByRole("heading", { name: "Prenotazione confermata" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sposta", exact: true }).click();
  const nextSlot = page.locator("[data-slot]").first();
  // A 30-minute meeting with ten minutes on each side needs 50 minutes
  // between starts. The 15-minute grid advances to the next full hour.
  await expect(nextSlot).toBeVisible();
  await expect(nextSlot).toHaveAttribute(
    "data-slot",
    String(firstSlot + 60 * 60_000),
  );
  await page.getByRole("button", { name: /Scegli il primo/ }).click();
  await page.getByRole("button", { name: "Conferma spostamento" }).click();
  await page.getByRole("button", { name: "Annulla prenotazione" }).click();
  await page.getByRole("button", { name: "Conferma annullamento" }).click();
  await expect(
    page.getByRole("heading", { name: "Prenotazione annullata" }),
  ).toBeVisible();
  await page.goto("/it/demo");
  await page.getByRole("button", { name: /Scegli il primo/ }).click();
  await page.getByLabel("Nome", { exact: true }).fill("Demo Guest");
  await page.getByLabel("Email", { exact: true }).fill("demo@example.invalid");
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(page.getByText("Meet è simulato in questa demo.")).toBeVisible();
  expect(calls).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("the Control Center logo returns the owner to Overview and protects unsaved invitations", async ({
  page,
}) => {
  await page.goto("/admin?tab=Links");
  const logo = page.getByRole("link", { name: "Overlap", exact: true });
  await expect(logo).toHaveAttribute("href", "/");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(logo).toHaveAttribute("href", "/admin");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const title = page.getByLabel("Invitation title");
  await title.fill("Draft invitation");
  const [overview] = await Promise.all([
    page.context().waitForEvent("page"),
    logo.click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await expect(
    overview.getByRole("heading", { name: "Overview" }),
  ).toBeVisible();
  await overview.close();
  await expect(title).toHaveValue("Draft invitation");
  page.once("dialog", (dialog) => dialog.dismiss());
  await logo.click();
  await expect(title).toHaveValue("Draft invitation");
  await expect(page).toHaveURL(/\/admin\?tab=Links$/);
  page.once("dialog", (dialog) => dialog.accept());
  await logo.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\?tab=Overview$/);
});

test("a late initial session check preserves a successful sign-in", async ({
  page,
}) => {
  let initialCheck: Route;
  await page.route(
    "**/api/v1/admin/state",
    (route) => {
      initialCheck = route;
    },
    { times: 1 },
  );
  await page.goto("/admin?tab=Links");
  await expect.poll(() => Boolean(initialCheck)).toBe(true);
  await expect(
    page.getByRole("link", { name: "Overlap", exact: true }),
  ).toHaveAttribute("href", "/");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const initialResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/admin/state") && response.status() === 401,
  );
  await initialCheck!.fulfill({ status: 401, json: { error: "unauthorized" } });
  await (await initialResponse).finished();
  await page.getByRole("link", { name: "Overlap", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
});

test("owner setup, crawler previews, real Worker booking, MCP scope, move and cancel", async ({
  page,
  browser,
  baseURL,
}) => {
  const origin = baseURL!;
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  const req = page.request;
  const state = async () => {
    const r = await req.get("/api/v1/admin/state");
    expect(r.status()).toBe(200);
    return r.json();
  };
  let st = await state();
  const post = async (path: string, data: unknown) => {
    const r = await req.post("/api/v1/admin/" + path, {
      data,
      headers: { Origin: origin, "X-CSRF": st.csrf },
    });
    expect(r.status(), path + " " + (r.ok() ? "" : await r.text())).toBe(200);
    return r.json();
  };
  const archive = await post("archive/export-start", {});
  for (let page = 0; page < archive.pages; page++)
    expect(
      (await post("archive/export-page", { manifest: archive.manifest, page }))
        .envelope,
    ).toBeTruthy();
  await post("archive/export-end", { manifest: archive.manifest });
  await post("fixture", {});
  st = await state();
  await page.reload();
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await page.getByLabel("Invitation title").fill("Design consultation");
  await page.getByRole("button", { name: "Save invitation" }).click();
  await expect(
    page.getByRole("heading", { name: "Design consultation" }),
  ).toBeVisible();
  st = await state();
  const file = await (await req.get("/api/v1/admin/export")).json();
  expect(JSON.stringify(file)).not.toContain(st.links[0].key);
  file.host.paused = false;
  file.host.schedule.weekly = Array.from({ length: 7 }, () => [[480, 1080]]);
  file.host.calendars.destination = st.health[0].sources[0].id;
  const config = defaultLink();
  config.slug = "demo";
  config.notice = 0;
  config.enabled = true;
  config.text.en.title = "Design consultation";
  config.text.it.title = "Consulenza";
  config.theme.preset = "plum";
  config.text.it.welcome = "Incontro in studio";
  config.text.en.welcome = "Studio appointment";
  config.text.it.description = "Ingresso dal cortile";
  config.text.en.description = "Use the courtyard entrance";
  file.links[0].config = config;
  await post("config", { revision: st.revision, dry: true, file });
  await post("config", { revision: st.revision, dry: false, file });
  st = await state();
  const share = "/b/" + st.links[0].key + "/demo";
  const robots = await req.get("/robots.txt");
  expect(robots.status()).toBe(200);
  const policy = await robots.text();
  expect(policy.match(/^User-agent:.+$/gim)).toEqual(["User-agent: *"]);
  const blocked = [...policy.matchAll(/^Disallow:\s*(\/[^\s]*)\s*$/gim)].map(
    (match) => match[1],
  );
  const permitted = (url: string) =>
    !blocked.some((prefix) => new URL(url, origin).pathname.startsWith(prefix));
  for (const route of [
    "/admin",
    "/api/v1/admin/state",
    "/manage",
    "/status",
    "/mcp",
  ])
    expect(permitted(route)).toBe(false);
  const anonymous = await browser.newContext({ baseURL: origin });
  const crawlerGet = async (url: string) => {
    expect(permitted(url)).toBe(true);
    const response = await anonymous.request.get(url);
    expect(response.headers()["x-robots-tag"]).toContain("noindex");
    return response;
  };
  const html = await (await crawlerGet(share + "?lang=it")).text();
  const previewUrl = html
    .match(/property="og:image" content="([^"]+)"/)![1]
    .replaceAll("&amp;", "&");
  expect((await crawlerGet(previewUrl)).headers()["content-type"]).toBe(
    "image/png",
  );
  expect(html).toContain('property="og:title" content="Consulenza"');
  expect(html).not.toContain("fixture");
  const missing = await anonymous.request.get("/b/unavailable?lang=it");
  expect(await missing.text()).toContain(
    'property="og:image" content="' + origin + '/project.png"',
  );
  expect(
    (await req.get("/card/unavailable", { maxRedirects: 0 })).headers()
      .location,
  ).toBe(origin + "/project.png");
  const img = await anonymous.request.get(
    "/card/" + st.links[0].key + "?lang=it&v=" + st.revision,
  );
  expect(img.headers()["content-type"]).toBe("image/png");
  expect((await img.body()).subarray(1, 4).toString()).toBe("PNG");
  const invitePath = "/api/v1/invites/" + st.links[0].key;
  const invite = await (await anonymous.request.get(invitePath)).json();
  const bot = await anonymous.request.post(invitePath + "/activity", {
    headers: { Origin: origin, "User-Agent": "ExamplePreviewBot" },
    data: {
      visit: crypto.randomUUID(),
      step: "visit",
      generation: invite.statistics,
    },
  });
  expect(bot.status()).toBe(204);
  await anonymous.close();
  const counts = async () =>
    (
      await (
        await req.get("/api/v1/admin/statistics?period=7&id=" + st.links[0].id)
      ).json()
    ).links[0];
  expect(await counts()).toMatchObject({
    visits: 0,
    details: 0,
    active: 0,
    visitToDetails: null,
  });
  const noScript = await browser.newContext({
    baseURL: origin,
    javaScriptEnabled: false,
  });
  const plain = await noScript.newPage();
  await plain.goto(share + "?lang=it");
  await expect(plain.locator("noscript p")).toBeVisible();
  expect(await plain.locator("body").innerText()).toContain(
    "Abilita JavaScript per scegliere un orario e prenotare.",
  );
  expect(await counts()).toMatchObject({ visits: 0, details: 0 });
  await plain.goto("/b/unavailable?lang=it");
  expect(await plain.locator("body").innerText()).toContain(
    "Chiedi un link aggiornato",
  );
  await plain.goto("/b/unavailable?lang=en");
  expect(await plain.locator("body").innerText()).toContain(
    "Ask the host for a current link",
  );
  await plain.getByRole("link", { name: "Privacy", exact: true }).click();
  await expect(
    plain.getByRole("heading", { name: "Booking privacy" }),
  ).toBeVisible();
  await plain.goto(share + "?lang=it");
  await plain.getByRole("link", { name: "Privacy", exact: true }).click();
  await expect(
    plain.getByRole("heading", { name: "Privacy delle prenotazioni" }),
  ).toBeVisible();
  await noScript.close();
  const ownerTab = await page.context().newPage();
  await ownerTab.goto(share);
  await ownerTab.getByRole("button", { name: /Pick earliest time/ }).click();
  await expect(
    ownerTab.getByRole("heading", { name: "Your details" }),
  ).toBeVisible();
  for (const [locale, heading] of [
    ["en", "Booking privacy"],
    ["it", "Privacy delle prenotazioni"],
  ]) {
    await ownerTab.goto(share + "?lang=" + locale);
    const privacy = ownerTab.getByRole("link", {
      name: "Privacy",
      exact: true,
    });
    await expect(privacy).toHaveCount(1);
    await expect(privacy).toBeVisible();
    for (
      let i = 0;
      i < 100 &&
      !(await privacy.evaluate((el) => el === document.activeElement));
      i++
    )
      await ownerTab.keyboard.press("Tab");
    await expect(privacy).toBeFocused();
    await ownerTab.keyboard.press("Enter");
    await expect(
      ownerTab.getByRole("heading", { name: heading }),
    ).toBeVisible();
    await expect(ownerTab.locator("html")).toHaveAttribute("lang", locale);
  }
  await ownerTab.goto("/guides/mcp/");
  await ownerTab
    .getByRole("link", { name: "booking link statistics", exact: true })
    .click();
  await expect(
    ownerTab.getByRole("heading", {
      name: "Booking link statistics",
      exact: true,
    }),
  ).toBeVisible();
  await ownerTab.close();
  expect(await counts()).toMatchObject({ visits: 0, details: 0 });
  const { secret } = await post("token", {
    name: "Read links",
    scopes: ["links:read"],
    days: 1,
  });
  const { Client } = await import("@modelcontextprotocol/sdk/client");
  const { StreamableHTTPClientTransport } =
    await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "fixture-client", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + secret } },
    }),
  );
  const list = await client.listTools();
  expect(list.tools.map((t) => t.name)).toContain("get_link_preview");
  expect(list.tools.map((t) => t.name)).not.toContain("list_bookings");
  const result = await client.callTool({
    name: "get_booking_link",
    arguments: { id: st.links[0].id },
  });
  expect(JSON.stringify(result.content)).toContain("Design consultation");
  await client.close();
  const ctx = await browser.newContext({ baseURL: origin, timezoneId: "UTC" }),
    guest = await ctx.newPage();
  await guest.goto(share + "?lang=en");
  await expect.poll(counts).toMatchObject({ visits: 1, details: 0 });
  const browsingTab = await ctx.newPage();
  await browsingTab.goto(share + "?lang=en");
  await expect.poll(counts).toMatchObject({ visits: 2, details: 0 });
  await browsingTab.reload();
  await expect(
    browsingTab.getByRole("button", { name: /Pick earliest time/ }),
  ).toBeVisible();
  await browsingTab.close();
  await guest.bringToFront();

  const guestUrl = "https://room.example.invalid/guest?key=synthetic#join";
  const draft = await ctx.request.post("/api/v1/draft", {
    data: {},
    headers: { Origin: origin },
  });
  const direct = await ctx.request.post(
    "/api/v1/invites/" + st.links[0].key + "/book",
    {
      headers: { Origin: origin, "X-CSRF": (await draft.json()).csrf },
      data: {
        kind: "create",
        link: st.links[0].id,
        revision: st.revision,
        request: crypto.randomUUID(),
        confirmed: true,
        start: Number(
          await guest.locator("[data-slot]").first().getAttribute("data-slot"),
        ),
        guest: {
          name: "Guest",
          email: "sample@example.invalid",
          note: "",
          zone: "UTC",
          locale: "en",
          meetingUrl: guestUrl,
        },
      },
    },
  );
  expect(direct.status()).toBe(403);
  expect(await direct.json()).toEqual({ error: "override_not_allowed" });
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await expect(guest.getByLabel("Name", { exact: true })).toBeVisible();
  await expect(
    guest.getByRole("checkbox", { name: /different meeting link/ }),
  ).toHaveCount(0);
  file.links[0].config.meeting.allowGuestOverride = true;
  await post("config", { file, revision: st.revision, dry: false });
  await guest.reload();
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await guest
    .getByRole("combobox", { name: "Time zone", exact: true })
    .fill("America/New_York");
  await guest.getByLabel("Name", { exact: true }).fill("Sample Guest");
  await guest
    .getByLabel("Email", { exact: true })
    .fill("sample@example.invalid");
  await guest.route(
    "**/book",
    (r) => r.fulfill({ status: 409, json: { error: "slot_changed" } }),
    { times: 1 },
  );
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(
    guest.getByText("That time changed. Choose an available time again."),
  ).toBeVisible();
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await expect(guest.getByLabel("Name", { exact: true })).toHaveValue(
    "Sample Guest",
  );
  await expect(
    guest.getByRole("heading", { name: "Your details" }),
  ).toBeFocused();
  await guest.getByRole("button", { name: "Change time" }).click();
  await expect(guest.locator("[data-slot]:focus, h2:focus")).toHaveCount(1);
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await guest.getByLabel("Use a different meeting link").check();
  await guest.getByLabel("Meeting URL", { exact: true }).fill(guestUrl);
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(
    guest.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  await expect.poll(counts).toMatchObject({
    visits: 2,
    details: 1,
    confirmations: 1,
    cancellations: 0,
    active: 1,
  });
  const firstUrl = guest.url(),
    firstManagement = await guest
      .getByRole("link", { name: "Manage booking" })
      .getAttribute("href");
  await guest.getByRole("combobox", { name: "Language" }).selectOption("it");
  const attempt = new URL(firstUrl).searchParams.get("attempt")!;
  const verified = await (
    await ctx.request.get("/api/v1/status?attempt=" + attempt)
  ).json();
  const expectedMeeting = {
    method: "custom_url",
    source: "guest_override",
    url: guestUrl,
  };
  expect(verified.meeting).toEqual(expectedMeeting);
  expect(verified.meet).toBe("");
  expect(
    (await post("tools/get_booking", { id: verified.id })).meeting,
  ).toEqual(expectedMeeting);
  const grant = await post("token", {
    name: "Appointment reader",
    scopes: ["bookings:read"],
    days: 1,
  });
  const reader = new Client({ name: "meeting-reader", version: "1" });
  await reader.connect(
    new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + grant.secret } },
    }),
  );
  const detail = await reader.callTool({
    name: "get_booking",
    arguments: { id: verified.id },
  });
  expect(detail.structuredContent).toMatchObject({ meeting: expectedMeeting });
  await reader.close();
  await page.getByRole("button", { name: "Bookings", exact: true }).click();
  await page
    .locator("article.row-card button")
    .filter({ hasText: "Design consultation" })
    .first()
    .click();
  await expect(
    page.getByRole("link", { name: "Join meeting" }),
  ).toHaveAttribute("href", guestUrl);
  await expect(page.getByRole("button", { name: "Repair Meet" })).toHaveCount(
    0,
  );
  const offset = Temporal.Instant.fromEpochMilliseconds(
    verified.start,
  ).toZonedDateTimeISO("America/New_York").offset;
  const checkItalianReceipt = async () => {
    await expect(
      guest.getByRole("link", { name: "Partecipa all’incontro" }),
    ).toHaveAttribute("href", guestUrl);
    const zoneSummary = guest
      .locator(".appointment-summary dd")
      .filter({ hasText: "America/New_York" });
    await expect(zoneSummary).toContainText(
      "New York · UTC" + Number(offset.split(":")[0]),
    );
    await expect(guest.locator(".guest-shell")).toHaveAttribute(
      "data-preset",
      "plum",
    );
    await expect(
      guest.getByRole("heading", { name: "Consulenza", exact: true }),
    ).toBeVisible();
    await expect(guest.locator(".wide-welcome")).toContainText(
      "Incontro in studio",
    );
    await expect(guest.locator(".wide-welcome")).toContainText(
      "Ingresso dal cortile",
    );
    await expect(guest.locator(".invite-panel")).not.toContainText(
      "Studio appointment",
    );
  };
  await checkItalianReceipt();
  const nextFile = await (await req.get("/api/v1/admin/export")).json();
  nextFile.links[0].config.text.it.title = "Nuova consulenza";
  nextFile.links[0].config.theme.preset = "apricot";
  await post("config", {
    revision: (await state()).revision,
    dry: false,
    file: nextFile,
  });
  await guest.reload();
  await checkItalianReceipt();
  await guest.getByRole("link", { name: "Gestisci prenotazione" }).click();
  await checkItalianReceipt();
  await guest.goto(firstUrl);
  const second = await ctx.newPage();
  await second.addInitScript(() => {
    for (const name of ["sessionStorage", "localStorage"])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("Storage unavailable", "SecurityError");
        },
      });
  });
  await second.route("**/activity", (r) => r.abort());
  await second.goto(share + "?lang=en");
  await second.getByRole("button", { name: /Pick earliest time/ }).click();
  await second.getByLabel("Name", { exact: true }).fill("Another Guest");
  await second
    .getByLabel("Email", { exact: true })
    .fill("another@example.invalid");
  await second.getByRole("button", { name: "Confirm booking" }).click();
  await expect(
    second.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(second.url()).not.toBe(firstUrl);
  const secondManagement = await second
    .getByRole("link", { name: "Manage booking" })
    .getAttribute("href");
  expect(secondManagement).not.toBe(firstManagement);
  await guest.reload();
  await expect(
    guest.getByRole("link", { name: "Manage booking" }),
  ).toHaveAttribute("href", firstManagement!);
  await guest.getByRole("link", { name: "Manage booking" }).click();
  await expect(guest.getByRole("button", { name: "Reschedule" })).toBeVisible();
  expect(new URL(guest.url()).hash).toBe("");
  await guest.getByRole("button", { name: "Reschedule" }).click();
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await expect(guest.getByText("Current time", { exact: true })).toBeVisible();
  await expect(guest.getByText(/Proposed time/)).toBeVisible();
  await guest.route(
    "**/manage/mutate*",
    (r) => r.fulfill({ status: 409, json: { error: "slot_changed" } }),
    { times: 1 },
  );
  await guest.getByRole("button", { name: "Confirm reschedule" }).click();
  await expect(
    guest.getByText("That time changed. Choose an available time again."),
  ).toBeVisible();
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  let moveWrites = 0;
  guest.on("request", (r) => {
    if (
      r.url().includes("/manage/mutate") &&
      r.method() === "POST" &&
      r.postDataJSON().kind === "move"
    )
      moveWrites++;
  });
  await guest.route(
    "**/manage/mutate*",
    async (r) => {
      const committed = await r.fetch();
      expect((await committed.json()).phase).toBe("done");
      return r.abort("failed");
    },
    { times: 1 },
  );
  await guest.getByRole("button", { name: "Confirm reschedule" }).click();
  const retryMove = guest.getByRole("button", { name: "Retry", exact: true });
  await expect(retryMove).toBeVisible();
  await guest.route("**/manage/status*", (r) => r.abort("failed"), {
    times: 1,
  });
  await retryMove.click();
  await expect(retryMove).toBeEnabled();
  await retryMove.click();
  expect(moveWrites).toBe(1);
  await expect(
    guest.getByRole("button", { name: "Confirm reschedule" }),
  ).toHaveCount(0);
  await expect(
    guest.getByRole("button", { name: "Cancel booking" }),
  ).toBeVisible();
  // The write response can also arrive before a separate receipt read fails.
  await guest.getByRole("button", { name: "Reschedule" }).click();
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await guest.route("**/manage/status*", (r) => r.abort("failed"), {
    times: 1,
  });
  await guest.getByRole("button", { name: "Confirm reschedule" }).click();
  await expect(retryMove).toBeVisible();
  expect(moveWrites).toBe(2);
  await retryMove.click();
  await expect(
    guest.getByRole("button", { name: "Cancel booking" }),
  ).toBeVisible();
  expect(moveWrites).toBe(2);
  await guest.getByRole("button", { name: "Cancel booking" }).click();
  const cancellation = guest.waitForRequest(
    (r) => r.url().includes("/manage/mutate") && r.method() === "POST",
  );
  await guest.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(
    guest.getByRole("heading", { name: "Booking cancelled" }),
  ).toBeVisible();
  const sent = await cancellation,
    payload = sent.postDataJSON(),
    cancelHeaders = { Origin: origin, "X-CSRF": sent.headers()["x-csrf"] };
  const replay = await ctx.request.post(sent.url(), {
    headers: cancelHeaders,
    data: payload,
  });
  expect(replay.status()).toBe(200);
  expect((await replay.json()).phase).toBe("done");
  expect(await counts()).toMatchObject({
    confirmations: 2,
    cancellations: 1,
    active: 1,
  });
  const alternate = structuredClone(file.links[0]);
  alternate.id = crypto.randomUUID();
  alternate.config.slug = null;
  alternate.config.text.en.title = "";
  alternate.config.text.it.title = "Design consultation";
  file.links.push(alternate);
  await post("config", {
    file,
    revision: (await state()).revision,
    dry: false,
  });
  // API setup changed the configuration revision outside this tab.
  await page.reload();
  await page.getByRole("button", { name: "Statistics", exact: true }).click();
  await expect(
    page.getByRole("option", {
      name: "Design consultation (" + alternate.id + ")",
      exact: true,
    }),
  ).toHaveCount(1);
  const bounds = await (
    await req.get("/api/v1/admin/statistics?period=7")
  ).json();
  await expect(
    page.getByText(
      "Reporting period: " +
        bounds.from +
        " through " +
        bounds.until +
        ", inclusive.",
      { exact: false },
    ),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Period", exact: true })
    .selectOption("all");
  // One extra report page exercises navigation without waiting for a month of live traffic.
  const cursorRoute = "**/admin/statistics?*";
  await page.route(cursorRoute, async (route) => {
    const response = await route.fetch();
    const report = await response.json();
    if (new URL(route.request().url()).searchParams.has("id"))
      report.next = new URL(route.request().url()).searchParams.has("before")
        ? null
        : "2026-01-01";
    await route.fulfill({ response, json: report });
  });
  const breakdown = page.getByRole("button", {
    name: "Daily breakdown for Design consultation (demo)",
    exact: true,
  });
  await breakdown.focus();
  await page.keyboard.press("Enter");
  const heading = page.getByRole("heading", {
    name: "Daily breakdown",
    exact: true,
  });
  await expect(heading).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Older days" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Newer days" })).toBeVisible();
  await expect(heading).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Older days" })).toBeVisible();
  await expect(heading).toBeFocused();
  await page.unroute(cursorRoute);

  expect(
    (
      await ctx.request.post(sent.url(), {
        headers: cancelHeaders,
        data: { ...payload, request: crypto.randomUUID() },
      })
    ).status(),
  ).toBe(401);
  await page.setViewportSize({ width: 320, height: 700 });
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
    ).toEqual([]);
  }
  await page.getByRole("button", { name: "Disable collection" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Enable collection" }),
  ).toBeFocused();
  const disabled = await ctx.newPage();
  let signals = 0;
  disabled.on("request", (r) => {
    if (r.url().endsWith("/activity")) signals++;
  });
  await disabled.goto(share);
  await disabled.getByRole("button", { name: /Pick earliest time/ }).click();
  expect(signals).toBe(0);
  await expect(
    disabled.getByRole("link", { name: "Privacy", exact: true }),
  ).toHaveCount(1);
  const updated = await state();
  const other = updated.links.find(
    (l: { id: string }) => l.id === alternate.id,
  );
  const otherPath = "/api/v1/invites/" + other.key;
  expect(
    (await (await ctx.request.get(otherPath)).json()).statistics,
  ).toBeGreaterThan(0);
  const recorded = await ctx.request.post(otherPath + "/activity", {
    headers: { Origin: origin },
    data: {
      visit: crypto.randomUUID(),
      step: "visit",
      generation: (await (await ctx.request.get(otherPath)).json()).statistics,
    },
  });
  expect(recorded.status()).toBe(204);
  const overview = async () =>
    (await (await req.get("/api/v1/admin/statistics?period=all")).json()).links;
  expect(await overview()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: alternate.id, visits: 1, enabled: true }),
      expect.objectContaining({ id: st.links[0].id, enabled: false }),
    ]),
  );
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.reload();
  await page.getByRole("button", { name: "Statistics", exact: true }).click();
  await page
    .getByRole("button", {
      name: "Enable collection for Design consultation (demo)",
      exact: true,
    })
    .click();
  await expect
    .poll(overview)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: st.links[0].id, enabled: true }),
      ]),
    );
  await disabled.close();
  await ctx.close();
});

test("owner cancellation reports confirmed, rejected and pending outcomes", async ({
  page,
}) => {
  // This scenario exercises cancellation presentation with synthetic operation results.
  // Its owner-state reads must also be independent of other guests in the flows suite.
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        revision: 1,
        host: emptyConfig().host,
        links: [],
        health: [],
        usage: { day: null, week: null },
        agenda: {
          asOf: Date.now(),
          until: Date.now() + 86400000,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
        upcoming: [],
        recoveryCount: 0,
        recovery: [],
        csrf: "test",
      },
    }),
  );
  let phase = "failed",
    cancelled = false,
    removed = false;
  page.on("dialog", (d) => d.accept());
  await page.route("**/api/v1/admin/tools/list_bookings", (r) =>
    r.fulfill({
      json: [
        {
          id: "sample",
          start: Date.now() + 86400000,
          state: cancelled ? "cancelled" : "confirmed",
          duration: 30,
          presentation: { title: "Scheduled meeting" },
          guest: removed
            ? {}
            : { name: "Sample", email: "sample@example.invalid", zone: "UTC" },
          destination: "fixture",
        },
      ],
    }),
  );
  await page.route("**/api/v1/admin/tools/cancel_booking", (r) => {
    cancelled = phase === "done";
    return r.fulfill({ json: { phase } });
  });
  await page.route("**/api/v1/admin/redact", (r) => {
    removed = true;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Bookings", exact: true }).click();
  await page.getByRole("button", { name: /Scheduled meeting/ }).click();
  const cancel = page.getByRole("button", { name: "Cancel appointment" });
  await cancel.click();
  await expect(
    page.getByText(
      /Cancellation failed. The last verified appointment remains in place/,
    ),
  ).toBeVisible();
  phase = "intent";
  await cancel.click();
  await expect(
    page.getByText("Cancellation is awaiting provider verification."),
  ).toBeVisible();
  phase = "done";
  await cancel.click();
  await expect(page.getByText("Appointment cancelled.")).toBeVisible();
  const remove = page.getByRole("button", { name: "Remove guest data" });
  await remove.click();
  await expect(page.getByText("Guest data removed.")).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test("the saved invitation preview reads the guest slots and never books", async ({
  page,
  context,
}) => {
  const now = Date.UTC(2027, 0, 4, 7);
  const hour = 3600000;
  const { host } = emptyConfig();
  host.profile.zone = "UTC";
  host.paused = false;
  host.schedule.weekly = Array.from({ length: 7 }, () => [[540, 780]]);
  const link = defaultLink();
  Object.assign(link, {
    enabled: true,
    duration: 60,
    step: 60,
    notice: 0,
    horizon: 18,
  });
  const busy = now + 3 * hour;
  const reserved = now + 4 * hour;
  const calls: string[] = [];
  let mode = "open";
  await context.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    calls.push(req.method() + " " + u.pathname);
    if (u.pathname.endsWith("/admin/state"))
      return route.fulfill({
        json: {
          host,
          revision: 1,
          links: [{ id: "saved", key: "example", config: link }],
          usage: { day: null, week: null },
          health: [],
          agenda: {
            asOf: now,
            until: now + 17 * hour,
            today: [],
            next: null,
            review: 0,
            firstReview: null,
          },
          upcoming: [],
          recoveryCount: 0,
          recovery: [],
          csrf: "test",
        },
      });
    if (u.pathname.endsWith("/invites/example") && mode !== "disabled")
      return route.fulfill({
        json: {
          id: "saved",
          revision: 1,
          lang: "en",
          duration: 60,
          host: "Example",
          title: "Saved invitation",
          horizon: 18,
          paused: mode === "paused",
        },
      });
    if (u.pathname.endsWith("/invites/example/slots")) {
      if (mode === "paused" || mode === "error")
        return route.fulfill({
          status: mode === "paused" ? 409 : 503,
          json: { error: mode === "paused" ? "paused" : "unavailable" },
        });
      const date = Temporal.PlainDate.from(u.searchParams.get("date")!),
        zone = u.searchParams.get("zone")!;
      const range: [number, number] = [
        midnight(date, zone),
        midnight(date.add({ days: 7 }), zone),
      ];
      const starts = slots(
        host,
        link,
        "saved",
        now,
        range,
        [[busy, busy + hour]],
        [
          {
            booking: "reserved",
            link: "saved",
            start: reserved,
            duration: 60,
            before: 0,
            after: 0,
          },
        ],
      );
      return route.fulfill({
        json: {
          revision: 1,
          slots: mode === "empty" ? [] : starts,
          until: Date.UTC(2027, 0, 22),
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: "unavailable" } });
  });
  const guest = await context.newPage();
  for (const p of [page, guest]) await p.clock.setFixedTime(new Date(now));
  await page.goto("/admin?tab=Links");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Invitation title").fill("Unsaved text");
  const toggle = page.getByRole("button", {
    name: /Preview guest experience|Close guest preview/,
  });
  await toggle.click();
  const preview = page.locator(".preview");
  await expect(
    preview.getByRole("heading", { name: "Unsaved text" }),
  ).toBeVisible();
  await expect(preview).toContainText("Unsaved edits");
  await guest.goto("/b/example?lang=en");
  async function parity() {
    const publicTimes = guest.locator("[data-slot]"),
      previewTimes = preview.locator("[data-slot]");
    await expect(publicTimes.first()).toBeVisible();
    await expect(previewTimes.first()).toBeVisible();
    const starts = (buttons: typeof publicTimes) =>
      buttons.evaluateAll((nodes) =>
        nodes.map((el) => Number(el.getAttribute("data-slot"))),
      );
    await expect
      .poll(() => starts(previewTimes))
      .toEqual(await starts(publicTimes));
    return starts(publicTimes);
  }
  expect(await parity()).toEqual([now + 2 * hour, now + 5 * hour]);
  await preview.locator("[data-slot]").first().click();
  await expect(
    preview.getByRole("heading", { name: "Selected time" }),
  ).toBeVisible();
  await expect(
    preview.getByRole("button", { name: "Confirm booking" }),
  ).toHaveCount(0);
  await preview.getByRole("button", { name: /Change time/ }).click();
  for (const [view, picker] of [
    [guest, guest],
    [page, preview],
  ] as const) {
    await picker.getByRole("button", { name: "Later dates" }).click();
    await Promise.all([
      view.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v1/invites/example/slots" &&
          url.searchParams.get("zone") === "Europe/Rome" &&
          url.searchParams.get("date") === "2027-01-11"
        );
      }),
      picker
        .getByRole("combobox", { name: "Time zone", exact: true })
        .fill("Europe/Rome"),
    ]);
    await expect(picker.getByLabel("Starting date")).toHaveValue("2027-01-11");
  }
  expect((await parity())[0]).toBe(now + 7 * 24 * hour + 2 * hour);
  for (const [state, message] of [
    ["paused", "Booking is paused."],
    ["error", "We cannot verify availability"],
    ["disabled", "This invitation is no longer available"],
    ["empty", "No more times are available"],
  ]) {
    mode = state;
    await toggle.click();
    await toggle.click();
    await expect(preview).toContainText(message);
    await expect(preview.locator("[data-slot]")).toHaveCount(0);
  }
  expect(
    calls.every((path) =>
      [
        "GET /api/v1/admin/state",
        "GET /api/v1/version",
        "GET /api/v1/invites/example",
        "GET /api/v1/invites/example/slots",
      ].includes(path),
    ),
  ).toBe(true);
});

test("owner can preview both email languages, including an unavailable join link, with keyboard and narrow layouts", async ({
  page,
}) => {
  // The preview uses a synthetic owner state so other scenarios cannot exhaust
  // the real sign-in budget; recipient validation is exercised by the Worker test.
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        revision: 1,
        host: emptyConfig().host,
        links: [],
        health: [],
        csrf: "test",
        mail: { health: "disconnected", actionable: 0 },
        synthetic: false,
        usage: { day: null, week: null },
        recoveryCount: 0,
        agenda: { today: [], next: null, review: 0 },
      },
    }),
  );
  await page.goto("/admin?tab=Notifications");
  await expect(
    page.getByRole("heading", { name: "Notifications", exact: true }),
  ).toBeVisible();
  const signature = page.getByRole("textbox", {
    name: "Shared signature",
    exact: true,
  });
  await signature.fill("Unsaved sample closing");
  for (const [lang, scheme] of [
    ["en", "light"],
    ["it", "dark"],
  ] as const) {
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel("Template language").selectOption(lang);
    const preview = page.getByText(
      "Preview confirmation (" + lang.toUpperCase() + ")",
      { exact: true },
    );
    await preview.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("link", {
        name: lang === "en" ? "Manage booking" : "Gestisci prenotazione",
      }),
    ).toHaveAttribute("href", "https://example.invalid/manage#sample");
    const action = page.getByRole("link", {
      name: lang === "en" ? "Manage booking" : "Gestisci prenotazione",
    });
    await action.focus();
    await page.keyboard.press("Enter");
    await expect(signature).toHaveValue("Unsaved sample closing");
    await page.getByLabel("Include a sample meeting link").check();
    await expect(
      page.getByRole("link", {
        name: lang === "en" ? "Join meeting" : "Partecipa all’incontro",
      }),
    ).toHaveAttribute("href", "https://example.invalid/meeting");
    await page.getByLabel("Include a sample meeting link").uncheck();
    await expect(
      page.getByRole("button", { name: "Send test email to verified owner" }),
    ).toBeDisabled();
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
    ).toEqual([]);
    await preview.click();
  }
});

test("email conflicts preserve other owner drafts and consent preserves saved templates", async ({
  page,
}) => {
  const { host } = emptyConfig();
  let revision = 1,
    hasGoogle = false,
    authorized = false,
    tests = 0;
  await page.route("**/api/v1/admin/state*", (r) =>
    r.fulfill({
      json: {
        host,
        revision,
        csrf: "sample",
        links: [],
        health: hasGoogle ? [{ provider: "google", sources: [] }] : [],
        mail: {
          address: authorized ? "host@example.invalid" : undefined,
          health: authorized ? "verified" : "disconnected",
          actionable: 0,
        },
        synthetic: false,
        usage: { day: null, week: null },
        recoveryCount: 0,
        agenda: { today: [], next: [], review: 0 },
      },
    }),
  );
  await page.route("**/api/v1/admin/tools/update_host_settings", (r) => {
    const v = r.request().postDataJSON();
    if (v.revision !== revision)
      return r.fulfill({ status: 409, json: { error: "stale_revision" } });
    host.confirmationEmail = v.confirmationEmail;
    revision++;
    return r.fulfill({ json: { revision } });
  });
  await page.route("**/api/v1/admin/email/connect", (r) => {
    authorized = true;
    revision++;
    return r.fulfill({
      json: { url: new URL("/admin?tab=Notifications", page.url()).href },
    });
  });
  await page.route("**/api/v1/admin/email/test", (r) => {
    const v = r.request().postDataJSON();
    expect(v.lang).toBe("it");
    expect(v.request).toMatch(/^[a-f0-9-]{36}$/);
    tests++;
    return r.fulfill({ json: { state: "accepted" } });
  });
  await page.goto("/admin?tab=Notifications");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await expect(
    page.getByText(
      "Connect Google Calendar in Calendars, then return here to authorize Gmail.",
    ),
  ).toBeVisible();
  await expect(button("Authorize Gmail")).toBeDisabled();
  hasGoogle = true;
  await page.goto("/admin?tab=Profile");
  await page.getByLabel("Public display name").fill("Unsaved host");
  await button("Notifications").click();
  const signature = page.getByRole("textbox", {
    name: "Shared signature",
    exact: true,
  });
  await signature.fill("First edit");
  await expect(button("Authorize Gmail")).toBeDisabled();
  revision++;
  await button("Save email settings").click();
  await expect(
    page.getByText(/replace the edits in Notifications/),
  ).toBeVisible();
  await button("Reload current revision").click();
  await expect(signature).toHaveValue("");
  await button("Profile").click();
  await expect(page.getByLabel("Public display name")).toHaveValue(
    "Unsaved host",
  );
  await button("Notifications").click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await button("Authorize Gmail").click();
  await button("Profile").click();
  await expect(page.getByLabel("Public display name")).toHaveValue(
    "Unsaved host",
  );
  await button("Discard changes").click();
  await button("Notifications").click();
  await signature.fill("Saved signature");
  await page.getByLabel("Enable confirmation emails").check();
  await button("Save email settings").click();
  await expect(button("Authorize Gmail")).toBeEnabled();
  await Promise.all([
    page.waitForEvent("load"),
    button("Authorize Gmail").click(),
  ]);
  await expect(button("Reconnect Gmail")).toBeVisible();
  await expect(signature).toHaveValue("Saved signature");
  await expect(page.getByLabel("Enable confirmation emails")).toBeChecked();
  await page.getByLabel("Template language").selectOption("it");
  await signature.fill("A presto");
  await button("Save email settings").click();
  await expect(page.getByLabel("Template language")).toHaveValue("it");
  await button("Send test email to verified owner").click();
  await expect.poll(() => tests).toBe(1);
  authorized = false;
  await page.route("**/api/v1/admin/tools/get_booking", (r) =>
    r.fulfill({
      json: {
        id: "synthetic",
        link: "link",
        state: "confirmed",
        start: Date.now() + 86400000,
        duration: 30,
        guest: { name: "Sample", email: "guest@example.invalid", zone: "UTC" },
        presentation: { title: "Sample booking" },
        confirmationEmail: {
          state: "suppressed",
          reason: "reauth_required",
          revision: 2,
          senderReady: false,
        },
      },
    }),
  );
  await page.goto("/admin?tab=Bookings&booking=synthetic");
  await expect(
    page.getByText("Reconnect Gmail in Notifications before resending."),
  ).toBeVisible();
  await expect(button("Resend confirmation")).toHaveCount(0);
});

test("public paths keep locale and metadata coherent and reject unknown routes", async ({
  browser,
  request,
}) => {
  const configuredOrigin = process.env.PUBLIC_ORIGIN;
  const parsedOrigin = configuredOrigin ? new URL(configuredOrigin) : null;
  const staticOrigin =
    parsedOrigin &&
    parsedOrigin.origin === configuredOrigin &&
    parsedOrigin.protocol === "https:" &&
    parsedOrigin.hostname !== "localhost" &&
    !parsedOrigin.hostname.endsWith(".localhost") &&
    !isIP(parsedOrigin.hostname.replace(/^\[|\]$/g, ""))
      ? configuredOrigin
      : "";
  for (const locale of ["en-US", "it-IT"]) {
    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    for (const [path, lang, heading] of [
      ["/", "en", "Where our time meets."],
      ["/it/", "it", "Dove il nostro tempo si incontra."],
      ["/demo/", "en", "A little time to talk"],
      ["/it/demo/", "it", "Un po’ di tempo per parlare"],
    ]) {
      const response = await page.goto(path + "?utm_source=synthetic");
      expect(response?.status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        staticOrigin + path,
      );
      await expect(page.locator('meta[name="description"]')).toHaveCount(1);
      expect(await page.title()).not.toContain(" · Overlap");
      if (path.includes("demo")) {
        expect(response?.headers()["x-robots-tag"]).toContain("noindex");
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
          "content",
          /noindex/,
        );
      }
    }
    await page.goto("/?lang=it&utm_source=synthetic");
    await expect(page).toHaveURL(/\/it\/\?utm_source=synthetic$/);
    await page.getByLabel("Lingua").selectOption("en");
    await expect(page).toHaveURL(/\/\?utm_source=synthetic$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.goto("/demo/?lang=it&utm_source=synthetic");
    await expect(page).toHaveURL(/\/it\/demo\/\?utm_source=synthetic$/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
    await page.getByLabel("Lingua").selectOption("en");
    await expect(page).toHaveURL(/\/demo\/\?utm_source=synthetic$/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      staticOrigin + "/demo/",
    );
    await context.close();
  }
  for (const path of [
    "/",
    "/it/",
    "/demo/",
    "/it/demo/",
    "/guides/install/",
    "/guides/limits/",
    "/guides/mcp/",
    "/guides/statistics/",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await request.fetch(path + "?utm_source=synthetic", {
        method,
      });
      expect(response.status()).toBe(200);
      if (path.includes("demo"))
        expect(response.headers()["x-robots-tag"]).toContain("noindex");
      else
        expect(response.headers()["x-robots-tag"] ?? "").not.toContain(
          "noindex",
        );
      if (method === "GET")
        expect(await response.text()).toContain(
          'rel="canonical" href="' + staticOrigin + path + '"',
        );
    }
  }
  const index = await request.get("/guides/");
  const indexHtml = await index.text();
  for (const slug of ["install", "limits", "mcp", "statistics"])
    expect(indexHtml).toContain('href="/guides/' + slug + '/"');
  for (const path of ["/missing-route", "/it/admin", "/it/unknown/"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(404);
  }
  for (const path of ["/admin", "/manage", "/status", "/b/unavailable"]) {
    const response = await request.get(path);
    expect(response.headers()["x-robots-tag"]).toContain("noindex");
  }
});

test("owner focus scheduling retains a lost request across session expiry", async ({
  page,
  baseURL,
}) => {
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  const state = async () =>
    (await page.request.get("/api/v1/admin/state")).json();
  let current = await state();
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post("/api/v1/admin/" + path, {
      data,
      headers: { Origin: baseURL!, "X-CSRF": current.csrf },
    });
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  if (
    !current.health.some(
      (item: { provider: string }) => item.provider === "google",
    )
  ) {
    await post("fixture", {});
    current = await state();
  }
  const google = current.health.find(
    (item: { provider: string }) => item.provider === "google",
  );
  const source = google.sources.find(
    (item: { owner: boolean; available: boolean }) =>
      item.owner && item.available,
  );
  const file = await (await page.request.get("/api/v1/admin/export")).json();
  file.host.calendars.google = [source.id];
  file.host.calendars.destination = source.id;
  await post("config", { revision: current.revision, dry: false, file });
  await page.reload();
  await page.getByRole("button", { name: "Focus time", exact: true }).click();
  await page
    .getByRole("button", { name: "Verify selected calendar coverage" })
    .click();
  await expect(
    page.getByText(
      "Selected calendar coverage verified. Choose an eligible destination.",
    ),
  ).toBeVisible();
  current = await state();
  const focusFile = await (
    await page.request.get("/api/v1/admin/export")
  ).json();
  focusFile.host.focus = {
    ...focusFile.host.focus,
    enabled: true,
    destination: { provider: "google", id: source.id },
    weekly: Array.from({ length: 7 }, () => [[0, 1440]]),
    dayCount: 3,
  };
  await post("config", {
    revision: current.revision,
    dry: false,
    file: focusFile,
  });
  await page.reload();
  await page.getByRole("button", { name: "Focus time", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.getByLabel("Date", { exact: true }).focus();
  await expect(page.getByLabel("Date", { exact: true })).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map(
      (violation) => violation.id,
    ),
  ).toEqual([]);
  const date = Temporal.Now.plainDateISO("UTC").add({ days: 1 }).toString();
  await page.getByLabel("Date", { exact: true }).fill(date);
  await page.getByRole("button", { name: "Check focus times" }).focus();
  await page.keyboard.press("Enter");
  await page.locator('input[name="focus-start"]').first().check();
  await page.getByLabel("Duration").selectOption("45");
  await expect(page.locator('input[name="focus-start"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Create focus block" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Check focus times" }).click();
  await page.locator('input[name="focus-start"]').first().check();
  let originalRequest = "";
  await page.route(
    "**/admin/tools/create_focus_block",
    async (route) => {
      originalRequest = route.request().postDataJSON().request;
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Create focus block" }).click();
  await expect(
    page.getByRole("button", { name: "Retry the same request" }),
  ).toBeVisible();
  await page.route(
    "**/admin/tools/create_focus_block",
    (route) => route.fulfill({ status: 401, json: { error: "unauthorized" } }),
    { times: 1 },
  );
  await page.getByRole("button", { name: "Retry the same request" }).click();
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Focus time", exact: true }),
  ).toBeVisible();
  let replayRequest = "";
  await page.route(
    "**/admin/tools/create_focus_block",
    async (route) => {
      replayRequest = route.request().postDataJSON().request;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Retry the same request" }).click();
  await expect(page.getByText("Focus block: confirmed.")).toBeVisible();
  expect(replayRequest).toBe(originalRequest);
  current = await state();
  const blocks = await post("tools/list_focus_blocks", {
    limit: 50,
    offset: 0,
  });
  expect(
    blocks.items.filter(
      (item: { operationId: string }) => item.operationId === originalRequest,
    ),
  ).toHaveLength(1);

  // A response lost before admission must be clearable after a definitive
  // stale-revision replay; no new UUID is issued while the result is unknown.
  await page.getByRole("button", { name: "Check focus times" }).click();
  await page.locator('input[name="focus-start"]').first().check();
  await page.route(
    "**/admin/tools/create_focus_block",
    (route) => route.abort(),
    { times: 1 },
  );
  await page.getByRole("button", { name: "Create focus block" }).click();
  await expect(
    page.getByRole("button", { name: "Retry the same request" }),
  ).toBeVisible();
  current = await state();
  const revised = await (await page.request.get("/api/v1/admin/export")).json();
  revised.host.focus.dayCount = 4;
  await post("config", {
    revision: current.revision,
    dry: false,
    file: revised,
  });
  await page.getByRole("button", { name: "Retry the same request" }).click();
  await expect(
    page.getByRole("button", { name: "Retry the same request" }),
  ).toHaveCount(0);
  await expect(page.getByText(/focus request was rejected/i)).toBeVisible();

  // Simulate an external calendar edit through the local fixture only, then
  // reconcile the recorded block through the same owner controls and routes.
  current = await state();
  const movedStart =
    blocks.items.find(
      (item: { operationId: string }) => item.operationId === originalRequest,
    ).start +
    60 * 60000;
  const blockId = blocks.items.find(
    (item: { operationId: string }) => item.operationId === originalRequest,
  ).id;
  await post("fixture/focus-move", { id: blockId, start: movedStart });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Focus time", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Refresh blocks" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel block" }).first().click();
  await expect(
    page.getByText(/needs review before its reserved time/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Inspect external move" }).click();
  const accept = page.getByRole("button", { name: /Accept move to/ });
  await expect(accept).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await accept.click();
  await expect(page.getByText("Focus block: confirmed.")).toBeVisible();
  current = await state();
  const inspected = await post("tools/get_focus_block", { id: blockId });
  expect(inspected.block.start).toBe(movedStart);
});
