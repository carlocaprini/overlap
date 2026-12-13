import { test, expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Link } from "../../src/domain/config";

test("every link field survives editor, configuration file and scoped MCP round trips", async ({
  page,
  baseURL,
}) => {
  page.setDefaultTimeout(4500);
  const origin = baseURL!;
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const text = (lang: string) => ({
    title: "Session " + lang,
    description: "Description " + lang,
    welcome: "Welcome " + lang,
    socialTitle: "Share " + lang,
    socialDescription: "Summary " + lang,
    imageAlt: "Artwork " + lang,
    image: lang === "en" ? ("intersection" as const) : ("horizon" as const),
  });
  const config: Link = {
    slug: "round-trip",
    enabled: true,
    note: true,
    preview: true,
    shareLocale: "it",
    theme: { version: 1, preset: "plum" },
    text: { en: text("en"), it: text("it") },
    duration: 42,
    step: 12,
    notice: 87,
    horizon: 33,
    before: 6,
    after: 9,
    schedule: {
      weekly: [[[540, 1020]], [], [], [], [], [], []],
      overrides: [
        { from: "2027-03-10", through: "2027-03-12", windows: [[540, 1020]] },
      ],
      limits: { dayCount: 3, dayMinutes: 126, weekCount: 8, weekMinutes: 336 },
    },
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.getByLabel("Optional URL label").fill(config.slug!);
  await page
    .locator("form")
    .getByRole("combobox", { name: "Theme", exact: true })
    .selectOption("plum");
  await page.getByLabel("Enable new bookings").check();
  await page.getByLabel("Allow an optional guest note").check();
  for (const lang of ["en", "it"] as const) {
    await button("Invitation").click();
    await page.getByLabel("Content language").selectOption(lang);
    const v = config.text[lang];
    for (const [label, value] of [
      ["Invitation title", v.title],
      ["Description", v.description],
      ["Welcome message", v.welcome],
    ])
      await page.getByLabel(label).fill(value);
    await button("Sharing").click();
    await page.getByLabel("Default share language").selectOption("it");
    for (const [label, value] of [
      ["Share title", v.socialTitle],
      ["Share description", v.socialDescription],
      ["Image description", v.imageAlt],
    ])
      await page.getByLabel(label).fill(value);
    await page.getByLabel("Card artwork").selectOption(v.image!);
    await expect
      .poll(() =>
        page
          .locator("figure.social img")
          .evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth),
      )
      .toBe(600);
  }
  await button("Scheduling").click();
  for (const [label, value] of Object.entries({
    "Meeting length (min)": 42,
    "Start interval (min)": 12,
    "Minimum notice (min)": 87,
    "Booking horizon (days)": 33,
    "Buffer before (min)": 6,
    "Buffer after (min)": 9,
    "Meetings per day": 3,
    "Minutes per day": 126,
    "Meetings per week": 8,
    "Minutes per week": 336,
  }))
    await page.getByLabel(label).fill(String(value));
  await page.getByLabel("Inherit host hours").uncheck();
  await page
    .locator(".weekday")
    .first()
    .getByRole("button", { name: "Add window" })
    .click();
  await button("Add date exception").click();
  await page.getByLabel("From", { exact: true }).fill("2027-03-10");
  await page.getByLabel("Through").fill("2027-03-12");
  await page
    .locator("fieldset")
    .getByRole("button", { name: "Add window" })
    .click();
  await button("Preview guest experience").click();
  await page.getByLabel("Start interval (min)").fill("-1");
  await expect(
    page.getByText("Check the invitation fields to preview this draft."),
  ).toBeVisible();
  await page.getByLabel("Start interval (min)").fill("12");
  await button("Mobile preview").click();
  expect(
    await page
      .locator(".preview .invite-panel img")
      .evaluate((e) => getComputedStyle(e).width),
  ).toBe("32px");
  const summary = await page.locator(".preview .invite-panel").boundingBox(),
    work = await page.locator(".preview .guest-work").boundingBox();
  expect(work!.y).toBeGreaterThanOrEqual(summary!.y + summary!.height);
  await button("Close guest preview").click();
  await button("Save invitation").click();
  await expect(
    page.getByRole("heading", { name: config.text.en.title }),
  ).toBeVisible();
  const req = page.request,
    read = async () => (await req.get("/api/v1/admin/export")).json();
  const file = await read(),
    link = file.links.find(
      (l: { config: Link }) => l.config.slug === config.slug,
    );
  expect(link.config).toEqual(config);
  const state = await (await req.get("/api/v1/admin/state")).json(),
    headers = { Origin: origin, "X-CSRF": state.csrf };
  for (const dry of [true, false])
    expect(
      (
        await req.post("/api/v1/admin/config", {
          headers,
          data: { file, revision: state.revision, dry },
        })
      ).status(),
    ).toBe(200);
  const token = await (
    await req.post("/api/v1/admin/token", {
      headers,
      data: {
        name: "Parity fixture",
        scopes: ["links:read", "links:write"],
        days: 1,
      },
    })
  ).json();
  const client = new Client({ name: "round-trip", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + token.secret } },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    expect(r.isError).toBeFalsy();
    return JSON.parse((r.content as { text: string }[])[0].text);
  };
  const remote = await call("get_booking_link", { id: link.id });
  expect(remote.config).toEqual(config);
  const changed: Link = {
    ...config,
    preview: false,
    slug: null,
    duration: 58,
    text: { ...config.text, it: { ...config.text.it, image: null } },
    schedule: { ...config.schedule, weekly: null },
  };
  await call("update_booking_link", {
    id: link.id,
    revision: remote.revision,
    request: crypto.randomUUID(),
    patch: {
      preview: false,
      slug: null,
      duration: 58,
      text: { it: { image: null } },
      schedule: { weekly: null },
    },
  });
  await client.close();
  await page.reload();
  await button("Links").click();
  await page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: config.text.en.title }) })
    .getByRole("button", { name: "Edit" })
    .click();
  await expect(page.getByLabel("Optional URL label")).toHaveValue("");
  await button("Sharing").click();
  await expect(
    page.getByLabel("Show personalized social preview"),
  ).not.toBeChecked();
  await page.getByLabel("Content language").selectOption("it");
  await expect(page.getByLabel("Card artwork")).toHaveValue("");
  await button("Scheduling").click();
  await expect(page.getByLabel("Meeting length (min)")).toHaveValue("58");
  await expect(page.getByLabel("Inherit host hours")).toBeChecked();
  await button("Save invitation").click();
  await expect(
    page.getByRole("heading", { name: config.text.en.title }),
  ).toBeVisible();
  expect(
    (await read()).links.find((l: { id: string }) => l.id === link.id).config,
  ).toEqual(changed);
});
