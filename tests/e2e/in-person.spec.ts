import { test, expect } from "@playwright/test";

test("in-person invitation discloses current details and preserves the booked location", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto("/admin?tab=Links");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const req = page.request;
  const state = async () => (await req.get("/api/v1/admin/state")).json();
  let st = await state();
  const post = async (path: string, data: unknown) => {
    const r = await req.post("/api/v1/admin/" + path, {
      data,
      headers: { Origin: baseURL!, "X-CSRF": st.csrf },
    });
    expect(r.status(), await r.text()).toBe(200);
    return r.json();
  };
  await post("fixture", {});
  st = await state();
  await page.reload();
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await page.getByLabel("Invitation title").fill("Studio visit");
  await page.getByLabel("Default meeting method").selectOption("in_person");
  await expect(
    page.getByText(/visible to anyone who opens this booking link/),
  ).toBeVisible();
  await page.getByLabel("Venue", { exact: true }).fill("Example Hall");
  await page.getByLabel("Address", { exact: true }).fill("1 Example Street");
  await page
    .getByLabel("Arrival instructions", { exact: true })
    .fill("Use the side entrance");
  await page.getByLabel("Enable new bookings").check();
  await page.getByRole("button", { name: "Save invitation" }).click();
  await expect(
    page.getByRole("heading", { name: "Studio visit" }),
  ).toBeVisible();
  st = await state();
  const row = st.links.find(
    (l: { config: { text: { en: { title: string } } } }) =>
      l.config.text.en.title === "Studio visit",
  );
  const file = await (await req.get("/api/v1/admin/export")).json();
  file.host.paused = false;
  file.host.schedule.weekly = Array.from({ length: 7 }, () => [[0, 1440]]);
  file.host.calendars.destination = st.health[0].sources[0].id;
  file.links.find((l: { id: string }) => l.id === row.id).config.notice = 0;
  await post("config", { revision: st.revision, dry: false, file });
  st = await state();
  const ctx = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  const guest = await ctx.newPage();
  const light = await browser.newContext({
    baseURL,
    colorScheme: "light",
    viewport: { width: 390, height: 844 },
  });
  const lightPage = await light.newPage();
  await lightPage.goto("/b/" + row.key + "?lang=en");
  await expect(lightPage.getByText("In person", { exact: true })).toBeVisible();
  await expect(
    lightPage.getByText("1 Example Street", { exact: true }),
  ).toBeVisible();
  await light.close();
  await guest.goto("/b/" + row.key + "?lang=it");
  await expect(guest.getByText("Di persona", { exact: true })).toBeVisible();
  await expect(
    guest.getByText("1 Example Street", { exact: true }),
  ).toBeVisible();
  await expect(
    guest.getByText("Use the side entrance", { exact: true }),
  ).toBeVisible();
  const source = await (
    await ctx.request.get("/b/" + row.key + "?lang=it")
  ).text();
  expect(source).not.toContain("1 Example Street");
  await guest.getByRole("combobox", { name: "Lingua" }).selectOption("en");
  await expect(guest.getByText("In person", { exact: true })).toBeVisible();
  await expect(
    guest.getByText("Arrival instructions", { exact: true }),
  ).toBeVisible();
  await guest.getByRole("combobox", { name: "Language" }).selectOption("it");
  expect(
    await guest.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await guest.getByRole("button", { name: /Scegli il primo/ }).focus();
  await guest.keyboard.press("Enter");
  await guest.getByLabel("Nome", { exact: true }).fill("Sample Guest");
  await guest
    .getByLabel("Email", { exact: true })
    .fill("guest@example.invalid");
  await guest.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(
    guest.getByRole("heading", { name: "Prenotazione confermata" }),
  ).toBeVisible();
  const changed = await (await req.get("/api/v1/admin/export")).json();
  changed.links.find(
    (l: { id: string }) => l.id === row.id,
  ).config.meeting.address = "2 Example Street";
  await post("config", { revision: st.revision, dry: false, file: changed });
  await guest.reload();
  await expect(
    guest.getByText("1 Example Street", { exact: true }),
  ).toBeVisible();
  await expect(
    guest.getByText("2 Example Street", { exact: true }),
  ).toHaveCount(0);
  await guest.getByRole("link", { name: "Gestisci prenotazione" }).click();
  await guest.getByRole("button", { name: "Annulla prenotazione" }).click();
  await guest.getByRole("button", { name: "Conferma annullamento" }).click();
  await expect(
    guest.getByText("1 Example Street", { exact: true }),
  ).toHaveCount(0);
  await ctx.close();
});
