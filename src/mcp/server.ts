/**
 * The Model Context Protocol server, built on the official
 * `@modelcontextprotocol/sdk`.
 *
 * The SDK owns the protocol: the handshake, version negotiation, `ping`,
 * method routing, and `-32601` for an unknown method. Portal adds its tools
 * (see `tools.ts`) and two protocol details the SDK leaves to the server:
 *
 * - an unknown tool name is `-32602` (Invalid params), as the MCP
 *   specification lists it, rather than a tool result;
 * - a `tools/call` request without a tool name is also `-32602`. The SDK's
 *   low-level server validates the request itself when the handler is
 *   registered with a permissive schema, so that is how it is registered.
 *
 * Nothing but JSON-RPC is ever written to stdout.
 */
import type { Readable, Writable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";
import { VERSION } from "../version.js";
import { instructions, runTool, toolDefinitions, type ToolContext } from "./tools.js";
import { LineTransport } from "./transport.js";

/** `tools/call`, accepted as-is so the SDK's own validation can answer `-32602`. */
const ToolsCallRequest = z.object({ method: z.literal("tools/call"), params: z.unknown() });

// The low-level `Server` is deliberate: the high-level `McpServer` answers an
// unknown tool with a tool result, where the specification requires -32602.

/** Build an MCP server over a tool context. */
// eslint-disable-next-line @typescript-eslint/no-deprecated
export function createServer(context: ToolContext): Server {
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const server = new Server(
    { name: "portal", version: VERSION },
    { capabilities: { tools: { listChanged: false } }, instructions: instructions(context) },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolDefinitions(context) }));
  server.setRequestHandler(ToolsCallRequest, async (request) => {
    // By here the SDK has checked the request against `CallToolRequestSchema`.
    const params = request.params as { name: string; arguments?: unknown };
    const result = await runTool(context, params.name, params.arguments);
    if (result === undefined) throw new McpError(ErrorCode.InvalidParams, `unknown tool ${params.name}`);
    return result;
  });
  return server;
}

/**
 * Serve MCP on a pair of streams (stdin and stdout by default) until the input
 * closes.
 */
export async function serve(context: ToolContext, input?: Readable, output?: Writable): Promise<void> {
  const server = createServer(context);
  const transport = new LineTransport(input, output);
  const closed = new Promise<void>((resolve) => {
    server.onclose = resolve;
  });
  // Report transport errors on stderr; stdout belongs to the protocol.
  server.onerror = (error) => {
    process.stderr.write(`portal mcp: ${error.message}\n`);
  };
  await server.connect(transport);
  await closed;
}
