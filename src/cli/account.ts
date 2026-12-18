/**
 * The account commands: `login`, `logout`, `whoami`, `balance`, `ledger`,
 * `deposit`, and `server-deposit`, plus the account side of `portal mcp`.
 *
 * Loaded only when one of them runs, so the wallet and x402 libraries never
 * slow down a catalog command.
 *
 * A wallet key is never taken as a flag value, because flag values end up in
 * shell history and process listings. It comes from `PORTAL_EVM_PRIVATE_KEY`
 * or `PORTAL_SOLANA_SECRET_KEY`, or from a file named by `--key-file`. Only the
 * session token is stored, never the key.
 */
import { readFile, stat } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { AccountClient } from "../account/client.js";
import { formatUsd, parseUsd } from "../account/money.js";
import type { Chain } from "../account/types.js";
import { walletFromKeyText, type Wallet } from "../account/wallets.js";
import type { CatalogClient } from "../capabilities.js";
import { API_URL_VAR, DEFAULT_API_URL, clean, trimOrigin } from "../config.js";
import { InvalidArgumentError, InvalidKeyError, NotSignedInError, TermsNotAcceptedError } from "../errors.js";
import type { ToolContext } from "../mcp/tools.js";
import { SessionStore, sessionPath, type Session } from "../session.js";
import type { AccountOptions, Io, McpOptions, PaymentCommandOptions } from "./program.js";
import * as render from "./render.js";

/** The environment variable holding an EVM private key (hex). */
export const EVM_KEY_VAR = "PORTAL_EVM_PRIVATE_KEY";
/** The environment variable holding a Solana secret key (base58 or a JSON byte array). */
export const SOLANA_KEY_VAR = "PORTAL_SOLANA_SECRET_KEY";
/** The environment variable naming a Solana RPC endpoint for building payments. */
export const SOLANA_RPC_VAR = "PORTAL_SOLANA_RPC_URL";

interface Globals {
  json?: boolean;
}

/**
 * Load the wallet a command signs or pays with. `--key-file` wins; otherwise
 * the environment variable for `--chain`, or whichever one is set.
 */
export async function loadWallet(options: AccountOptions, io: Io): Promise<Wallet> {
  if (options.keyFile !== undefined) {
    const path = resolvePath(io.cwd, options.keyFile);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      throw new InvalidKeyError(`could not read the key file ${options.keyFile}: ${(error as NodeJS.ErrnoException).code ?? "unreadable"}`);
    }
    if (process.platform !== "win32" && ((await stat(path)).mode & 0o077) !== 0) {
      io.stderr(`portal: warning: ${options.keyFile} is readable by other users; chmod 600 it\n`);
    }
    const chain = options.chain ?? (/^\s*(0x)?[0-9a-fA-F]{64}\s*$/.test(text) ? "evm" : "solana");
    return walletFromKeyText(chain, text, options.keyFile);
  }
  const evm = clean(io.env[EVM_KEY_VAR]);
  const solana = clean(io.env[SOLANA_KEY_VAR]);
  let chain: Chain | undefined = options.chain;
  if (chain === undefined) {
    if (evm !== undefined && solana !== undefined) {
      throw new InvalidKeyError(`both ${EVM_KEY_VAR} and ${SOLANA_KEY_VAR} are set: pass --chain evm or --chain solana`);
    }
    chain = evm !== undefined ? "evm" : solana !== undefined ? "solana" : undefined;
  }
  const text = chain === "evm" ? evm : chain === "solana" ? solana : undefined;
  if (chain === undefined || text === undefined) {
    const wanted = chain === "evm" ? EVM_KEY_VAR : chain === "solana" ? SOLANA_KEY_VAR : `${EVM_KEY_VAR} or ${SOLANA_KEY_VAR}`;
    throw new InvalidKeyError(`no wallet key: set ${wanted}, or pass --key-file <path>`);
  }
  return walletFromKeyText(chain, text, chain === "evm" ? EVM_KEY_VAR : SOLANA_KEY_VAR);
}

function store(io: Io): SessionStore {
  return new SessionStore(sessionPath(io.env));
}

/** The API origin: `--api`, then `PORTAL_API_URL`, then the stored session's, then the default. */
function apiUrl(options: AccountOptions, io: Io, session?: Session): string {
  return trimOrigin(clean(options.api) ?? clean(io.env[API_URL_VAR]) ?? session?.api ?? DEFAULT_API_URL);
}

function client(api: string, io: Io, token?: string): AccountClient {
  return new AccountClient({
    apiUrl: api,
    ...(token === undefined ? {} : { token }),
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
  });
}

/** A client signed in with the stored session, or a clear error. */
async function signedIn(options: AccountOptions, io: Io): Promise<{ account: AccountClient; session: Session }> {
  const session = await store(io).load();
  const api = apiUrl(options, io, session);
  if (session === undefined) throw new NotSignedInError(`not signed in to ${api}: run \`portal login\` first`);
  if (session.api !== api) {
    throw new NotSignedInError(`the stored session is for ${session.api}, not ${api}: run \`portal login --api ${api}\``);
  }
  return { account: client(api, io, session.token), session };
}

function print(io: Io, globals: Globals, value: unknown, human: string): void {
  io.stdout(globals.json === true ? `${render.json(value)}\n` : human);
}

/** `portal login`. */
export async function login(options: AccountOptions & { acceptTerms?: string }, globals: Globals, io: Io): Promise<void> {
  const wallet = await loadWallet(options, io);
  const api = apiUrl(options, io);
  const account = client(api, io);
  const config = await account.config();
  const accepted = clean(options.acceptTerms);
  if (accepted === undefined) {
    throw new TermsNotAcceptedError(
      400,
      "terms_not_accepted",
      `signing in accepts the Portal Terms version ${config.terms_version}; read them at ${api} and re-run with --accept-terms ${config.terms_version}`,
    );
  }
  const result = await account.signIn(wallet, { acceptTerms: accepted });
  const path = sessionPath(io.env);
  await store(io).save({
    api,
    token: result.token,
    address: result.account.address,
    chain: result.account.chain,
    created_at: new Date().toISOString(),
  });
  print(
    io,
    globals,
    { api, session_file: path, account: result.account },
    `signed in to ${api} as ${result.account.address} (${result.account.chain})\n` +
      render.account(result.account) +
      `\nsession saved to ${path}; it lasts 7 days\n`,
  );
}

/** `portal logout`: revoke the session server-side if possible, and always forget it locally. */
export async function logout(options: AccountOptions, globals: Globals, io: Io): Promise<void> {
  const sessions = store(io);
  let session: Session | undefined;
  try {
    session = await sessions.load();
  } catch {
    session = undefined;
  }
  let revoked = false;
  let warning: string | undefined;
  if (session !== undefined) {
    try {
      await client(apiUrl(options, io, session), io, session.token).logout();
      revoked = true;
    } catch (error) {
      warning = `could not revoke the session at ${session.api} (${(error as Error).message}); it expires on its own`;
    }
  }
  await sessions.clear();
  if (warning !== undefined) io.stderr(`portal: warning: ${warning}\n`);
  print(
    io,
    globals,
    { signed_out: true, revoked },
    session === undefined ? "not signed in; nothing to do\n" : `signed out of ${session.api}\n`,
  );
}

/** `portal whoami`. */
export async function whoami(options: AccountOptions, globals: Globals, io: Io): Promise<void> {
  const { account } = await signedIn(options, io);
  const me = await account.me();
  print(io, globals, me, render.account(me));
}

/** `portal balance`. */
export async function balance(options: AccountOptions, globals: Globals, io: Io): Promise<void> {
  const { account } = await signedIn(options, io);
  const me = await account.me();
  print(
    io,
    globals,
    {
      balance_micros: me.balance_micros,
      balance_usd: formatUsd(me.balance_micros),
      server_deposit: me.server_deposit,
      can_run_servers: me.can_run_servers,
    },
    render.balance(me),
  );
}

/** `portal ledger`. */
export async function ledger(options: AccountOptions, globals: Globals, io: Io): Promise<void> {
  const { account } = await signedIn(options, io);
  const entries = await account.ledger();
  print(io, globals, { entries }, render.ledger(entries));
}

function paymentOptions(options: PaymentCommandOptions, wallet: Wallet, io: Io) {
  const rpc = clean(options.solanaRpc) ?? clean(io.env[SOLANA_RPC_VAR]);
  return {
    wallet,
    ...(options.network === undefined ? {} : { network: options.network }),
    ...(rpc === undefined ? {} : { solanaRpcUrl: rpc }),
  };
}

/** `portal deposit <usd>`. */
export async function deposit(usd: string, options: PaymentCommandOptions, globals: Globals, io: Io): Promise<void> {
  const micros = parseUsd(usd);
  const { account } = await signedIn(options, io);
  const wallet = await loadWallet(options, io);
  const result = await account.deposit(micros, paymentOptions(options, wallet, io));
  const tx = result.settlement?.transaction === undefined ? "" : ` (transaction ${result.settlement.transaction})`;
  print(
    io,
    globals,
    result,
    `deposited ${formatUsd(micros)} USDC from ${wallet.address}${tx}\n` +
      `balance ${formatUsd(result.account.balance_micros)} USDC (prepaid, non-refundable)\n`,
  );
}

/** `portal server-deposit`. */
export async function serverDeposit(options: PaymentCommandOptions, globals: Globals, io: Io): Promise<void> {
  const { account } = await signedIn(options, io);
  const wallet = await loadWallet(options, io);
  const result = await account.serverDeposit(paymentOptions(options, wallet, io));
  const deposit = result.account.server_deposit;
  const tx = result.settlement?.transaction === undefined ? "" : ` (transaction ${result.settlement.transaction})`;
  print(
    io,
    globals,
    result,
    deposit === null
      ? `server deposit paid${tx}\n`
      : `server deposit of ${formatUsd(deposit.amount_micros)} USDC ${deposit.status} until ${deposit.unlocks_at}${tx}\n`,
  );
}

/** The tool context for `portal mcp`, with the account attached when opted in. */
export async function mcpContext(catalogClient: CatalogClient, options: McpOptions, io: Io): Promise<ToolContext> {
  const allowPayments = options.allowPayments === true;
  const accountTools = allowPayments || options.account === true;
  const context: ToolContext = { catalog: catalogClient, accountTools, allowPayments, cwd: io.cwd };
  if (!accountTools) return context;
  if (options.maxDeposit !== undefined) {
    try {
      context.maxDepositMicros = parseUsd(options.maxDeposit);
    } catch {
      throw new InvalidArgumentError("--max-deposit", "a positive USD amount, such as 25");
    }
  }
  try {
    context.account = (await signedIn(options, io)).account;
  } catch (error) {
    // Serve anyway: the account tools report the problem when they are called.
    context.accountProblem = (error as Error).message;
  }
  if (allowPayments) context.loadWallet = () => loadWallet(options, io);
  return context;
}
