import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { catalog } from "../src/mcp/tools";
import { mcp } from "../src/mcp/transport";
import { scopes, type Scope } from "../src/domain/scopes";
import { Connections } from "../src/runtime/connections";
import { fixture } from "./support";
import { random } from "../src/runtime/security";

test("documented delegated inventory matches scoped discovery for supported protocols", async () => {
  const { db, ledger } = fixture();
  const connections = new Connections(db, {
    PUBLIC_ORIGIN: ledger.origin,
    CREDENTIAL_KEY: random(),
    CAPABILITY_KEY: ledger.key,
  });
  const actor = {
    id: "synthetic-delegate",
    allow: (_scope: Scope) => {},
    canReadLinks: () => false,
  };
  const tools = catalog(db, connections, ledger, actor, ledger.origin);
  const rows: string[] = [];
  for (const scope of scopes) {
    for (const protocol of ["2024-11-05", "2025-06-18"]) {
      const response = await mcp(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": protocol,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
        tools,
        [scope],
        "test",
      );
      assert.equal(response.status, 200);
      const result = (await response.json()) as {
        result: {
          tools: {
            name: string;
            description: string;
            annotations: {
              readOnlyHint: boolean;
              destructiveHint: boolean;
              idempotentHint: boolean;
              openWorldHint: boolean;
            };
          }[];
        };
      };
      const discovered = result.result.tools;
      assert.deepEqual(
        discovered.map((t) => t.name).sort(),
        Object.entries(tools)
          .filter(
            ([, tool]) =>
              tool.scope === scope || tool.alternativeScopes?.includes(scope),
          )
          .map(([name]) => name)
          .sort(),
      );
      if (protocol === "2025-06-18")
        for (const tool of discovered) {
          const a = tool.annotations;
          assert.equal(typeof a.readOnlyHint, "boolean");
          assert.equal(typeof a.destructiveHint, "boolean");
          assert.equal(typeof a.idempotentHint, "boolean");
          assert.equal(typeof a.openWorldHint, "boolean");
          rows.push(
            `- \`${tool.name}\` (\`${scope}\`): ${tool.description} Hints: ${a.readOnlyHint ? "read" : "write"}; ${a.destructiveHint ? "destructive" : "non-destructive"}; ${a.idempotentHint ? "idempotent" : "not inherently idempotent"}; ${a.openWorldHint ? "external" : "local"}.`,
          );
        }
      if (protocol === "2024-11-05")
        for (const tool of discovered)
          assert.deepEqual(tool.annotations, tools[tool.name].annotations);
    }
  }
  const doc = readFileSync("docs/mcp.md", "utf8");
  const table = doc
    .split("<!-- mcp-inventory:start -->")[1]
    .split("<!-- mcp-inventory:end -->")[0];
  const documented = table
    .trim()
    .split("\n")
    .map((row) => row.trim())
    .sort();
  assert.deepEqual(documented, rows.sort());
  assert.deepEqual(tools.list_booking_links.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.deepEqual(tools.create_booking_link.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  });
  assert.deepEqual(tools.cancel_booking.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  });
  assert.deepEqual(tools.get_integration_health.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  });
});
