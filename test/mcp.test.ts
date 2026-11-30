import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountClient } from "../src/account/client.js";
import { CatalogClient } from "../src/capabilities.js";
import * as catalog from "../src/catalog/index.js";
import { confine, toolDefinitions, type ToolContext } from "../src/mcp/tools.js";
import { envelopeIsValid } from "../src/mcp/transport.js";
import { VERSION } from "../src/version.js";
import { FakeServer, json } from "./support/fake-server.js";
import { McpHarness } from "./support/mcp-client.js";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

let fake: FakeServer;
let harness: McpHarness | undefined;

beforeEach(async () => {
  fake = await FakeServer.start();
});
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  await fake.close();
});

function start(overrides: Partial<ToolContext> = {}, credential = true): McpHarness {
  harness = new McpHarness({
    catalog: new CatalogClient({ baseUrl: fake.url, ...(credential ? { apiKey: "key" } : {}) }),
    accountTools: false,
    allowPayments: false,
    ...overrides,
  });
  return harness;
}

describe("the handshake", () => {
  it("announces the protocol, the server, and the catalog size", async () => {
    const response = await start().initialize();
    expect(response.result).toMatchObject({
      protocolVersion: "2025-06-18",
      serverInfo: { name: "portal", version: VERSION },
      capabilities: { tools: {} },
    });
    expect(String(response.result?.instructions)).toContain(catalog.size().toString());
  });

  it("answers ping and ignores notifications", async () => {
    const server = start();
    await server.initialize();
    const before = server.lines.length;
    server.notify("notifications/initialized");
    expect((await server.request("ping")).result).toEqual({});
    expect(server.lines.length).toBe(before + 1);
  });
});

describe("JSON-RPC framing", () => {
  it("answers a line that is not JSON with -32700 and a null id, then keeps serving", async () => {
    const server = start();
    expect((await server.raw("{not json", null)).error?.code).toBe(PARSE_ERROR);
    expect((await server.request("ping")).result).toEqual({});
  });

  it.each([
    ["a wrong jsonrpc version", { jsonrpc: "1.0", id: "a", method: "ping" }, "a"],
    ["a missing jsonrpc version", { id: "b", method: "ping" }, "b"],
    ["a request without a method", { jsonrpc: "2.0", id: "c" }, "c"],
    ["an explicit null id", { jsonrpc: "2.0", id: null, method: "ping" }, null],
    ["a boolean id", { jsonrpc: "2.0", id: true, method: "ping" }, null],
    ["an object id", { jsonrpc: "2.0", id: {}, method: "ping" }, null],
    ["a batch array", [{ jsonrpc: "2.0", id: 1, method: "ping" }], null],
  ])("answers %s with -32600", async (_name, message, id) => {
    const response = await start().raw(JSON.stringify(message), id);
    expect(response.error?.code).toBe(INVALID_REQUEST);
  });

  it("accepts string ids, lines split across chunks, several lines in one chunk, and blank lines", async () => {
    const server = start();
    const first = JSON.stringify({ jsonrpc: "2.0", id: "s-1", method: "ping" });
    const second = JSON.stringify({ jsonrpc: "2.0", id: "s-2", method: "ping" });
    const responses = Promise.all([server.waitFor("s-1"), server.waitFor("s-2")]);
    server.write(first.slice(0, 10));
    server.write(`${first.slice(10)}\r\n\n${second}\n`);
    expect((await responses).map((response) => response.result)).toEqual([{}, {}]);
  });

  it("validates envelopes", () => {
    expect(envelopeIsValid({ jsonrpc: "2.0", method: "x" })).toBe(true);
    expect(envelopeIsValid({ jsonrpc: "2.0", id: 1.5, method: "x" })).toBe(false);
    expect(envelopeIsValid("x")).toBe(false);
  });

  it("answers an unknown method with -32601", async () => {
    const server = start();
    await server.initialize();
    expect((await server.request("no/such/method", {})).error?.code).toBe(METHOD_NOT_FOUND);
  });
});

describe("tools/list", () => {
  it("advertises exactly the four catalog tools by default", async () => {
    const server = start();
    await server.initialize();
    const tools = (await server.request("tools/list", {})).result?.tools as { name: string; inputSchema: { additionalProperties: boolean } }[];
    expect(tools.map((tool) => tool.name)).toEqual(["portal_search", "portal_describe", "portal_invoke", "portal_status"]);
    for (const tool of tools) expect(tool.inputSchema.additionalProperties).toBe(false);
  });

  it("adds account tools only when opted in, and the deposit tool only with payments", () => {
    const names = (accountTools: boolean, allowPayments: boolean) =>
      toolDefinitions({ accountTools, allowPayments }).map((tool) => tool.name);
    expect(names(true, false)).toEqual([
      "portal_search",
      "portal_describe",
      "portal_invoke",
      "portal_status",
      "portal_whoami",
      "portal_balance",
      "portal_ledger",
    ]);
    expect(names(false, true)).toContain("portal_deposit");
    expect(names(true, false)).not.toContain("portal_deposit");
  });
});

describe("tools/call", () => {
  it("answers an unknown tool with -32602, not -32601", async () => {
    const server = start();
    await server.initialize();
    const { response } = await server.tool("no_such_tool", {});
    expect(response.error?.code).toBe(INVALID_PARAMS);
    expect(response.error?.message).toMatch(/no_such_tool/);
  });

  it("treats an account tool that is not opted in as unknown", async () => {
    const server = start();
    await server.initialize();
    expect((await server.tool("portal_deposit", { amount_usd: "5" })).response.error?.code).toBe(INVALID_PARAMS);
  });

  it("answers a call without a tool name with -32602", async () => {
    const server = start();
    await server.initialize();
    expect((await server.request("tools/call", { arguments: {} })).error?.code).toBe(INVALID_PARAMS);
  });

  it.each([
    ["portal_search", { query: "web", bogus: 1 }, /no argument named bogus/],
    ["portal_status", { verbose: true }, /takes no arguments/],
    ["portal_describe", { capability: "search.web", extra: "x" }, /no argument named extra/],
    ["portal_invoke", { capability: "credits.balance", args: {} }, /no argument named args/],
    ["portal_search", { limit: "5" }, /limit must be an integer/],
    ["portal_invoke", { capability: "credits.balance", arguments: [] }, /arguments must be a json object/],
  ])("rejects arguments %s's schema forbids, sending nothing", async (name, args, message) => {
    const server = start();
    await server.initialize();
    const result = await server.tool(name, args);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(message);
    expect(fake.hits).toEqual([]);
  });

  it("searches, filters by category, and honours the limit", async () => {
    const server = start();
    await server.initialize();
    const web = await server.tool("portal_search", { query: "web search", limit: 3 });
    const matches = (JSON.parse(web.text) as { matches: { id: string; required: string[] }[] }).matches;
    expect(matches.length).toBeLessThanOrEqual(3);
    expect(matches[0]).toMatchObject({ id: "search.web", required: ["objective", "search_queries"] });
    const models = JSON.parse((await server.tool("portal_search", { query: "list", category: "models" })).text) as {
      matches: { category: string }[];
    };
    expect(models.matches.every((match) => match.category === "models")).toBe(true);
    expect((await server.tool("portal_search", { query: "x", category: "nonsense" })).isError).toBe(true);
    const none = await server.tool("portal_search", { query: "zzqxv" });
    expect(none).toMatchObject({ isError: false });
    expect(none.text).toMatch(/no capability matches/);
  });

  it("describes a capability exactly as `describe --json` does", async () => {
    const server = start();
    await server.initialize();
    const { text } = await server.tool("portal_describe", { capability: "search.web" });
    expect(JSON.parse(text)).toEqual(catalog.describe(catalog.find("search.web")!));
    const unknown = await server.tool("portal_describe", { capability: "models.chatt" });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/unknown capability models\.chatt.*models\.chat/);
    expect((await server.tool("portal_describe", {})).text).toMatch(/needs a capability/);
  });

  it("invokes a capability and returns the unwrapped result", async () => {
    fake.on("GET /payments/credits/balance", (_hit, response) => json(response, 200, { success: true, data: { credits: 7 } }));
    const server = start();
    await server.initialize();
    const result = await server.tool("portal_invoke", { capability: "credits.balance" });
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toEqual({ credits: 7 });
    expect(fake.hits[0]?.headers["x-api-key"]).toBe("key");
  });

  it("reports an argument mistake as a tool error without a network call", async () => {
    const server = start();
    await server.initialize();
    const result = await server.tool("portal_invoke", { capability: "search.web", arguments: { objective: "x" } });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toMatch(/search_queries/);
    expect(fake.hits).toEqual([]);
  });

  it("reports a missing credential as a tool error naming the variables", async () => {
    const server = start({}, false);
    await server.initialize();
    expect((await server.tool("portal_invoke", { capability: "credits.balance" })).text).toMatch(/TINYHUMANS_API_KEY/);
  });

  it("writes a byte response under the working directory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portal-mcp-"));
    try {
      fake.on("GET /agent-integrations/file-storage/files/f_1/download", (_hit, response) => {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(Buffer.from([1, 2, 3]));
      });
      const server = start({ cwd: directory });
      await server.initialize();
      const result = await server.tool("portal_invoke", { capability: "files.download", arguments: { file_id: "f_1" }, save_to: "out.bin" });
      expect(result).toMatchObject({ isError: false });
      expect([...(await readFile(join(directory, "out.bin")))]).toEqual([1, 2, 3]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports status with the credential kind and reachability", async () => {
    fake.on("GET /", (_hit, response) => json(response, 200, { success: true, data: { ok: true } }));
    const server = start();
    await server.initialize();
    const status = JSON.parse((await server.tool("portal_status", {})).text) as Record<string, unknown>;
    expect(status).toMatchObject({ version: VERSION, base_url: fake.url, credential: "api key", backend: { ok: true } });
    expect(JSON.stringify(status)).not.toContain("\"key\"");
  });
});

describe("save_to confinement", () => {
  it("refuses absolute paths, parent segments, and symlinked escapes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portal-confine-"));
    const outside = await mkdtemp(join(tmpdir(), "portal-outside-"));
    try {
      await symlink(outside, join(directory, "link"));
      expect(await confine("/tmp/escape.bin", directory)).toMatchObject({ message: /relative path/ });
      expect(await confine("../escape.bin", directory)).toMatchObject({ message: /\.\. segments/ });
      expect(await confine("link/escape.bin", directory)).toMatchObject({ message: /escapes the working directory/ });
      expect(await confine("ok/file.bin", directory)).toBe(join(directory, "ok", "file.bin"));
    } finally {
      await rm(directory, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("account tools", () => {
  it("report a missing sign-in as a tool error", async () => {
    const server = start({ accountTools: true, accountProblem: "not signed in to Portal: run `portal login` first" });
    await server.initialize();
    const result = await server.tool("portal_whoami", {});
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toMatch(/portal login/);
  });

  it("read the signed-in account", async () => {
    fake.balance = 12_000_000;
    const account = new AccountClient({ apiUrl: fake.url, token: "tok_1" });
    const server = start({ accountTools: true, account });
    await server.initialize();
    expect(JSON.parse((await server.tool("portal_balance", {})).text)).toMatchObject({ balance_micros: 12_000_000, balance_usd: "12.00" });
    expect(JSON.parse((await server.tool("portal_whoami", {})).text)).toMatchObject({ id: "acc_1" });
    expect(JSON.parse((await server.tool("portal_ledger", {})).text)).toMatchObject({ entries: [{ id: "led_1" }] });
  });

  it("refuse a deposit over the server's limit before loading the wallet", async () => {
    const account = new AccountClient({ apiUrl: fake.url, token: "tok_1" });
    let loaded = false;
    const server = start({
      accountTools: true,
      allowPayments: true,
      account,
      maxDepositMicros: 10_000_000n,
      loadWallet: () => {
        loaded = true;
        return Promise.reject(new Error("unreachable"));
      },
    });
    await server.initialize();
    const result = await server.tool("portal_deposit", { amount_usd: "25" });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toMatch(/over this server's deposit limit/);
    expect(loaded).toBe(false);
    expect(fake.hits.filter((hit) => hit.path === "/api/deposits")).toEqual([]);
  });
});
