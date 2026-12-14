import { test, expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { scopes, type Scope } from "../../src/domain/scopes";
const origin = "http://127.0.0.1:8791";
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
    expect(descriptors.every((d) => d.outputSchema?.type === "object")).toBe(
      true,
    );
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
