/**
 * The MCP tools: their definitions and what each one does.
 *
 * Four catalog tools are always served, rather than one tool per capability:
 * two hundred tool definitions would crowd out the conversation they are meant
 * to serve, so the catalog is searched at runtime instead.
 *
 * | Tool | Purpose |
 * | --- | --- |
 * | `portal_search` | find capabilities in plain words |
 * | `portal_describe` | read one capability's arguments and schema |
 * | `portal_invoke` | call a capability with JSON arguments |
 * | `portal_status` | check configuration, credentials, and reachability |
 *
 * Account tools are opt-in, because they read a signed-in account and one of
 * them moves money: `--account` serves `portal_whoami`, `portal_balance`, and
 * `portal_ledger`; `--allow-payments` adds `portal_deposit`.
 *
 * Tool arguments are checked against each tool's own input schema: an
 * argument the schema does not declare, a missing required one, or a wrong
 * type is a tool error the model can read and correct.
 */
import { realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { AccountClient } from "../account/client.js";
import { formatUsd, parseUsd } from "../account/money.js";
import type { Wallet } from "../account/wallets.js";
import type { CatalogClient } from "../capabilities.js";
import { suggest } from "../capabilities.js";
import * as catalog from "../catalog/index.js";
import { CATEGORIES } from "../catalog/types.js";
import { VERSION } from "../version.js";

/** One tool result: a block of text, and whether it reports a failure. */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError: boolean;
}

/** A JSON Schema for a tool's arguments. Every tool forbids undeclared arguments. */
export interface ToolSchema {
  type: "object";
  properties: Record<string, { type: "string" | "integer" | "object"; description: string }>;
  required: string[];
  additionalProperties: false;
}

/** A tool as `tools/list` advertises it. */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: ToolSchema;
}

/** What the tools act on. */
export interface ToolContext {
  catalog: CatalogClient;
  /** The signed-in Portal account, when account tools are enabled. */
  account?: AccountClient | undefined;
  /** Why the account is unavailable (for example, not signed in), reported by account tools. */
  accountProblem?: string | undefined;
  /** Serve `portal_whoami`, `portal_balance`, and `portal_ledger`. */
  accountTools: boolean;
  /** Serve `portal_deposit`. */
  allowPayments: boolean;
  /** The largest deposit `portal_deposit` will make, in micro-USDC. */
  maxDepositMicros?: bigint | undefined;
  /** Load the paying wallet, only when a deposit is actually made. */
  loadWallet?: (() => Promise<Wallet>) | undefined;
  /** Where `save_to` paths are confined. Defaults to the working directory. */
  cwd?: string;
}

/** How many capabilities a search returns when the caller does not say. */
const DEFAULT_SEARCH_LIMIT = 20;

/** A text tool result. */
export function toolResult(text: string, isError: boolean): ToolResult {
  return { content: [{ type: "text", text }], isError };
}

const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const categoryList = () => CATEGORIES.join(", ");

/** The tools served for a context, in the order `tools/list` returns them. */
export function toolDefinitions(context: Pick<ToolContext, "accountTools" | "allowPayments">): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    {
      name: "portal_search",
      description: `Search ${catalog.size().toString()} TinyHumans capabilities (search engines, models, media, data, automation, files, and agents) in plain words. Start here.`,
      inputSchema: schema({
        query: { type: "string", description: "What you want to do, in plain words." },
        category: { type: "string", description: `Restrict to one category: ${categoryList()}.` },
        limit: { type: "integer", description: "Maximum matches to return. Defaults to 20." },
      }),
    },
    {
      name: "portal_describe",
      description: "Read one capability's arguments, route, and JSON Schema before invoking it.",
      inputSchema: schema(
        { capability: { type: "string", description: "A capability identifier, such as search.web." } },
        ["capability"],
      ),
    },
    {
      name: "portal_invoke",
      description: "Call a capability. Arguments must match the schema from portal_describe.",
      inputSchema: schema(
        {
          capability: { type: "string", description: "A capability identifier, such as models.chat." },
          arguments: { type: "object", description: "The capability's arguments." },
          save_to: {
            type: "string",
            description: "For capabilities that return bytes, a relative path under the working directory to write them to.",
          },
        },
        ["capability"],
      ),
    },
    {
      name: "portal_status",
      description: "Report the configured backend, which credential is in use, and whether the backend answers.",
      inputSchema: schema({}),
    },
  ];
  if (context.accountTools || context.allowPayments) {
    tools.push(
      {
        name: "portal_whoami",
        description: "Show the signed-in Portal account: wallet address, chain, status, KYC, and whether it can run servers.",
        inputSchema: schema({}),
      },
      {
        name: "portal_balance",
        description: "Show the Portal account's prepaid USDC balance and server deposit.",
        inputSchema: schema({}),
      },
      {
        name: "portal_ledger",
        description: "List the Portal account's newest ledger entries: deposits, server deposits, and usage.",
        inputSchema: schema({}),
      },
    );
  }
  if (context.allowPayments) {
    tools.push({
      name: "portal_deposit",
      description:
        "Deposit prepaid, NON-REFUNDABLE USDC into the Portal account over x402. This spends real money from the configured wallet: confirm the amount with the user first.",
      inputSchema: schema(
        {
          amount_usd: { type: "string", description: "The USD amount to deposit, such as \"5\" or \"5.25\"." },
          network: { type: "string", description: "The network to pay on: evm or solana. Defaults to the wallet's chain." },
        },
        ["amount_usd"],
      ),
    });
  }
  return tools;
}

function schema(properties: ToolSchema["properties"], required: string[] = []): ToolSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

/** The handshake instructions, naming the tools an agent should reach for first. */
export function instructions(context: Pick<ToolContext, "accountTools" | "allowPayments">): string {
  let text =
    `Portal exposes ${catalog.size().toString()} TinyHumans capabilities (providers, search engines, models, ` +
    "and agents) behind four tools. Start with portal_search to find a capability, portal_describe to read " +
    "its arguments, then portal_invoke to call it.";
  if (context.accountTools || context.allowPayments) {
    text += " portal_whoami, portal_balance, and portal_ledger read the signed-in Portal account.";
  }
  if (context.allowPayments) {
    text += " portal_deposit spends real, non-refundable USDC: confirm the amount with the user before calling it.";
  }
  return text;
}

/**
 * Check a tool's arguments against its schema. Returns the arguments as an
 * object, or the message of the tool error to report.
 */
export function checkArguments(tool: ToolDefinition, args: unknown): Record<string, unknown> | string {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return `${tool.name} arguments must be a json object`;
  const supplied = args as Record<string, unknown>;
  const declared = Object.keys(tool.inputSchema.properties);
  for (const name of Object.keys(supplied)) {
    if (!declared.includes(name)) {
      const accepted = declared.length === 0 ? "it takes no arguments" : `it accepts ${declared.join(", ")}`;
      return `${tool.name} has no argument named ${name}; ${accepted}`;
    }
  }
  for (const name of tool.inputSchema.required) {
    if (supplied[name] === undefined || supplied[name] === null) {
      return tool.name === "portal_describe" || tool.name === "portal_invoke"
        ? `${tool.name} needs a capability identifier`
        : `${tool.name} requires the argument ${name}`;
    }
  }
  for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
    const value = supplied[name];
    if (value === undefined || value === null) continue;
    const ok =
      property.type === "string"
        ? typeof value === "string"
        : property.type === "integer"
          ? typeof value === "number" && Number.isInteger(value)
          : typeof value === "object" && !Array.isArray(value);
    if (!ok) return `argument ${name} must be ${property.type === "integer" ? "an integer" : `a ${property.type === "object" ? "json object" : "string"}`}`;
  }
  return supplied;
}

/**
 * Run one tool. Returns undefined for a tool this context does not serve,
 * which the server reports as a protocol error (unknown tool).
 */
export async function runTool(context: ToolContext, name: string, args: unknown): Promise<ToolResult | undefined> {
  const tool = toolDefinitions(context).find((candidate) => candidate.name === name);
  if (tool === undefined) return undefined;
  const checked = checkArguments(tool, args);
  if (typeof checked === "string") return toolResult(checked, true);
  try {
    switch (name) {
      case "portal_search":
        return search(checked);
      case "portal_describe":
        return describe(checked);
      case "portal_invoke":
        return await invoke(context, checked);
      case "portal_status":
        return await status(context);
      case "portal_deposit":
        return await deposit(context, checked);
      default:
        return await accountTool(context, name);
    }
  } catch (error) {
    return toolResult(error instanceof Error ? error.message : String(error), true);
  }
}

function search(args: Record<string, unknown>): ToolResult {
  const query = typeof args.query === "string" ? args.query : "";
  let category: (typeof CATEGORIES)[number] | undefined;
  if (typeof args.category === "string") {
    category = catalog.parseCategory(args.category);
    if (category === undefined) return toolResult(`unknown category; expected one of ${categoryList()}`, true);
  }
  const requested = typeof args.limit === "number" ? args.limit : DEFAULT_SEARCH_LIMIT;
  const limit = Math.min(Math.max(requested, 1), catalog.size());
  const hits = catalog
    .search(query)
    .filter((capability) => category === undefined || capability.category === category)
    .slice(0, limit);
  if (hits.length === 0) {
    return toolResult(`no capability matches ${JSON.stringify(query)}. Categories: ${categoryList()}`, false);
  }
  const matches = hits.map((capability) => ({
    id: capability.id,
    category: capability.category,
    provider: capability.provider,
    summary: capability.summary,
    required: catalog.requiredParams(capability).map((param) => param.name),
  }));
  return toolResult(pretty({ matches }), false);
}

function describe(args: Record<string, unknown>): ToolResult {
  const id = args.capability as string;
  const capability = catalog.find(id);
  if (capability === undefined) {
    const closest = [...new Set([...suggest(id), ...catalog.search(id).map((hit) => hit.id)])].slice(0, 5);
    return toolResult(`unknown capability ${id}. Closest matches: ${JSON.stringify(closest)}`, true);
  }
  return toolResult(pretty(catalog.describe(capability)), false);
}

async function invoke(context: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const id = args.capability as string;
  const callArguments = args.arguments ?? {};
  if (typeof args.save_to === "string") {
    const destination = await confine(args.save_to, context.cwd ?? process.cwd());
    if (typeof destination !== "string" || !destination.startsWith("/") && !isAbsolute(destination)) {
      return toolResult(destination.message, true);
    }
    const bytes = await context.catalog.invokeBytes(id, callArguments);
    try {
      await writeFile(destination, bytes);
    } catch (error) {
      return toolResult(`could not write ${destination}: ${(error as Error).message}`, true);
    }
    return toolResult(`wrote ${bytes.length.toString()} bytes to ${destination}`, false);
  }
  return toolResult(pretty(await context.catalog.invoke(id, callArguments)), false);
}

/**
 * Confine an MCP-supplied `save_to` beneath the working directory. It comes
 * from whatever drives the tool call, potentially a model acting on injected
 * content, so an absolute path, a `..` segment, or a path whose parent
 * resolves through a symlink to outside the working directory is refused
 * before any network call.
 */
export async function confine(saveTo: string, cwd: string): Promise<string | { message: string }> {
  if (isAbsolute(saveTo)) return { message: `save_to must be a relative path, got ${saveTo}` };
  if (saveTo.split(/[\\/]/).includes("..")) return { message: `save_to may not contain .. segments: ${saveTo}` };
  const destination = normalize(join(cwd, saveTo));
  const root = await realpath(cwd).catch(() => undefined);
  const parent = await realpath(join(destination, "..")).catch(() => undefined);
  if (root !== undefined && parent !== undefined && parent !== root && !parent.startsWith(`${root}${sep}`)) {
    return { message: `save_to escapes the working directory: ${saveTo}` };
  }
  return destination;
}

async function status(context: ToolContext): Promise<ToolResult> {
  const info = context.catalog.info;
  const backend = await context.catalog.reachability();
  return toolResult(
    pretty({
      version: VERSION,
      base_url: info.baseUrl,
      credential: info.credential,
      capabilities: catalog.size(),
      backend,
    }),
    false,
  );
}

function requireAccount(context: ToolContext): AccountClient {
  if (context.account === undefined) {
    throw new Error(context.accountProblem ?? "not signed in to Portal: run `portal login` first");
  }
  return context.account;
}

async function accountTool(context: ToolContext, name: string): Promise<ToolResult> {
  const account = requireAccount(context);
  if (name === "portal_ledger") return toolResult(pretty({ entries: await account.ledger() }), false);
  const me = await account.me();
  if (name === "portal_balance") {
    return toolResult(
      pretty({
        balance_micros: me.balance_micros,
        balance_usd: formatUsd(me.balance_micros),
        server_deposit: me.server_deposit,
        can_run_servers: me.can_run_servers,
      }),
      false,
    );
  }
  return toolResult(pretty(me), false);
}

async function deposit(context: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const account = requireAccount(context);
  const micros = parseUsd(args.amount_usd as string);
  if (context.maxDepositMicros !== undefined && micros > context.maxDepositMicros) {
    return toolResult(
      `refused: ${formatUsd(micros)} USDC is over this server's deposit limit of ${formatUsd(context.maxDepositMicros)} USDC`,
      true,
    );
  }
  if (context.loadWallet === undefined) {
    return toolResult("no paying wallet: set PORTAL_EVM_PRIVATE_KEY or PORTAL_SOLANA_SECRET_KEY, or pass --key-file", true);
  }
  const wallet = await context.loadWallet();
  const result = await account.deposit(micros, {
    wallet,
    ...(typeof args.network === "string" ? { network: args.network } : {}),
  });
  return toolResult(pretty(result), false);
}
