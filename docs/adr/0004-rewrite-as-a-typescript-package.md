# 4. Rewrite Portal as one TypeScript package

- **Status:** Accepted
- **Date:** 2026-11-30
- **Supersedes:** [ADR 2](0002-generate-the-capability-catalog.md) and
  [ADR 3](0003-four-mcp-tools.md). Their decisions carry over, restated below
  for the new code; what changed is called out.

## Context

Portal was a Rust crate wrapping the vendored TinyHumans SDK: a capability
catalog of about two hundred backend operations, served as a library, a CLI, an
MCP server, and an Agent Skill, all behind a TinyHumans API key.

Portal is now positioned as infrastructure for AI agents. Your wallet (EVM or
Solana) is your account, with no signup and no KYC to start, funded with
prepaid, non-refundable USDC over [x402](https://x402.org). The hosted API at
`portal.tinyhumans.ai` serves wallet sign-in, the account, its ledger, and two
x402-paid endpoints (deposits and the server deposit). GPU rental, server
hosting, email inboxes, and tunnels are coming.

Three facts made a rewrite the right move rather than an extension:

- The official x402 client libraries are TypeScript (`@x402/fetch`,
  `@x402/evm`, `@x402/svm`). Payments must use them and nothing hand-rolled, so
  the paying client has to live where they do.
- The people and agents using Portal mostly reach it through `npx`, MCP
  configuration, and JavaScript runtimes. A native binary per platform was the
  most expensive part of the Rust release and the least used.
- The official MCP SDK is also TypeScript, and the hand-written JSON-RPC server
  had already been the source of protocol bugs (an unknown tool answered with
  `-32601`, undeclared tool arguments silently accepted).

## Decision

### One package

`@tinyhumans/portal`: ESM only, Node 20 or later, TypeScript in strict mode
(`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), built with `tsup`
(bundled ESM plus a single `index.d.ts`), linted with `typescript-eslint`'s
strict type-checked rules, tested with `vitest`, managed with pnpm. One package
carries the SDK, the `portal` binary, the MCP server, and the Agent Skill.

The CLI imports the wallet, x402, and MCP libraries lazily, so a catalog
command (`portal search`) never loads them and starts in tens of milliseconds.

### The account client

`AccountClient` covers the hosted API as documented publicly: `config`,
`signIn` (nonce, sign, verify with `accept_terms`), `me`, `ledger`, `logout`,
`deposit(amountMicros)`, and `serverDeposit()`.

- **Wallets.** `evmWallet(privateKey | viem LocalAccount)` signs with EIP-191
  `personal_sign`; `solanaWallet(secretKey | Kit signer)` signs ed25519 over the
  UTF-8 message. The same object hands the x402 scheme its signer.
- **Payments use the official x402 packages only.** `wrapFetchWithPayment`
  from `@x402/fetch`, `ExactEvmScheme` from `@x402/evm`, `ExactSvmScheme` from
  `@x402/svm`. Portal never builds, signs, or encodes a payment.
- **Each payment is capped at exactly its amount.** The x402 clients cap a
  payment at $1 by default. A deposit instead sets the spend cap to the exact
  amount requested (`setSpendControls({ maxAmountPerPayment })`) and registers
  a policy that keeps only an offer for precisely that many micro-USDC of the
  network's USDC, to the `pay_to` address and on the network `/api/config`
  lists. A server that asks for anything else is refused before signing.
- **Signing in accepts the Terms, so it is never defaulted.** `signIn` requires
  the terms version explicitly; `portal login` requires `--accept-terms`.
- **Typed errors.** Every documented error code maps to its own class
  (`KycRequiredError`, `WalletBlockedError`, `CreditPendingError`, ...), with
  `PaymentRequiredError` for a `402` the library could not satisfy and
  `PaymentError` for a payment refused or failed on this side. An error that
  arrives after settlement keeps the settlement, so a caller can see the money
  moved.

### The capability catalog is kept

Same ids, aliases, categories, typed arguments, offline search ranking,
`TINYHUMANS_API_KEY` / `TINYHUMANS_TOKEN` / `TINYHUMANS_BASE_URL`, and the same
serialized shape (`portal catalog --json` is unchanged).

- **Generation** (carried over from ADR 2): `scripts/sync-catalog.mjs` reads the
  committed contract snapshot `api/tinyhumans.openapi.json` and now writes
  `src/catalog/generated.ts` and `api/portal.catalog.json`; CI runs `--check`.
  Editorial metadata stays in `scripts/curation.mjs`. Ported faithfully: the
  first regeneration reproduced `api/portal.catalog.json` byte for byte.
- **The allowlist is a committed file.** The generator used to parse the
  vendored SDK's Rust route registry. It now reads `api/public-routes.json`,
  snapshotted from that registry (SDK commit `9f3a568`). Changing it is a
  reviewed edit. The `vendor/sdk` submodule is removed.
- **Transport is native `fetch`.** The SDK owned transport, headers, the
  `{success, data}` envelope, and the raw-route guard. Portal now does these
  itself, with the same rules: an unsuccessful envelope is an error even under
  a `200`; administrative routes and webhook receivers are refused by `raw`;
  credentials are refused over non-loopback `http://`.
- **Argument validation stays offline** (`plan` is a pure function), with the
  same rejection order and messages.

### The CLI

Commander, with the same catalog commands and flags as before (`catalog`,
`search`, `describe`, `call --arg/--args-json/--out/--dry-run`, `models`,
`chat`, `web`, `raw`, `status`, `mcp`, `skill`, `--json`, `--base-url`), plus
`login`, `logout`, `whoami`, `balance`, `ledger`, `deposit <usd>`, and
`server-deposit`. Exit codes: `0` success, `1` a failed command (`portal:
<message>` on stderr, nothing on stdout), `2` a usage error.

- **`portal status` exits `1` when it is not ready**: no credential, or an
  unreachable backend. It still prints the full report on stdout, and says on
  stderr why it failed. A health check that always exits `0` cannot be used in
  a script or a CI gate.
- **Wallet keys never arrive as flag values**, which end up in shell history
  and process listings: they come from `PORTAL_EVM_PRIVATE_KEY`,
  `PORTAL_SOLANA_SECRET_KEY`, or `--key-file <path>`. The key is never stored.
- **The session** (token, address, chain, API origin) is stored in
  `$XDG_CONFIG_HOME/portal/session.json` (default `~/.config`), created `0600`
  in a `0700` directory and written atomically. A session file other users can
  read is refused.

### The MCP server

Built on the official `@modelcontextprotocol/sdk`. The four tools from ADR 3
are kept with the same names and schemas, for the same reason: the catalog is
searched at runtime instead of advertised as two hundred tools.

- **An unknown tool is `-32602` (Invalid params)**, as the specification lists
  it. The SDK's high-level `McpServer` answers an unknown tool with a tool
  result, so the server uses the low-level `Server`.
- **Tool arguments are validated against each tool's schema.** Every schema
  sets `additionalProperties: false`, and now that is enforced: an undeclared
  argument, a missing required one, or a wrong type is a tool error the model
  can read and correct, matching how a capability's own argument errors were
  already reported (and the specification's guidance that input validation
  errors are tool execution errors).
- **Framing errors are answered.** The SDK's stdio transport drops a line that
  is not JSON or not a valid message. Portal's `LineTransport` (an SDK
  `Transport`) answers `-32700` and `-32600` itself and passes valid messages to
  the SDK. It also answers requests already received before closing when stdin
  ends.
- **Account tools are opt-in.** `--account` adds `portal_whoami`,
  `portal_balance`, and `portal_ledger`; `--allow-payments` adds
  `portal_deposit`, which spends real, non-refundable money, and
  `--max-deposit <usd>` caps it.

### Coming soon

`portal.gpus`, `portal.servers`, `portal.email`, and `portal.tunnels` are
descriptors marked `available: false` whose `require()` throws
`ComingSoonError`. No endpoints, request shapes, or prices are invented for
them; the real clients replace them when the API ships them.

## What was dropped, and why

- **The Rust crate, its examples, `cargo-deny`, and the per-platform binary
  release.** Replaced by the npm package and a publish workflow (tag-triggered,
  with npm provenance). Supply-chain checks are Dependabot and pnpm's
  build-script allowlist.
- **The 90% per-file line-coverage gate.** It was a `cargo-llvm-cov` script.
  The TypeScript suite covers the same behaviours (search ranking, argument
  validation, request planning, error mapping, MCP framing, session file
  permissions) plus the account and payment flows; a coverage gate can be
  added with `@vitest/coverage-v8` if wanted.
- **The byte transport's refusal of query and body arguments.** It existed
  because the SDK's byte request sent only the path. The new transport sends
  the whole request, so `models.speak` (a `POST` with a body that returns
  audio) now works through `invokeBytes` and `portal call --out`.
- **The `x-sdk-client: tinyhumans-rust` header** is now
  `portal-typescript/<version>`.

## Consequences

- One `npm install` gives an agent the account, the catalog, the CLI, and the
  MCP server. Node 20 is now required; there is no native binary.
- Paying is safe by construction: exact cap, exact offer, official libraries.
  A misconfigured or malicious server cannot make a deposit pay more, to
  someone else, or on another network.
- The black-box e2e suite (`@tinyhumans/portal-e2e`) passes against the new
  binary except where it encoded the bugs fixed here; those tests need their
  expectations updated (see the pull request).
- Changing the public-route allowlist is now a manual, reviewed edit of
  `api/public-routes.json` rather than an SDK bump.
