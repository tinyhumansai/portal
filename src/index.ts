/**
 * `@tinyhumans/portal`: infrastructure for AI agents.
 *
 * Your wallet (EVM or Solana) is your Portal account: no signup and no KYC to
 * start, funded with prepaid, non-refundable USDC over x402. Alongside the
 * account, the package carries the TinyHumans capability catalog: 200-odd
 * operations (search, models, media, data, automation, files, messaging,
 * agents) with stable ids, typed arguments, offline search, and local argument
 * validation.
 *
 * @example
 * ```ts
 * import { Portal, evmWallet } from "@tinyhumans/portal";
 *
 * const portal = Portal.fromEnv();
 * portal.search("transcribe audio")[0]?.id; // "models.transcribe"
 *
 * const wallet = evmWallet(process.env.PORTAL_EVM_PRIVATE_KEY!);
 * const { terms_version } = await portal.account.config();
 * await portal.account.signIn(wallet, { acceptTerms: terms_version });
 * await portal.account.deposit(5_000_000, { wallet });
 * ```
 *
 * @packageDocumentation
 */
export { Portal, type PortalOptions } from "./portal.js";
export { VERSION } from "./version.js";

export * as catalog from "./catalog/index.js";
export type {
  Auth,
  BodyKind,
  Capability,
  Category,
  DescribeView,
  Envelope,
  InputSchema,
  Method,
  Param,
  ParamIn,
  ParamKind,
  ResponseKind,
} from "./catalog/types.js";
export { CATEGORIES } from "./catalog/types.js";
export { describeRequest, plan, type PlannedRequest } from "./invoke.js";
export {
  CatalogClient,
  suggest,
  unwrapEnvelope,
  type CatalogClientInfo,
  type CatalogClientOptions,
  type Reachability,
} from "./capabilities.js";

export {
  AccountClient,
  choosePaymentNetwork,
  exactOffer,
  type AccountClientOptions,
  type PaymentOptions,
} from "./account/client.js";
export { evmWallet, solanaWallet, walletFromKeyText, type EvmWallet, type SolanaSigner, type SolanaWallet, type Wallet } from "./account/wallets.js";
export { formatUsd, parseUsd, toMicros, MICROS_PER_USDC } from "./account/money.js";
export type * from "./account/types.js";
export { SESSION_FILE_VAR, SessionFileError, SessionStore, sessionPath, type Session } from "./session.js";

export { COMING_SOON_PRODUCTS, comingSoon, type ComingSoon, type ComingSoonProduct } from "./coming-soon.js";

export {
  API_KEY_VAR,
  API_URL_VAR,
  BASE_URL_VAR,
  DEFAULT_API_URL,
  DEFAULT_BASE_URL,
  TOKEN_VAR,
  type CredentialKind,
} from "./config.js";
export * from "./errors.js";
