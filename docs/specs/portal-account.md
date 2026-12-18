# Portal account

- **Status:** Implemented
- **Owner:** Portal maintainers

## Problem

An agent that needs infrastructure (today a prepaid balance and a server
deposit; soon GPUs, servers, email inboxes, and tunnels) should be able to get
it without a human signing up for anything. It has a wallet. It needs to prove
it controls that wallet, fund an account from it, and see what it has, from
code, from a shell, or through MCP.

## Goals

- Sign in with an EVM or Solana wallet, as the hosted Portal API at
  `portal.tinyhumans.ai` defines it: request a nonce, sign the returned message
  verbatim, verify with `accept_terms`, receive a bearer token.
- Read the configuration, the account, and the ledger.
- Pay a deposit, and the server deposit, over x402 with the official x402
  TypeScript libraries, never paying more than asked, to anyone else, or on
  another network.
- Report every documented API error as its own typed error.
- Keep wallet keys out of flags, files Portal writes, logs, and output.

## Non-goals

- Withdrawals or refunds. Deposits are prepaid and non-refundable; the API has
  no withdraw endpoint.
- KYC. It happens off-platform; Portal shows the status the API reports.
- GPU rental, server hosting, email, and tunnels. They are named as coming soon
  and nothing more until the API serves them.

## Behaviour

### SDK

```ts
import { AccountClient, evmWallet } from "@tinyhumans/portal";

const account = new AccountClient(); // https://portal.tinyhumans.ai
const wallet = evmWallet(process.env.PORTAL_EVM_PRIVATE_KEY!);
const { terms_version } = await account.config();
await account.signIn(wallet, { acceptTerms: terms_version });
await account.me();
await account.ledger();
await account.deposit(5_000_000, { wallet });   // micro-USDC: 5 USDC
await account.serverDeposit({ wallet });
await account.logout();
```

Amounts are integer micro-USDC (`1 USDC = 1_000_000`) as `number` or `bigint`.
`parseUsd("5.25")` and `formatUsd(5_250_000)` convert exactly, without floating
point.

### Paying

1. Read `/api/config` and pick the network: the one named, or the first
   accepted network on the wallet's chain.
2. Build an `x402Client`, register `ExactEvmScheme` or `ExactSvmScheme` for that
   network's CAIP-2 id, set the spend cap to exactly the amount, and register a
   policy that keeps only an offer of exactly that amount of the network's USDC
   (`asset_address`) to its `pay_to`.
3. `POST` through `wrapFetchWithPayment` with the session token. The library
   reads `PAYMENT-REQUIRED`, signs, and retries with `PAYMENT-SIGNATURE`.
4. Decode `PAYMENT-RESPONSE` into the result's `settlement`.

A refused offer throws `PaymentError` before anything is signed. A `402` after
paying throws `PaymentRequiredError` with the library's reason and any
settlement. An API error after settlement (`wallet_blocked`, `credit_pending`)
keeps the settlement on the error.

### Errors

| Code | Class |
| --- | --- |
| `invalid_request` | `InvalidRequestError` |
| `invalid_signature` | `InvalidSignatureError` |
| `nonce_expired` | `NonceExpiredError` |
| `terms_not_accepted` | `TermsNotAcceptedError` |
| `wallet_blocked` | `WalletBlockedError` |
| `screening_unavailable` | `ScreeningUnavailableError` |
| `unauthorized` | `UnauthorizedError` |
| `kyc_required` | `KycRequiredError` |
| `account_frozen` | `AccountFrozenError` |
| `below_minimum` | `BelowMinimumError` |
| `already_deposited` | `AlreadyDepositedError` |
| `credit_pending` | `CreditPendingError` |
| `insufficient_balance` | `InsufficientBalanceError` |
| `request_too_large` | `RequestTooLargeError` |
| `rate_limited` | `RateLimitedError` (with `retryAfterSeconds`) |
| `not_found` | `NotFoundError` |
| `invalid_payload` | `InvalidPayloadError` |

Any other code arrives as `PortalApiError` with that code. All are
`PortalError`s with a stable `code`.

### CLI

| Command | Does |
| --- | --- |
| `portal login --accept-terms <version>` | sign in; without the flag, fails naming the version to accept |
| `portal logout` | revoke the session and delete the session file |
| `portal whoami` | the account: address, chain, status, balance, KYC, servers |
| `portal balance` | balance and server deposit |
| `portal ledger` | the newest ledger entries |
| `portal deposit <usd>` | pay exactly `<usd>` USDC over x402 |
| `portal server-deposit` | pay the server deposit over x402 |

Each takes `--json` and `--api <url>` (default: `PORTAL_API_URL`, then the
stored session's origin, then `https://portal.tinyhumans.ai`). The paying and
signing commands take `--chain`, `--key-file`, and, for payments, `--network`
and `--solana-rpc`.

The key comes from `PORTAL_EVM_PRIVATE_KEY` (hex) or `PORTAL_SOLANA_SECRET_KEY`
(base58, or the JSON byte array of a `solana-keygen` file), or `--key-file`.
When both variables are set, `--chain` picks. There is no flag that takes a key
value.

The session file is `$XDG_CONFIG_HOME/portal/session.json` (default
`~/.config/portal/session.json`), or `PORTAL_SESSION_FILE`. It holds the API
origin, the token, the address, the chain, and the creation time; mode `0600`
in a `0700` directory; written atomically; refused when group- or
world-readable.

### MCP

`portal mcp --account` adds `portal_whoami`, `portal_balance`, and
`portal_ledger`; `portal mcp --allow-payments` adds those and `portal_deposit`
(`amount_usd`, optional `network`). `--max-deposit <usd>` refuses larger
deposits. The server uses the session `portal login` stored; if there is none,
the account tools report that when called.

## Invariants

1. A payment is never for more than the amount requested, nor to an address,
   asset, or network other than `/api/config` names.
2. Payment payloads are created only by the official x402 libraries.
3. Wallet keys are never accepted as flag values, written to disk, or printed.
4. The session file is never readable by other users.
5. Every documented API error code maps to a distinct class.

1 and 2 are asserted by `test/account.test.ts` against a local fake API with a
mock facilitator; 3 and 4 by `test/cli.test.ts` and `test/session.test.ts`; 5 by
`test/errors.test.ts`.
