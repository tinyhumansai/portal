/**
 * The hosted Portal API's data types, as served at `portal.tinyhumans.ai`.
 *
 * Money is always integer micro-USDC (`1 USDC = 1_000_000`), in fields named
 * `*_micros`. Timestamps are RFC 3339 UTC strings.
 */

/** The chains a Portal account (a wallet) can live on. */
export type Chain = "evm" | "solana";

/** A network the API accepts USDC payments on. */
export interface PaymentNetwork {
  /** The network id used by Portal, such as `evm` or `solana`. */
  id: string;
  chain: Chain;
  /** The CAIP-2 network the x402 payment is made on, such as `eip155:8453`. */
  x402_network: string;
  /** The asset symbol, `USDC`. */
  asset: string;
  /** The USDC contract (EVM) or mint (Solana). */
  asset_address: string;
  /** The address payments are made to. */
  pay_to: string;
}

/** `GET /api/config`: the public configuration. */
export interface PortalConfig {
  /** The terms version sign-in must accept. */
  terms_version: string;
  min_deposit_micros: number;
  server_deposit_micros: number;
  server_deposit_lock_days: number;
  /** Only the networks payments are accepted on. */
  networks: PaymentNetwork[];
  screening_provider: string;
  /** Lifetime usage before KYC is required; `0` means no limit. */
  kyc_usage_limit_micros: number;
}

/** The one-off security deposit that running servers requires. */
export interface ServerDeposit {
  amount_micros: number;
  status: "locked" | "released" | "forfeited";
  locked_at: string;
  unlocks_at: string;
}

/** Identity verification state. Render from `status`. */
export interface Kyc {
  status: "none" | "required" | "verified";
  required_reason: string;
  required_at: string | null;
  verified_at: string | null;
}

/** `GET /api/me`: a Portal account, which is a wallet. */
export interface Account {
  id: string;
  address: string;
  chain: Chain;
  status: "active" | "frozen";
  /** Spendable, prepaid, non-refundable balance. */
  balance_micros: number;
  server_deposit: ServerDeposit | null;
  /** True for an active account without pending KYC and with a locked or released server deposit. */
  can_run_servers: boolean;
  terms_version: string;
  created_at: string;
  kyc: Kyc;
}

/** The kinds of ledger entry. */
export type LedgerKind =
  | "deposit"
  | "deposit_blocked"
  | "server_deposit"
  | "server_deposit_release"
  | "server_deposit_forfeit"
  | "usage";

/** One ledger entry. `amount_micros` changes the spendable balance; `held_micros` the locked deposit. */
export interface LedgerEntry {
  id: string;
  kind: LedgerKind;
  amount_micros: number;
  held_micros: number;
  balance_after_micros: number;
  reference: string;
  network: string;
  created_at: string;
}

/** `POST /api/auth/nonce`: the message the wallet signs verbatim. */
export interface SignInChallenge {
  nonce: string;
  message: string;
  expires_at: string;
}

/** `POST /api/auth/verify`: a session token and the account. Sessions last 7 days. */
export interface SignInResult {
  token: string;
  account: Account;
}

/** What the x402 facilitator reported for a settled payment (`PAYMENT-RESPONSE`). */
export interface PaymentSettlement {
  success: boolean;
  transaction?: string;
  network?: string;
  payer?: string;
  errorReason?: string;
}

/** `POST /api/deposits`: the new ledger entry and the account after the credit. */
export interface DepositResult {
  entry: LedgerEntry;
  account: Account;
  /** The on-chain settlement, when the API reported it. */
  settlement: PaymentSettlement | undefined;
}

/** `POST /api/server-deposit`: the account with its deposit locked. */
export interface ServerDepositResult {
  account: Account;
  settlement: PaymentSettlement | undefined;
}
