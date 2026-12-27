import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { catalog, Scope } from "./tools";
import { bounded, Fault } from "../runtime/security";
export async function mcp(
  request: Request,
  tools: ReturnType<typeof catalog>,
  allowed: Scope[],
  version: string,
) {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const body = await bounded(request, 65536);
  const structured =
    (request.headers.get("MCP-Protocol-Version") ?? "") >= "2025-06-18";
  const server = new Server(
    { name: "overlap", version },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(tools)
      .filter(([, t]) =>
        [t.scope, ...(t.alternativeScopes ?? [])].some((scope) =>
          allowed.includes(scope),
        ),
      )
      .map(([name, t]) => ({
        name,
        description: t.description,
        annotations: t.annotations,
        ...(structured
          ? {
              outputSchema: {
                type: "object" as const,
                additionalProperties: true,
              },
            }
          : {}),
        inputSchema: z.toJSONSchema(t.schema, {
          io: "input",
          unrepresentable: "any",
        }) as { type: "object" },
      })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const t = tools[params.name];
      if (!t) throw new Fault("forbidden", 403);
      const data = await t.call(params.arguments ?? {});
      const result = Array.isArray(data) ? { items: data } : data;
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
        ...(structured
          ? { structuredContent: result as Record<string, unknown> }
          : {}),
      };
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: e instanceof Fault ? e.code : "invalid_request",
          },
        ],
      };
    }
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(
      new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body,
      }),
    );
  } finally {
    await server.close();
  }
}
