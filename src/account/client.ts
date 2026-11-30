/**
 * The client for the hosted Portal API at `portal.tinyhumans.ai`.
 *
 * A Portal account is a wallet: there is no signup and no KYC to start.
 * {@link AccountClient.signIn} signs the API's challenge with the wallet and
 * returns a session token; the account is funded with prepaid,
 * non-refundable USDC over x402 by {@link AccountClient.deposit}.
 *
 * Payments use the official x402 packages only (`@x402/fetch`, `@x402/evm`,
 * `@x402/svm`): this module never builds or signs a payment itself. It does
 * constrain what the library may pay. The x402 clients cap a payment at $1 by
 * default; a deposit instead caps it at exactly the requested amount, and a
 * policy refuses any offer whose network, asset, recipient, or amount differs
 * from what `/api/config` and the request say.
 *
 * @example
 * ```ts
 * const account = new AccountClient();
 * const wallet = evmWallet(process.env.PORTAL_EVM_PRIVATE_KEY!);
 * const { terms_version } = await account.config();
 * await account.signIn(wallet, { acceptTerms: terms_version });
 * await account.deposit(5_000_000, { wallet }); // 5 USDC
 * ```
 */
import type { PaymentPolicy, PaymentRequirements } from "@x402/core/client";
import { DEFAULT_API_URL, clean, trimOrigin } from "../config.js";
import {
  InvalidArgumentError,
  NotSignedInError,
  PaymentError,
  PaymentRequiredError,
  PortalError,
  TransportError,
  apiError,
  type Settlement,
} from "../errors.js";
import { VERSION } from "../version.js";
import { formatUsd, toMicros, toMoney } from "./money.js";
import type {
  Account,
  Chain,
  DepositResult,
  LedgerEntry,
  PaymentNetwork,
  PaymentSettlement,
  PortalConfig,
  ServerDepositResult,
  SignInChallenge,
  SignInResult,
} from "./types.js";
import type { Wallet } from "./wallets.js";

/** Options for an {@link AccountClient}. */
export interface AccountClientOptions {
  /** The Portal API origin. Defaults to `https://portal.tinyhumans.ai`. */
  apiUrl?: string;
  /** A session token from an earlier sign-in. */
  token?: string;
  /** The fetch implementation, for tests or custom transports. */
  fetch?: typeof globalThis.fetch;
}

/** Options for a paid call. */
export interface PaymentOptions {
  /** The wallet that pays. It may differ from the account's own wallet. */
  wallet: Wallet;
  /**
   * The Portal network id to pay on (`evm` or `solana`, as `/api/config`
   * lists them). Defaults to the first accepted network on the wallet's chain.
   */
  network?: string;
  /** A Solana RPC endpoint for building the payment transaction, when paying on Solana. */
  solanaRpcUrl?: string;
}

/** A client for one Portal API origin and, once signed in, one session. */
export class AccountClient {
  /** The API origin, without a trailing slash. */
  readonly apiUrl: string;
  #token: string | undefined;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: AccountClientOptions = {}) {
    this.apiUrl = trimOrigin(clean(options.apiUrl) ?? DEFAULT_API_URL);
    this.#token = clean(options.token);
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Whether the client holds a session token. */
  get signedIn(): boolean {
    return this.#token !== undefined;
  }

  /** The session token, for persisting a sign-in. Treat it as a secret. */
  get token(): string | undefined {
    return this.#token;
  }

  /** Keep `console.log(client)` free of the session token. */
  toJSON(): { apiUrl: string; signedIn: boolean } {
    return { apiUrl: this.apiUrl, signedIn: this.signedIn };
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `AccountClient ${JSON.stringify(this.toJSON())}`;
  }

  /** `GET /api/config`: terms version, deposit minimums, and accepted networks. */
  async config(): Promise<PortalConfig> {
    return this.#json<PortalConfig>("GET", "/api/config");
  }

  /** `POST /api/auth/nonce`: the challenge a wallet signs to sign in. */
  async challenge(address: string, chain: Chain): Promise<SignInChallenge> {
    return this.#json<SignInChallenge>("POST", "/api/auth/nonce", { body: { address, chain } });
  }

  /**
   * Sign in with a wallet: request a challenge, sign it, and verify it. The
   * account is created on first sign-in. On success the client keeps the
   * session token for later calls.
   *
   * `acceptTerms` must be the current terms version (`config().terms_version`):
   * signing in is accepting the Portal Terms, so it is never defaulted.
   */
  async signIn(wallet: Wallet, options: { acceptTerms: string }): Promise<SignInResult> {
    if (clean(options.acceptTerms) === undefined) {
      throw new InvalidArgumentError("accept_terms", "the Portal Terms version being accepted");
    }
    const challenge = await this.challenge(wallet.address, wallet.chain);
    const signature = await wallet.signMessage(challenge.message);
    const result = await this.#json<SignInResult>("POST", "/api/auth/verify", {
      body: {
        address: wallet.address,
        chain: wallet.chain,
        nonce: challenge.nonce,
        signature,
        accept_terms: options.acceptTerms,
      },
    });
    this.#token = result.token;
    return result;
  }

  /** `POST /api/auth/logout`: revoke the session. Idempotent; the token is forgotten either way. */
  async logout(): Promise<void> {
    const token = this.#token;
    this.#token = undefined;
    if (token !== undefined) await this.#send("POST", "/api/auth/logout", { token });
  }

  /** `GET /api/me`: the signed-in account, its balance, deposit, and KYC state. */
  async me(): Promise<Account> {
    return this.#json<Account>("GET", "/api/me", { token: this.#requireToken() });
  }

  /** `GET /api/ledger`: the newest 100 ledger entries, newest first. */
  async ledger(): Promise<LedgerEntry[]> {
    const body = await this.#json<{ entries: LedgerEntry[] }>("GET", "/api/ledger", { token: this.#requireToken() });
    return body.entries;
  }

  /**
   * Deposit prepaid, non-refundable USDC: `POST /api/deposits` over x402.
   * The payment is capped at exactly `amountMicros`.
   */
  async deposit(amountMicros: number | bigint, options: PaymentOptions): Promise<DepositResult> {
    const micros = toMicros(amountMicros);
    const { body, settlement } = await this.#pay(`/api/deposits?amount_micros=${micros.toString()}`, micros, options);
    const { entry, account } = body as { entry: LedgerEntry; account: Account };
    return { entry, account, settlement };
  }

  /**
   * Pay the one-off server deposit: `POST /api/server-deposit` over x402,
   * capped at exactly `server_deposit_micros` from `/api/config`. It is locked
   * for `server_deposit_lock_days`, then released into the spendable balance.
   */
  async serverDeposit(options: PaymentOptions): Promise<ServerDepositResult> {
    const config = await this.config();
    const micros = toMicros(config.server_deposit_micros);
    const { body, settlement } = await this.#pay("/api/server-deposit", micros, options, config);
    return { account: (body as { account: Account }).account, settlement };
  }

  async #pay(
    path: string,
    micros: bigint,
    options: PaymentOptions,
    known?: PortalConfig,
  ): Promise<{ body: unknown; settlement: PaymentSettlement | undefined }> {
    const token = this.#requireToken();
    const config = known ?? (await this.config());
    const network = choosePaymentNetwork(config, options.wallet.chain, options.network);

    const { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } = await import("@x402/fetch");
    const client = new x402Client();
    if (options.wallet.chain === "evm") {
      const { ExactEvmScheme } = await import("@x402/evm");
      client.register(network.x402_network as `${string}:${string}`, new ExactEvmScheme(options.wallet.paymentSigner));
    } else {
      const { ExactSvmScheme } = await import("@x402/svm");
      const rpcUrl = clean(options.solanaRpcUrl);
      client.register(
        network.x402_network as `${string}:${string}`,
        new ExactSvmScheme(options.wallet.paymentSigner, rpcUrl === undefined ? undefined : { rpcUrl }),
      );
    }
    // The library caps every payment at $1 unless told otherwise. Cap it at
    // exactly this amount instead, and refuse any offer that is not precisely
    // the expected amount of USDC to the expected address on this network.
    client.setSpendControls({ maxAmountPerPayment: toMoney(micros) });
    client.registerPolicy(exactOffer(network, micros));

    const transport: typeof globalThis.fetch = async (input, init) => {
      try {
        return await this.#fetch(input, init);
      } catch (error) {
        throw new TransportError(`${this.apiUrl}${path}`, error);
      }
    };
    let response: Response;
    try {
      response = await wrapFetchWithPayment(transport, client)(`${this.apiUrl}${path}`, {
        method: "POST",
        headers: this.#headers(token, false),
      });
    } catch (error) {
      if (error instanceof PortalError) throw error;
      throw paymentFailure(error, network, micros);
    }

    let settlement: PaymentSettlement | undefined;
    const header = response.headers.get("PAYMENT-RESPONSE") ?? response.headers.get("X-PAYMENT-RESPONSE");
    if (header !== null) {
      try {
        settlement = decodePaymentResponseHeader(header) as PaymentSettlement;
      } catch {
        settlement = undefined;
      }
    }
    const body = decode(await response.text());
    if (response.status === 402) {
      const reason = typeof (body as { error?: unknown } | null)?.error === "string" ? (body as { error: string }).error : "payment required";
      throw new PaymentRequiredError(settlement?.errorReason ?? reason, settlement as Settlement | undefined);
    }
    if (!response.ok) {
      const error = apiError(response.status, body, response.headers.get("retry-after"));
      if (settlement !== undefined) Object.assign(error, { settlement });
      throw error;
    }
    return { body, settlement };
  }

  #requireToken(): string {
    if (this.#token === undefined) throw new NotSignedInError("not signed in to Portal: sign in with a wallet first");
    return this.#token;
  }

  #headers(token: string | undefined, json: boolean): Record<string, string> {
    const headers: Record<string, string> = { accept: "application/json", "x-portal-client": `portal-typescript/${VERSION}` };
    if (json) headers["content-type"] = "application/json";
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    return headers;
  }

  async #send(method: string, path: string, options: { body?: unknown; token?: string } = {}): Promise<Response> {
    const url = `${this.apiUrl}${path}`;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method,
        headers: this.#headers(options.token, options.body !== undefined),
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch (error) {
      throw new TransportError(url, error);
    }
    if (!response.ok) {
      throw apiError(response.status, decode(await response.text()), response.headers.get("retry-after"));
    }
    return response;
  }

  async #json<T>(method: string, path: string, options: { body?: unknown; token?: string } = {}): Promise<T> {
    const response = await this.#send(method, path, options);
    return decode(await response.text()) as T;
  }
}

/**
 * Pick the network to pay on: the one named, or the first accepted network on
 * the wallet's chain.
 */
export function choosePaymentNetwork(config: PortalConfig, chain: Chain, wanted?: string): PaymentNetwork {
  const id = clean(wanted);
  const candidates = config.networks.filter((network) => network.chain === chain);
  const network = id === undefined ? candidates[0] : candidates.find((candidate) => candidate.id === id || candidate.x402_network === id);
  if (network === undefined) {
    const accepted = config.networks.map((candidate) => `${candidate.id} (${candidate.chain})`).join(", ") || "none";
    throw new PaymentError(
      `the Portal API accepts no ${id ?? chain} payments from a ${chain} wallet; accepted networks: ${accepted}`,
    );
  }
  return network;
}

/**
 * An x402 policy that keeps only the offer this client expects: `amount`
 * micro-USDC of the network's USDC, paid to its `pay_to`, on its x402 network.
 * USDC has six decimals, so micro-USDC is the atomic amount.
 */
export function exactOffer(network: PaymentNetwork, micros: bigint): PaymentPolicy {
  const same = (left: string, right: string) =>
    network.chain === "evm" ? left.toLowerCase() === right.toLowerCase() : left === right;
  return (_version: number, requirements: PaymentRequirements[]) =>
    requirements.filter(
      (requirement) =>
        requirement.network === network.x402_network &&
        same(requirement.asset, network.asset_address) &&
        (network.pay_to === "" || same(requirement.payTo, network.pay_to)) &&
        requirement.amount === micros.toString(),
    );
}

function paymentFailure(error: unknown, network: PaymentNetwork, micros: bigint): PaymentError {
  const message = error instanceof Error ? error.message : String(error);
  if (/filtered out by policies|rejected by spendControls/.test(message)) {
    return new PaymentError(
      `refused to pay: the API asked for something other than exactly ${formatUsd(micros)} ${network.asset} ` +
        `to ${network.pay_to} on ${network.x402_network}; nothing was paid`,
      { cause: error },
    );
  }
  return new PaymentError(`could not make the x402 payment: ${message}`, { cause: error });
}

function decode(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
