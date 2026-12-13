import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { defaultLink } from "../../src/domain/config";
const origin = "http://127.0.0.1:8791";
test("localized public demo works without API traffic and supports reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) calls.push(r.url());
  });
  await page.goto("/?lang=it");
  await expect(page.getByRole("link", { name: /Prova la demo/ })).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
  await page.getByRole("link", { name: /Prova la demo/ }).click();
  await page.getByRole("button", { name: /Scegli il primo/ }).click();
  await page.getByLabel("Nome", { exact: true }).fill("Demo Guest");
  await page.getByLabel("Email", { exact: true }).fill("demo@example.invalid");
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(
    page.getByRole("heading", { name: "Prenotazione confermata" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sposta", exact: true }).click();
  await page.getByRole("button", { name: /Scegli il primo/ }).click();
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await page.getByRole("button", { name: "Annulla prenotazione" }).click();
  await page.getByRole("button", { name: "Conferma annullamento" }).click();
  await expect(
    page.getByRole("heading", { name: "Prenotazione annullata" }),
  ).toBeVisible();
  expect(calls).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("owner setup, crawler previews, real Worker booking, MCP scope, move and cancel", async ({
  page,
  browser,
}) => {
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
  config.notice = 0;
  config.enabled = true;
  config.text.en.title = "Design consultation";
  config.text.it.title = "Consulenza";
  file.links[0].config = config;
  await post("config", { revision: st.revision, dry: true, file });
  await post("config", { revision: st.revision, dry: false, file });
  st = await state();
  const share = "/b/" + st.links[0].key,
    html = await (await req.get(share + "?lang=it")).text();
  expect(html).toContain('property="og:title" content="Consulenza"');
  expect(html).not.toContain("fixture");
  const img = await req.get(
    "/card/" + st.links[0].key + "?lang=it&v=" + st.revision,
  );
  expect(img.headers()["content-type"]).toBe("image/png");
  expect((await img.body()).subarray(1, 4).toString()).toBe("PNG");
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
  const ctx = await browser.newContext({ baseURL: origin }),
    guest = await ctx.newPage();
  await guest.goto(share + "?lang=en");
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await guest.getByLabel("Name", { exact: true }).fill("Sample Guest");
  await guest
    .getByLabel("Email", { exact: true })
    .fill("sample@example.invalid");
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(
    guest.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  await guest.reload();
  await guest.getByRole("link", { name: "Manage booking" }).click();
  await expect(guest.getByRole("button", { name: "Reschedule" })).toBeVisible();
  expect(new URL(guest.url()).hash).toBe("");
  await guest.getByRole("button", { name: "Reschedule" }).click();
  await guest.getByRole("button", { name: /Pick earliest time/ }).click();
  await guest.getByRole("button", { name: "Confirm booking" }).click();
  await expect(
    guest.getByRole("button", { name: "Cancel booking" }),
  ).toBeVisible();
  await guest.getByRole("button", { name: "Cancel booking" }).click();
  await guest.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(
    guest.getByRole("heading", { name: "Booking cancelled" }),
  ).toBeVisible();
  await ctx.close();
});
