import { test, expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { defaultLink, type Link } from "../../src/domain/config";

test.use({ locale: "it-IT" });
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
    confirmationEmail: {
      enabled: true,
      body: { en: "A personal message for {{guest.name}}" },
    },
    meeting: {
      method: "custom_url",
      url: "https://room.example.invalid/parity",
      allowGuestOverride: true,
    },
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
  await page.getByLabel("Send a confirmation email for this link").check();
  await page.getByLabel("Customize personal message (EN)").check();
  await page
    .getByRole("textbox", { name: "Personal message", exact: true })
    .fill(config.confirmationEmail!.body!.en!);
  await page.getByLabel("Default meeting method").selectOption("custom_url");
  await page
    .getByLabel("Custom meeting URL", { exact: true })
    .fill("https://room.example.invalid/parity");
  await page
    .getByLabel("Allow guests to provide their own meeting link")
    .check();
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
  const length = page.getByLabel("Meeting length (min)", { exact: true });
  await length.fill("61");
  await button("Invitation").click();
  await button("Save invitation").click();
  await expect(length).toHaveValue("61");
  await expect(length).toHaveAccessibleDescription(
    /whole number between 1 and 60/,
  );
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Check the invitation settings" }),
  ).toBeFocused();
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
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const previewRequests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/invites/")) previewRequests.push(r.url());
  });
  await button("Preview guest experience").click();
  await expect(page.locator(".preview")).toContainText(
    /Save the invitation to see live availability|Salva l’invito per vedere/,
  );
  await expect(page.locator(".preview [data-slot]")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByLabel("Start interval (min)").fill("-1");
  await expect(
    page.getByText("Check the invitation fields to preview this draft."),
  ).toBeVisible();
  await page.getByLabel("Start interval (min)").fill("12");
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(
    page.getByRole("region", { name: /Invitation preview|Anteprima invito/ }),
  ).toBeVisible();
  await button("Mobile preview").click();
  const editorViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 760, height: 850 });
  await expect(page.locator(".preview .invite-panel")).toHaveCSS(
    "display",
    "block",
  );
  expect(
    await page
      .locator(".preview .invite-panel img")
      .evaluate((e) => getComputedStyle(e).width),
  ).toBe("32px");
  const summary = await page.locator(".preview .invite-panel").boundingBox(),
    work = await page.locator(".preview .guest-work").boundingBox();
  expect(work!.y).toBeGreaterThanOrEqual(summary!.y + summary!.height);
  await page.setViewportSize(editorViewport);
  await button("Close guest preview").click();
  expect(previewRequests).toEqual([]);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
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
  const unrelated = crypto.randomUUID();
  file.links.push({ id: unrelated, config: defaultLink() });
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
        scopes: ["links:read", "links:write", "availability:write"],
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
    const data = JSON.parse((r.content as { text: string }[])[0].text);
    expect(r.structuredContent).toEqual(data);
    return data;
  };
  const discovery = await client.listTools();
  expect(
    discovery.tools.find((tool) => tool.name === "update_booking_link")
      ?.description,
  ).toContain("Supplying confirmationEmail replaces the entire email policy");

  const beforeToggle = await call("get_link_preview", {
    id: link.id,
    locale: "en",
  });
  const toggle = await req.post("/api/v1/admin/tools/set_statistics_collection", {
    headers,
    data: {
      id: unrelated,
      enabled: false,
      revision: beforeToggle.revision,
      request: crypto.randomUUID(),
    },
  });
  expect(toggle.status()).toBe(200);
  const remote = await call("get_booking_link", { id: link.id });
  expect(remote.config).toEqual(config);
  const publicKey = new URL(remote.share.en).pathname.split("/")[2];
  const invitation = await (
    await req.get("/api/v1/invites/" + publicKey)
  ).json();
  expect(invitation.confirmationEmail).toBeUndefined();
  expect(JSON.stringify(invitation)).not.toContain("A personal message");
  expect(invitation.meeting).toEqual({
    method: "custom_url",
    allowGuestOverride: true,
  });
  expect(JSON.stringify(invitation)).not.toContain("room.example.invalid");
  expect(
    await (await req.get(new URL(remote.share.en).pathname)).text(),
  ).not.toContain("room.example.invalid");
  const publishedCards = new Map<string, Buffer>();
  for (const locale of ["en", "it"]) {
    const preview = await call("get_link_preview", { id: link.id, locale });
    expect(preview.revision).toBeGreaterThan(beforeToggle.revision);
    const url = new URL(
      "/card/" + new URL(preview.url).pathname.split("/")[2],
      origin,
    );
    url.searchParams.set("lang", locale);
    url.searchParams.set("v", String(preview.revision));
    const publicImage = await req.get(url.href);
    expect(publicImage.headers()["content-type"]).toBe("image/png");
    const png = await publicImage.body();
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(preview.asset.url).toEqual(
      "data:image/png;base64," + png.toString("base64"),
    );
    expect(preview.asset.alt).toBe(config.text[locale as "en" | "it"].imageAlt);
    publishedCards.set(locale, png);
  }
  expect(publishedCards.get("en")).not.toEqual(publishedCards.get("it"));
  const changed: Link = {
    ...config,
    preview: false,
    slug: null,
    duration: 58,
    text: { ...config.text, it: { ...config.text.it, image: null } },
    schedule: { ...config.schedule, weekly: null },
  };
  const update = {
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
  };
  const changedResult = await call("update_booking_link", update);
  expect(await call("update_booking_link", update)).toEqual(changedResult);
  const duplicateResult = await call("duplicate_booking_link", {
    id: link.id,
    revision: changedResult.revision,
    request: crypto.randomUUID(),
  });
  expect(duplicateResult.data.config.confirmationEmail).toEqual({
    ...config.confirmationEmail,
    enabled: false,
  });
  const otherId = duplicateResult.data.id;
  const generic = await call("get_link_preview", { id: otherId, locale: "it" });
  expect(generic.asset.url).toBe(origin + "/project.png");
  expect(generic.metadata.title).toBe("Overlap");
  const previewRequest = crypto.randomUUID();
  const personalized = await call("update_booking_link", {
    id: otherId,
    revision: duplicateResult.revision,
    request: previewRequest,
    patch: {
      preview: true,
      duration: config.duration,
      text: { it: { image: "horizon" } },
    },
  });
  const draft = await call("get_link_preview", { id: otherId, locale: "it" });
  expect(draft.metadata.title).toBe(config.text.it.socialTitle);
  expect(draft.asset).toMatchObject({
    width: 600,
    height: 315,
    mimeType: "image/png",
    alt: config.text.it.imageAlt,
  });
  expect(draft.asset.url).toBe(
    "data:image/png;base64," + publishedCards.get("it")!.toString("base64"),
  );
  const hidden = await req.get(
    "/card/" +
      new URL(draft.url).pathname.split("/")[2] +
      "?lang=it&v=" +
      draft.revision,
    { maxRedirects: 0 },
  );
  expect(hidden.headers().location).toBe(origin + "/project.png");
  const secondUpdate = {
    ...update,
    id: otherId,
    revision: personalized.revision,
    request: crypto.randomUUID(),
    patch: {
      meeting: { method: "google_meet" },
      duration: 42,
      text: { en: { title: "Second invitation" } },
    },
  };
  const second = await call("update_booking_link", secondUpdate);
  expect(second.data.config.meeting).toEqual({
    method: "google_meet",
    allowGuestOverride: true,
  });
  const audit = (await (
    await req.get("/api/v1/admin/activity?action=edit_link&actor=" + token.id)
  ).json()) as { resource: string; correlation: string }[];
  expect(audit.map((r) => [r.resource, r.correlation])).toEqual([
    [otherId, secondUpdate.request],
    [otherId, previewRequest],
    [link.id, update.request],
  ]);
  let revision = second.revision;
  const override = { from: "2027-10-12", through: "2027-10-12", windows: [] };
  const expected: [string, string, string][] = [];
  for (const [tool, action, id, fields] of [
    [
      "set_availability_override",
      "set_availability_override",
      link.id,
      { override },
    ],
    [
      "set_availability_override",
      "set_availability_override",
      otherId,
      { override },
    ],
    [
      "set_availability_override",
      "set_availability_override",
      undefined,
      { override },
    ],
    [
      "remove_availability_override",
      "remove_availability_override",
      link.id,
      { override },
    ],
    [
      "update_availability_policy",
      "policy",
      otherId,
      { schedule: config.schedule },
    ],
    [
      "remove_availability_override",
      "remove_availability_override",
      undefined,
      { override },
    ],
  ] as const) {
    const request = crypto.randomUUID();
    const args = { revision, request, ...(id ? { id } : {}), ...fields };
    const result = await call(tool, args);
    expect(await call(tool, args)).toEqual(result);
    revision = result.revision;
    expected.unshift([action, id ?? "configuration", request]);
  }
  const policyAudit = (await (
    await req.get("/api/v1/admin/activity?actor=" + token.id)
  ).json()) as { action: string; resource: string; correlation: string }[];
  expect(
    policyAudit
      .filter((row) => expected.some(([action]) => action === row.action))
      .map((row) => [row.action, row.resource, row.correlation]),
  ).toEqual(expected);
  const current = await call("get_booking_link", { id: otherId });
  const toggled = await call("update_booking_link", {
    id: otherId,
    revision: current.revision,
    request: crypto.randomUUID(),
    patch: {
      confirmationEmail: { ...current.config.confirmationEmail, enabled: true },
    },
  });
  expect(toggled.data.config.confirmationEmail).toEqual({
    ...config.confirmationEmail,
    enabled: true,
  });
  const cleared = await call("update_booking_link", {
    id: otherId,
    revision: toggled.revision,
    request: crypto.randomUUID(),
    patch: { confirmationEmail: { enabled: false } },
  });
  expect(cleared.data.config.confirmationEmail).toEqual({ enabled: false });
  await client.close();
  await page.reload();
  await button("Links").click();
  await page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: config.text.en.title }) })
    .getByRole("button", { name: "Edit" })
    .click();
  await expect(page.getByLabel("Optional URL label")).toHaveValue("");
  previewRequests.length = 0;
  await button("Preview meeting choices").click();
  await expect(page.locator(".preview").getByRole("checkbox")).toBeVisible();
  await page.locator(".preview").getByRole("checkbox").check();
  await expect(page.locator(".preview input[inputmode=url]")).toBeVisible();
  await button("Close meeting preview").click();
  expect(previewRequests).toEqual([]);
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

test("an interrupted encrypted backup resumes in the same browser across sign-in and quota recovery", async ({
  page,
}) => {
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  let starts = 0,
    quotaAvailable = false,
    ends = 0;
  const pages: number[] = [];
  await page.route("**/api/v1/admin/archive/*", (r) => {
    const action = new URL(r.request().url()).pathname.split("/").pop(),
      body = r.request().postDataJSON();
    if (action === "export-start") {
      starts++;
      return r.fulfill({ json: { manifest: "encrypted-manifest", pages: 3 } });
    }
    expect(body.manifest).toBe("encrypted-manifest");
    if (action === "export-end") {
      ends++;
      return r.fulfill({ json: { complete: true } });
    }
    expect(action).toBe("export-page");
    pages.push(body.page);
    if (body.page === 1 && !quotaAvailable)
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    return r.fulfill({ json: { envelope: "encrypted-page-" + body.page } });
  });
  const button = page.getByRole("button", {
    name: "Download encrypted backup",
  });
  await button.click();
  await expect(page.getByText(/Resume the download/)).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.reload();
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page
    .getByRole("button", { name: "Configuration", exact: true })
    .click();
  quotaAvailable = true;
  const file = page.waitForEvent("download");
  await button.click();
  const stream = await (await file).createReadStream();
  const chunks = [];
  for await (const chunk of stream!) chunks.push(chunk);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({
    version: 2,
    manifest: "encrypted-manifest",
    chunks: ["encrypted-page-0", "encrypted-page-1", "encrypted-page-2"],
  });
  await expect(page.getByText("Backup downloaded.")).toBeVisible();
  expect(starts).toBe(1);
  expect(ends).toBe(1);
  expect(pages).toEqual([0, 1, 1, 2]);
});

test("activity filters supersede pending pages and recovery reaches a booking outside the overview", async ({
  page,
}) => {
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  let unblock!: () => void;
  const waiting = new Promise<void>((r) => (unblock = r));
  const seen: string[] = [];
  let failOnce = true;
  const row = (action: string, n: number) => ({
    id: n,
    at: 1,
    actor: "owner",
    action,
    outcome: "success",
    resource: "fixture",
  });
  await page.route("**/api/v1/admin/activity?*", async (r) => {
    const q = new URL(r.request().url()).searchParams;
    const action = q.get("action") ?? "",
      offset = q.get("offset");
    seen.push(action + "/" + offset);
    if (action === "old") await waiting;
    if (action === "new" && failOnce) {
      failOnce = false;
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    }
    return r.fulfill({
      json: action
        ? [row(action, 1)]
        : Array.from({ length: 40 }, (_, i) => row("history", i)),
    });
  });
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect.poll(() => seen).toContain("/40");
  await page.getByLabel("Action", { exact: true }).fill("old");
  await expect.poll(() => seen).toContain("old/0");
  await page.getByLabel("Action", { exact: true }).fill("new");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText(/new · success/)).toBeVisible();
  unblock();
  await expect(page.getByText(/old · success/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  let verified = "";
  await page.route("**/api/v1/admin/tools/list_bookings", (r) =>
    r.fulfill({
      json: [
        {
          id: "sample",
          start: Date.now(),
          state: "needs_review",
          duration: 30,
          presentation: { title: "Historical operation" },
          guest: {},
          destination: "fixture",
          operation: { id: "operation-31", phase: "review", kind: "move" },
        },
      ],
    }),
  );
  await page.route("**/api/v1/admin/reconcile", (r) => {
    verified = r.request().postDataJSON().id;
    return r.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: "Bookings", exact: true }).click();
  await page.getByRole("button", { name: /Historical operation/ }).click();
  await page
    .locator("article")
    .getByRole("button", { name: "Verify provider state" })
    .click();
  await expect.poll(() => verified).toBe("operation-31");
});

test("older grants can be revoked and issuance preserves the one-time token after a failed state refresh", async ({
  page,
}) => {
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  let granted = false,
    revoked = false,
    failList = true;
  const tokens = Array.from({ length: 106 }, (_, i) => ({
    id: "grant-" + (106 - i),
    position: 106 - i,
    name: i === 105 ? "Earlier active grant" : "Retired grant",
    scopes: '["links:read"]',
    expires: Date.UTC(2028, 0, 1),
    revoked: i === 105 ? 0 : 1,
    used: null,
  }));
  await page.route("**/api/v1/admin/tokens?*", (r) => {
    const before = Number(
      new URL(r.request().url()).searchParams.get("before") || 1e9,
    );
    if (failList) {
      failList = false;
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    }
    return r.fulfill({
      json: tokens.filter((t) => t.position < before).slice(0, 21),
    });
  });
  await page.route("**/api/v1/admin/revoke", (r) => {
    expect(r.request().postDataJSON().id).toBe("grant-1");
    revoked = true;
    tokens.at(-1)!.revoked = 1;
    return r.fulfill({ json: { ok: true } });
  });
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Agent access", exact: true }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  for (let i = 0; i < 5; i++)
    await page.getByRole("button", { name: "Next", exact: true }).click();
  const older = page.locator("article").filter({
    has: page.getByRole("heading", { name: "Earlier active grant" }),
  });
  await older.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect.poll(() => revoked).toBe(true);
  await page.route("**/api/v1/admin/token", (r) => {
    granted = true;
    return r.fulfill({
      json: { id: "grant-new", secret: "synthetic-one-time-value" },
    });
  });
  await page.route("**/api/v1/admin/state", (r) =>
    granted
      ? r.fulfill({ status: 503, json: { error: "unavailable" } })
      : r.fallback(),
  );
  await page.getByLabel("Token name").fill("Read links");
  await page
    .getByRole("checkbox", { name: /View invitation settings and share links/ })
    .check();
  await page.getByRole("button", { name: "Issue token" }).click();
  await expect(page.getByLabel("Copy this token now")).toHaveValue(
    "synthetic-one-time-value",
  );
  await expect(
    page.getByText(/Could not refresh the Control Center/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Hide token" }).click();
  await expect(page.getByLabel("Copy this token now")).toHaveCount(0);
});
