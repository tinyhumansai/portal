/**
 * The `portal` command line.
 *
 * The catalog commands mirror how an agent works:
 *
 * ```sh
 * portal catalog                     # what families exist
 * portal search "transcribe audio"   # find the capability
 * portal describe models.transcribe  # read its arguments
 * portal call models.transcribe --arg file=./call.mp3
 * ```
 *
 * The account commands (`login`, `whoami`, `balance`, `ledger`, `deposit`,
 * `server-deposit`, `logout`) talk to the hosted Portal API and load their
 * dependencies lazily, so catalog commands start fast.
 *
 * Exit codes: `0` success, `1` a failed command (reported on stderr as
 * `portal: <message>`, with nothing on stdout), `2` a usage error. `portal
 * status` exits `1` when it is not ready to make calls: no credential, or an
 * unreachable backend.
 */
import { writeFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import type { Readable, Writable } from "node:stream";
import { Command, CommanderError, Option } from "commander";
import { CatalogClient } from "../capabilities.js";
import * as catalog from "../catalog/index.js";
import { METHODS, type Capability, type Method } from "../catalog/types.js";
import { settingsFromEnv } from "../config.js";
import { InvalidArgumentError, InvalidArgumentsError, PortalError, UnknownCapabilityError } from "../errors.js";
import { describeRequest, jsonTypeName, plan } from "../invoke.js";
import { suggest } from "../capabilities.js";
import { VERSION } from "../version.js";
import * as render from "./render.js";
import { SKILL } from "./skill.js";

/** Where a CLI run reads and writes. Injected so the CLI runs in-process under test. */
export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  env: Record<string, string | undefined>;
  cwd: string;
  /** The fetch implementation for network calls. */
  fetch?: typeof globalThis.fetch;
  /** The streams `portal mcp` serves on. */
  stdin?: Readable;
  stdoutStream?: Writable;
}

/** The global flags every command sees. */
interface GlobalOptions {
  json?: boolean;
  baseUrl?: string;
}

/** A failed command whose report was already printed: exit 1 with nothing more to say. */
class Reported extends Error {}

/** Parse `argv` (without the node and script paths) and run it. Resolves to the exit code. */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  const program = buildProgram(io);
  try {
    await program.parseAsync([...argv], { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.code === "commander.helpDisplayed" || error.code === "commander.version") return 0;
      // Every other commander error is a usage error: a missing or unknown
      // command, argument, or flag. Commander has already printed it.
      return 2;
    }
    if (error instanceof Reported) return 1;
    io.stderr(`portal: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function buildProgram(io: Io): Command {
  const program = new Command("portal")
    .description(
      "Infrastructure for AI agents. Your wallet is your Portal account, funded with USDC over x402; " +
        "every TinyHumans capability is one catalog away.",
    )
    .version(`portal ${VERSION}`, "-V, --version", "print the version")
    .helpOption("-h, --help", "print help")
    .option("--json", "print machine-readable JSON instead of a human listing")
    .option("--base-url <url>", "capability backend origin (default: TINYHUMANS_BASE_URL, then https://api.tinyhumans.ai)")
    .exitOverride()
    .configureOutput({ writeOut: (text) => io.stdout(text), writeErr: (text) => io.stderr(text) })
    .showHelpAfterError(false);

  const globals = () => program.opts<GlobalOptions>();
  const out = (text: string) => io.stdout(text);
  const client = () => {
    const env = settingsFromEnv(io.env);
    const baseUrl = globals().baseUrl;
    return new CatalogClient({
      baseUrl: baseUrl ?? env.baseUrl,
      ...(env.apiKey === undefined ? {} : { apiKey: env.apiKey }),
      ...(env.token === undefined ? {} : { token: env.token }),
      ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    });
  };
  const emitCapabilities = (hits: readonly Capability[]) =>
    out(globals().json === true ? `${render.json(hits)}\n` : render.listing(hits));
  const emitValue = (value: unknown) => out(`${render.json(value)}\n`);

  // ---- the catalog -------------------------------------------------------

  program
    .command("catalog")
    .description("list capability categories, or the capabilities in one")
    .option("--category <name>", "restrict to one category, such as search or models")
    .option("--group <name>", "restrict to one group, such as medulla or files")
    .action((options: { category?: string; group?: string }) => {
      if (options.category === undefined && options.group === undefined && globals().json !== true) {
        out(render.categories());
        return;
      }
      let category: ReturnType<typeof catalog.parseCategory>;
      if (options.category !== undefined) {
        category = catalog.parseCategory(options.category);
        if (category === undefined) throw new InvalidArgumentError("category", "one of the catalog categories");
      }
      emitCapabilities(
        catalog
          .all()
          .filter((capability) => category === undefined || capability.category === category)
          .filter((capability) => options.group === undefined || capability.group === options.group),
      );
    });

  program
    .command("search")
    .description("find capabilities in plain words")
    .argument("<query...>", "the words to search for")
    .option("--limit <n>", "maximum matches to print", positiveInteger, 20)
    .action((query: string[], options: { limit: number }) => {
      emitCapabilities(catalog.search(query.join(" ")).slice(0, options.limit));
    });

  program
    .command("describe")
    .description("show one capability's arguments, route, and example invocation")
    .argument("<capability>", "a capability identifier or alias")
    .action((id: string) => {
      const capability = resolve(id);
      out(globals().json === true ? `${render.json(catalog.describe(capability))}\n` : render.describe(capability));
    });

  program
    .command("call")
    .description("invoke a capability")
    .argument("<capability>", "a capability identifier or alias")
    .option("--arg <name=value>", "an argument, as name=value (repeatable)", collect, [])
    .option("--args-json <json>", "the whole argument object as JSON, merged under --arg")
    .option("--out <path>", "write a byte response to this path instead of printing it")
    .option("--dry-run", "print the request that would be sent and stop")
    .action(async (id: string, options: { arg: string[]; argsJson?: string; out?: string; dryRun?: boolean }) => {
      const capability = resolve(id);
      const args = collectArguments(capability, options.arg, options.argsJson);
      if (options.dryRun === true) {
        const request = plan(capability, args);
        out(`${describeRequest(request)}\n`);
        if (request.body !== undefined) out(`${render.json(request.body)}\n`);
        return;
      }
      if (options.out !== undefined) {
        const bytes = await client().invokeBytes(capability.id, args);
        await writeFile(resolvePath(io.cwd, options.out), bytes);
        out(`wrote ${bytes.length.toString()} bytes to ${options.out}\n`);
        return;
      }
      emitValue(await client().invoke(capability.id, args));
    });

  program
    .command("models")
    .description("list the models available for inference (models.list)")
    .action(async () => emitValue(await client().invoke("models.list")));

  program
    .command("chat")
    .description("send one prompt to a chat model (models.chat)")
    .argument("<prompt...>", "the prompt to send")
    .option("--model <name>", "the model to use", "tiny-1")
    .action(async (prompt: string[], options: { model: string }) => {
      emitValue(
        await client().invoke("models.chat", {
          model: options.model,
          messages: [{ role: "user", content: prompt.join(" ") }],
        }),
      );
    });

  program
    .command("web")
    .description("search the web (search.web)")
    .argument("<query...>", "the question to answer")
    .action(async (query: string[]) => {
      const objective = query.join(" ");
      emitValue(await client().invoke("search.web", { objective, search_queries: [objective] }));
    });

  program
    .command("raw")
    .description("call a backend route the catalog does not cover")
    .argument("<method>", "the HTTP method")
    .argument("<path>", "the path, starting with /")
    .option("--body <json>", "a JSON request body")
    .action(async (method: string, path: string, options: { body?: string }) => {
      const verb = method.toUpperCase();
      if (!(METHODS as readonly string[]).includes(verb)) {
        throw new InvalidArgumentError("method", "one of GET, POST, PUT, PATCH, DELETE");
      }
      const body = options.body === undefined ? undefined : parseJson(options.body, "--body");
      emitValue(await client().raw(verb as Method, path, body));
    });

  program
    .command("status")
    .description("report the backend, the credential, and reachability; exits 1 when not ready")
    .action(async () => {
      const portal = client();
      const info = portal.info;
      const reachability = await portal.reachability();
      const backend = reachability.ok ? "reachable" : `unreachable (${reachability.error})`;
      if (globals().json === true) {
        emitValue({ version: VERSION, base_url: info.baseUrl, credential: info.credential, capabilities: catalog.size(), backend });
      } else {
        out(
          `portal ${VERSION}\n  backend      ${info.baseUrl}\n  credential   ${info.credential}\n` +
            `  capabilities ${catalog.size().toString()}\n  reachability ${backend}\n`,
        );
      }
      const problems: string[] = [];
      if (info.credential === "none") problems.push("no credential configured: set TINYHUMANS_API_KEY or TINYHUMANS_TOKEN");
      if (!reachability.ok) problems.push(`the backend at ${info.baseUrl} is unreachable`);
      if (problems.length > 0) {
        io.stderr(`portal: not ready: ${problems.join("; ")}\n`);
        throw new Reported();
      }
    });

  program
    .command("mcp")
    .description("serve the catalog (and, opted in, the account) over the Model Context Protocol on stdio")
    .option("--account", "also serve portal_whoami, portal_balance, and portal_ledger for the signed-in account")
    .option("--allow-payments", "also serve portal_deposit, which spends real USDC (implies --account)")
    .option("--max-deposit <usd>", "refuse portal_deposit calls above this many USD")
    .addOption(keyFileOption())
    .addOption(chainOption())
    .addOption(apiOption())
    .action(async (options: McpOptions) => {
      const { mcpContext } = await import("./account.js");
      const { serve } = await import("../mcp/server.js");
      await serve(await mcpContext(client(), options, io), io.stdin ?? process.stdin, io.stdoutStream ?? process.stdout);
    });

  program
    .command("skill")
    .description("print the Agent Skill that teaches an agent to use Portal")
    .action(() => out(SKILL));

  // ---- the Portal account ------------------------------------------------

  const account = async () => import("./account.js");

  program
    .command("login")
    .description("sign in with a wallet (EVM or Solana); the key comes from the environment or --key-file")
    .addOption(chainOption())
    .addOption(keyFileOption())
    .option("--accept-terms <version>", "accept this version of the Portal Terms (required to sign in)")
    .addOption(apiOption())
    .action(async (options: AccountOptions & { acceptTerms?: string }) => (await account()).login(options, globals(), io));

  program
    .command("logout")
    .description("revoke the Portal session and delete it from this machine")
    .addOption(apiOption())
    .action(async (options: AccountOptions) => (await account()).logout(options, globals(), io));

  program
    .command("whoami")
    .description("show the signed-in Portal account")
    .addOption(apiOption())
    .action(async (options: AccountOptions) => (await account()).whoami(options, globals(), io));

  program
    .command("balance")
    .description("show the prepaid USDC balance and the server deposit")
    .addOption(apiOption())
    .action(async (options: AccountOptions) => (await account()).balance(options, globals(), io));

  program
    .command("ledger")
    .description("list the newest ledger entries")
    .addOption(apiOption())
    .action(async (options: AccountOptions) => (await account()).ledger(options, globals(), io));

  program
    .command("deposit")
    .description("deposit prepaid, non-refundable USDC over x402, paid from your wallet")
    .argument("<usd>", "the USD amount, such as 5 or 5.25")
    .addOption(networkOption())
    .addOption(chainOption())
    .addOption(keyFileOption())
    .addOption(solanaRpcOption())
    .addOption(apiOption())
    .action(async (usd: string, options: PaymentCommandOptions) => (await account()).deposit(usd, options, globals(), io));

  program
    .command("server-deposit")
    .description("pay the one-off server deposit, locked for 90 days, over x402")
    .addOption(networkOption())
    .addOption(chainOption())
    .addOption(keyFileOption())
    .addOption(solanaRpcOption())
    .addOption(apiOption())
    .action(async (options: PaymentCommandOptions) => (await account()).serverDeposit(options, globals(), io));

  // A usage error prints the error, then this command's usage line.
  for (const command of [program, ...program.commands]) {
    const name = command === program ? "portal" : `portal ${command.name()}`;
    command.showHelpAfterError(`\nUsage: ${name} ${command.usage()}\n\nFor more information, try '${name} --help'.`);
  }
  return program;
}

/** Options every account command takes. */
export interface AccountOptions {
  api?: string;
  chain?: "evm" | "solana";
  keyFile?: string;
}

/** Options of the paying commands. */
export interface PaymentCommandOptions extends AccountOptions {
  network?: string;
  solanaRpc?: string;
}

/** Options of `portal mcp`. */
export interface McpOptions extends AccountOptions {
  account?: boolean;
  allowPayments?: boolean;
  maxDeposit?: string;
}

function apiOption(): Option {
  return new Option("--api <url>", "Portal API origin (default: PORTAL_API_URL, the session's, then https://portal.tinyhumans.ai)");
}

function chainOption(): Option {
  return new Option("--chain <chain>", "the wallet's chain, when both keys are configured").choices(["evm", "solana"]);
}

function keyFileOption(): Option {
  return new Option(
    "--key-file <path>",
    "read the wallet key from this file instead of PORTAL_EVM_PRIVATE_KEY or PORTAL_SOLANA_SECRET_KEY",
  );
}

function networkOption(): Option {
  return new Option("--network <id>", "the network to pay on, as `portal` config lists it (evm or solana)");
}

function solanaRpcOption(): Option {
  return new Option("--solana-rpc <url>", "Solana RPC endpoint for building the payment (default: PORTAL_SOLANA_RPC_URL)");
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1) {
    throw new CommanderInvalidArgument("must be a positive whole number");
  }
  return parsed;
}

/** Commander's own error for a bad option value, so it is reported as a usage error. */
class CommanderInvalidArgument extends CommanderError {
  constructor(message: string) {
    super(1, "commander.invalidArgument", message);
  }
}

/** Look up a capability, or fail with the closest matches attached. */
function resolve(id: string): Capability {
  const capability = catalog.find(id);
  if (capability === undefined) throw new UnknownCapabilityError(id, suggest(id));
  return capability;
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new PortalError("invalid_json", `${what} is not valid json: ${(error as Error).message}`);
  }
}

/**
 * Merge `--args-json` and repeated `--arg name=value` into one object.
 *
 * A `--arg` value is read as JSON when the capability expects a structured
 * type, and taken literally when it expects a string, so `--arg model=tiny-1`
 * needs no quoting and `--arg n=3` still arrives as a number.
 */
export function collectArguments(capability: Capability, pairs: readonly string[], argsJson?: string): Record<string, unknown> {
  let args: Record<string, unknown> = {};
  if (argsJson !== undefined) {
    const parsed = parseJson(argsJson, "--args-json");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new InvalidArgumentsError(jsonTypeName(parsed));
    }
    args = { ...(parsed as Record<string, unknown>) };
  }
  for (const pair of pairs) {
    const equals = pair.indexOf("=");
    if (equals === -1) throw new InvalidArgumentError(pair, "written as name=value");
    const name = pair.slice(0, equals);
    const value = pair.slice(equals + 1);
    const param = catalog.paramOf(capability, name);
    if (param !== undefined && (param.kind === "string" || param.kind === "file")) {
      args[name] = value;
    } else {
      try {
        args[name] = JSON.parse(value) as unknown;
      } catch {
        args[name] = value;
      }
    }
  }
  return args;
}
