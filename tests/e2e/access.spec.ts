import { test, expect, type Route, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { scopes, type Scope } from "../../src/domain/scopes";
const origin = `http://127.0.0.1:${Number(process.env.OVERLAP_TEST_PORT_BASE || 8791)}`;
test("owner bootstrap, CSRF, all independent token scopes, rotation and revocation", async ({
  request,
  playwright,
}) => {
  expect((await request.get("/api/v1/admin/export")).status()).toBe(401);
  const login = await request.post("/api/v1/login", {
    headers: { Origin: origin },
    data: { password: process.env.OVERLAP_TEST_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const csrf = (await login.json()).csrf,
    headers = { Origin: origin, "X-CSRF": csrf };
  const issue = (scope: string, replace?: string) =>
    request.post("/api/v1/admin/token", {
      headers,
      data: { name: "Test grant", days: 1, scopes: [scope], replace },
    });
  expect(
    (
      await request.post("/api/v1/admin/token", {
        headers: { Origin: origin },
        data: {},
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post("/api/v1/admin/token", {
        headers: { ...headers, Origin: "https://example.invalid" },
        data: {},
      })
    ).status(),
  ).toBe(403);
  const role: Record<Scope, string> = {
    "statistics:read": "get_link_statistics",
    "links:read": "get_booking_link",
    "links:write": "update_booking_link",
    "availability:read": "get_availability",
    "availability:write": "set_booking_pause",
    "bookings:read": "get_booking",
    "bookings:cancel": "get_cancellation_status",
    "integrations:read": "get_integration_health",
    "calendars:read": "list_calendar_connections",
    "calendars:write": "update_calendar_selection",
    "settings:read": "get_host_settings",
    "settings:write": "update_host_settings",
    "focus:read": "get_focus_block",
    "focus:write": "create_focus_block",
  };
  for (const scope of scopes) {
    const res = await issue(scope);
    expect(res.status()).toBe(200);
    const token = await res.json();
    const client = new Client({ name: "scope-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
        requestInit: { headers: { Authorization: "Bearer " + token.secret } },
      }),
    );
    expect(client.getServerVersion()).toEqual({
      name: "overlap",
      version: "0.0.0-local",
    });
    const descriptors = (await client.listTools()).tools;
    const names = descriptors.map((t) => t.name);
    const hints = Object.fromEntries(
      descriptors.map((tool) => [tool.name, tool.annotations]),
    );
    const expectedHints = {
      "links:read": ["list_booking_links", true, false, true, false],
      "links:write": ["create_booking_link", false, false, false, false],
      "bookings:cancel": ["cancel_booking", false, true, false, true],
      "integrations:read": ["get_integration_health", false, true, false, true],
      "availability:read": ["get_availability", false, true, false, true],
    } as const;
    const expected = expectedHints[scope as keyof typeof expectedHints];
    if (expected)
      expect(hints[expected[0]]).toMatchObject({
        readOnlyHint: expected[1],
        destructiveHint: expected[2],
        idempotentHint: expected[3],
        openWorldHint: expected[4],
      });
    expect(descriptors.every((d) => d.outputSchema?.type === "object")).toBe(
      true,
    );
    if (scope === "statistics:read") {
      const result = await client.callTool({
        name: "get_link_statistics",
        arguments: { period: "7" },
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        measured: false,
        links: [],
      });
    }
    if (scope === "integrations:read") {
      const result = await client.callTool({
        name: "get_integration_health",
        arguments: {},
      });
      const original = JSON.parse(
        (result.content as { text: string }[])[0].text,
      );
      expect(Array.isArray(original)).toBe(true);
      expect(result.structuredContent).toEqual({ items: original });
    }
    expect(names).toContain(role[scope]);
    for (const [different, tool] of Object.entries(role))
      if (different !== scope) expect(names).not.toContain(tool);
    expect(
      (
        await client.callTool({
          name:
            scope === "settings:read" ? "list_bookings" : "get_host_settings",
          arguments: {},
        })
      ).isError,
    ).toBe(true);
    if (scope === "links:read") {
      await client.callTool({ name: "get_host_settings", arguments: {} });
      const audit = await (
        await request.get(
          "/api/v1/admin/activity?outcome=denied&actor=" + token.id,
        )
      ).json();
      expect(
        audit.filter((r: { action: string }) => r.action === "settings:read"),
      ).toHaveLength(1);
    }
    if (scope === "bookings:cancel")
      expect(
        (
          await client.callTool({
            name: "get_cancellation_status",
            arguments: { request: crypto.randomUUID() },
          })
        ).isError,
      ).toBe(true);
    if (scope === "links:read") {
      const http = await request.post("/mcp", {
        headers: {
          Authorization: "Bearer " + token.secret,
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-06-18",
        },
        data: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "list_booking_links",
            arguments: { offset: 0, limit: 1 },
          },
        },
      });
      expect(http.status()).toBe(200);
      expect(http.headers()["cache-control"]).toBe("no-store");
      expect(http.headers()["content-type"]).toContain("application/json");
      expect((await http.json()).result.isError).toBeFalsy();
      const rotated = await issue(scope, token.id);
      expect(rotated.status()).toBe(200);
      const replacement = await rotated.json();
      expect((await issue(scope, token.id)).status()).toBe(404);
      const second = await (await issue(scope)).json();
      const other = await (await issue(scope, second.id)).json();
      const activity = (await (
        await request.get("/api/v1/admin/activity?actor=owner")
      ).json()) as { action: string; resource: string; correlation: string }[];
      expect(
        activity
          .filter((row) => row.correlation === replacement.id)
          .map((row) => [row.action, row.resource]),
      ).toEqual([
        ["rotate_token", replacement.id],
        ["revoke_token", token.id],
      ]);
      expect(
        activity
          .filter((row) => row.correlation === other.id)
          .map((row) => [row.action, row.resource]),
      ).toEqual([
        ["rotate_token", other.id],
        ["revoke_token", second.id],
      ]);
      expect(JSON.stringify(activity)).not.toContain(replacement.secret);
      expect(JSON.stringify(activity)).not.toContain(token.secret);
    } else
      expect(
        (
          await request.post("/api/v1/admin/revoke", {
            headers,
            data: { id: token.id },
          })
        ).status(),
      ).toBe(200);
    await expect(client.listTools()).rejects.toThrow();
    await expect(
      client.callTool({ name: role[scope], arguments: {} }),
    ).rejects.toThrow();
    await client.close();
  }
  const fresh = await playwright.request.newContext({ baseURL: origin });
  expect((await fresh.get("/api/v1/status")).status()).toBe(401);
  expect((await fresh.get("/api/v1/manage/status")).status()).toBe(401);
  expect((await fresh.get("/manage")).status()).toBe(200);
  expect((await fresh.get("/api/v1/manage/mutate")).status()).toBe(401);
  expect(
    (await fresh.get("/api/v1/admin/state")).headers()["cache-control"],
  ).toBe("no-store");
  await fresh.dispose();
  await request.post("/api/v1/admin/logout", { headers, data: {} });
  expect((await request.get("/api/v1/admin/state")).status()).toBe(401);
});

test("owner form uses the input value and rotation invalidates existing sessions", async ({
  browser,
}) => {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const { randomBytes, scryptSync } = await import("node:crypto");
  const { readFile, mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "overlap-owner-login-"));
  const oldPassword = " " + randomBytes(18).toString("base64url") + "é ";
  const newPassword = " " + randomBytes(18).toString("base64url") + "à ";
  const verifier = (password: string) => {
    const salt = randomBytes(16);
    return [
      "scrypt1",
      salt.toString("base64url"),
      scryptSync(password, salt, 32, {
        N: 32768,
        r: 8,
        p: 3,
        maxmem: 67108864,
      }).toString("base64url"),
    ].join(".");
  };
  const worker = await readFile(".build/worker.js", "utf8");
  const options = (key: string) =>
    convertV4MiniflareOptions({
      name: "owner-form",
      host: "127.0.0.1",
      port: 0,
      cf: {},
      modules: true,
      script: worker,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      durableObjectsPersist: dir,
      durableObjects: { HOST: { className: "HostObject", useSQLite: true } },
      bindings: {
        PUBLIC_ORIGIN: origin,
        OWNER_VERIFIER: key,
        CAPABILITY_KEY: "s".repeat(43),
        CREDENTIAL_KEY: "s".repeat(43),
        LOCAL_FIXTURES: "true",
      },
    });
  const mf = new Miniflare(options(verifier(oldPassword)));
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  let address = "192.0.2.1";
  async function newPage() {
    const context = await browser.newContext({
      baseURL: origin,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    contexts.push(context);
    await context.route("**/api/v1/**", async (route) => {
      const request = route.request();
      if (new URL(request.url()).pathname === "/api/v1/version")
        return route.fulfill({ json: { version: null } });
      const headers = await request.allHeaders();
      headers["cf-connecting-ip"] = address;
      const response = await mf.dispatchFetch(request.url(), {
        method: request.method(),
        headers,
        ...(request.postDataBuffer()
          ? { body: request.postDataBuffer()! }
          : {}),
      });
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const page = await context.newPage();
    await page.goto("/admin");
    return page;
  }
  async function submit(page: Awaited<ReturnType<typeof newPage>>) {
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/v1/login"),
    );
    await page.getByRole("button", { name: "Sign in" }).click();
    return (await response).status();
  }
  try {
    const typed = await newPage();
    await typed.getByLabel("Owner password").pressSequentially(oldPassword);
    expect(await submit(typed)).toBe(200);
    await expect(typed.getByRole("button", { name: "Sign out" })).toBeVisible();

    const pasted = await newPage();
    await pasted.evaluate(
      (value) => navigator.clipboard.writeText(value),
      oldPassword,
    );
    await pasted.getByLabel("Owner password").focus();
    await pasted.keyboard.press(
      process.platform === "darwin" ? "Meta+V" : "Control+V",
    );
    expect(await submit(pasted)).toBe(200);

    const filled = await newPage();
    await filled
      .getByLabel("Owner password")
      .evaluate((input: HTMLInputElement, value) => {
        input.value = value;
      }, oldPassword);
    expect(await submit(filled)).toBe(200);

    const invalid = await newPage();
    await invalid
      .getByLabel("Owner password")
      .fill("invalid synthetic password");
    expect(await submit(invalid)).toBe(401);
    await expect(
      invalid.getByText("Password not accepted. Try again."),
    ).toBeVisible();

    await mf.setOptions(options(verifier(newPassword)));
    address = "192.0.2.2";
    expect(
      await typed.evaluate(
        async () => (await fetch("/api/v1/admin/state")).status,
      ),
    ).toBe(401);
    const rotated = await newPage();
    await rotated.getByLabel("Owner password").fill(oldPassword);
    expect(await submit(rotated)).toBe(401);
    await rotated.getByLabel("Owner password").fill(newPassword);
    expect(await submit(rotated)).toBe(200);
    await expect(
      rotated.getByRole("button", { name: "Sign out" }),
    ).toBeVisible();
  } finally {
    for (const context of contexts) await context.close();
    await mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("owner sign-in reports throttling and connection failures", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/admin");
  const field = page.getByLabel("Owner password");
  const password = "synthetic input";
  await field.fill(password);
  const responses = [
    {
      status: 429,
      headers: { "Retry-After": "42" },
      notice: "Too many sign-in attempts. Try again in 42 seconds.",
    },
    {
      status: 429,
      notice: "Too many sign-in attempts. Wait a moment and try again.",
    },
    {
      status: 503,
      notice: "Sign-in service unavailable. Try again later.",
    },
    {
      status: 0,
      notice:
        "Could not complete sign-in. Check your connection and try again.",
    },
  ];
  for (const { status, headers, notice } of responses) {
    await page.route(
      "**/api/v1/login",
      (route) =>
        status ? route.fulfill({ status, headers, body: "" }) : route.abort(),
      { times: 1 },
    );
    await field.press("Enter");
    await expect(page.getByRole("status")).toHaveText(notice);
    await expect(field).toHaveValue(password);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  }
});

async function holdNextStateRead(page: Page) {
  let capture!: (route: Route) => void;
  const held = new Promise<Route>((resolve) => {
    capture = resolve;
  });
  await page.route("**/api/v1/admin/state", capture, { times: 1 });
  return { held };
}

for (const expired of [false, true]) {
  test(
    "retry loading the Control Center " +
      (expired
        ? "returns to sign-in for a missing session"
        : "uses the authenticated session"),
    async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await page.emulateMedia({
        colorScheme: expired ? "dark" : "light",
        reducedMotion: "reduce",
      });
      const initial = page.waitForResponse((r) =>
        r.url().endsWith("/api/v1/admin/state"),
      );
      await page.goto("/admin");
      expect((await initial).status()).toBe(401);
      let posts = 0;
      page.on("request", (r) => {
        if (r.url().endsWith("/api/v1/login")) posts++;
      });
      await page.route(
        "**/api/v1/admin/state",
        (route) =>
          route.fulfill({
            status: 503,
            json: { error: "temporarily_unavailable" },
          }),
        { times: 1 },
      );
      const field = page.getByLabel("Owner password");
      await field.fill(process.env.OVERLAP_TEST_PASSWORD!);
      await field.press("Enter");
      await expect(page.getByRole("status")).toHaveText(
        "Signed in, but the Control Center could not load.",
      );
      await expect(field).toHaveCount(0);
      const retry = page.getByRole("button", {
        name: "Retry loading Control Center",
      });
      await expect(retry).toBeFocused();
      const delayed = await holdNextStateRead(page);
      await page.keyboard.press("Enter");
      const held = await delayed.held;
      await expect(page.getByRole("status")).toHaveText(
        "Loading Control Center…",
      );
      await expect(retry).toBeDisabled();
      await held.fulfill({ status: 503, body: "" });
      await expect(page.getByRole("status")).toHaveText(
        "Signed in, but the Control Center could not load.",
      );
      await expect(retry).toBeFocused();
      if (expired)
        await page.route(
          "**/api/v1/admin/state",
          (route) => route.fulfill({ status: 401, body: "" }),
          { times: 1 },
        );
      await page.keyboard.press("Enter");
      if (expired) {
        await expect(page.getByRole("status")).toHaveText(
          "Your sign-in session is unavailable. Sign in again.",
        );
        await expect(field).toHaveValue("");
      } else {
        await expect(
          page.getByRole("button", { name: "Sign out" }),
        ).toBeVisible();
      }
      expect(posts).toBe(1);
    },
  );
}

test("an outstanding initial state read cannot replace the login throttle notice", async ({
  page,
}) => {
  const delayed = await holdNextStateRead(page);
  await page.route("**/api/v1/login", (route) =>
    route.fulfill({ status: 429, headers: { "Retry-After": "9" }, body: "" }),
  );
  await page.goto("/admin");
  const held = await delayed.held;
  const notice = page.getByRole("status");
  await expect(notice).toBeAttached();
  await expect(notice).toHaveText("");
  const field = page.getByLabel("Owner password");
  await field.fill("synthetic input");
  await field.press("Enter");
  await expect(notice).toHaveText(
    "Too many sign-in attempts. Try again in 9 seconds.",
  );
  const late = page.waitForResponse(
    (response) => response.request() === held.request(),
  );
  await held.fulfill({ status: 503, body: "" });
  await (await late).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(notice).toHaveText(
    "Too many sign-in attempts. Try again in 9 seconds.",
  );
});
