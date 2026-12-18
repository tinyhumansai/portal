# Portal

Infrastructure for AI agents. No signup and no KYC to start: your wallet (EVM or
Solana) is your Portal account, funded with prepaid USDC over
[x402](https://x402.org). GPU rental, server hosting, email inboxes, and tunnels
are coming soon. Today the same package also opens every TinyHumans provider,
search engine, and model through one **capability catalog**.

`@tinyhumans/portal` is an SDK, a CLI (`portal`), an MCP server
(`portal mcp`), and an Agent Skill, in one npm package.

```sh
npm install -g @tinyhumans/portal        # or: npx @tinyhumans/portal <command>

portal login --accept-terms <version>    # sign in with your wallet (`portal login` names the version)
portal deposit 5                         # 5 USDC over x402, prepaid and non-refundable
portal balance

portal search "transcribe audio"         # find a capability
portal describe models.transcribe        # read its arguments
portal call models.transcribe --arg file=./interview.mp3
```

Node 20 or later.

## Your Portal account

The hosted API lives at `https://portal.tinyhumans.ai`. An account is a wallet:
you sign a challenge to sign in, and pay deposits from a wallet over x402.

```sh
export PORTAL_EVM_PRIVATE_KEY=0x...      # or PORTAL_SOLANA_SECRET_KEY, or --key-file <path>

portal login                             # names the Terms version you must accept
portal login --accept-terms <version>    # signs in; the session lasts 7 days
portal whoami                            # address, status, KYC, can it run servers
portal balance                           # prepaid balance and server deposit
portal ledger                            # deposits, server deposits, usage
portal deposit 25.50                     # pays exactly 25.50 USDC
portal server-deposit                    # one-off deposit, locked 90 days, to run servers
portal logout
```

- **Keys stay yours.** A key is read from `PORTAL_EVM_PRIVATE_KEY`,
  `PORTAL_SOLANA_SECRET_KEY` (base58 or a `solana-keygen` JSON file's bytes), or
  `--key-file`; never from a flag value, never stored. Only the session token
  is saved, in `~/.config/portal/session.json` with mode `0600`.
- **Payments are exact.** Deposits use the official x402 libraries
  (`@x402/fetch`, `@x402/evm`, `@x402/svm`). Each is capped at exactly the
  amount you asked for, to the address, asset, and network the API's config
  lists; anything else is refused before signing.
- **Prepaid and non-refundable.** Credit is spent on Portal; it is never
  withdrawn or refunded.
- **KYC when warranted.** Not to start; the API asks for it past a usage limit
  or when screening or abuse requires it, and `portal whoami` shows why.

`--api <url>` or `PORTAL_API_URL` points at another Portal API.

## The capability catalog

202 TinyHumans backend operations, each with a stable identifier, a category,
typed arguments, and documentation taken from the deployed OpenAPI contract.
An agent that has never seen this API can search the catalog in plain words,
read a capability's arguments, and invoke it, without knowing a single route.

```sh
export TINYHUMANS_API_KEY=...            # or TINYHUMANS_TOKEN=<bearer token>
portal status                            # exits 1 until a credential is set and the backend answers

portal catalog                           # the ten categories and their sizes
portal catalog --category search         # what is in one of them
portal search "deep research"            # rank the catalog against a question
portal describe research.start           # arguments, route, and an example call

portal call search.web \
  --arg objective="who ships the fastest rust http client" \
  --arg search_queries='["fastest rust http client"]'

portal call media.image --arg prompt="a tiny lighthouse" --dry-run
portal call files.download --arg file_id=f_123 --out ./report.pdf

portal web "what changed in tokio 1.40"  # shorthand for search.web
portal chat "explain this stack trace"   # shorthand for models.chat
portal models                            # shorthand for models.list
portal raw GET /teams/me/usage           # any public route the catalog misses
```

Arguments accept either spelling, `search_queries` or `searchQueries`. An
unknown argument, a missing required one, or a wrong type is rejected locally,
before any network call, naming the argument at fault. Every command takes
`--json`.

| Category | Count | What is in it |
| --- | --- | --- |
| `search` | 8 | web search, agentic browsing, page fetch, places, gifs |
| `research` | 7 | deep research runs, web datasets, enrichment |
| `models` | 6 | chat, completion, embeddings, speech, transcription |
| `media` | 10 | image and video generation, animated assets |
| `data` | 14 | market and FX data, place details, calendar, on-chain routes |
| `automation` | 20 | Composio tools, Apify actors, triggers, webhooks |
| `files` | 9 | upload, download, share, storage usage |
| `messaging` | 8 | chat channels and outbound voice calls |
| `agents` | 43 | Medulla sessions and tasks, orchestration, companies |
| `account` | 77 | identity, teams, credits, billing, pricing, quotas |

The whole table ships as [`api/portal.catalog.json`](api/portal.catalog.json)
(also importable as `@tinyhumans/portal/catalog.json`).

## Exit codes

`0` success; `1` a failed command, reported on stderr as `portal: <message>`
with nothing on stdout; `2` a usage error. `portal status` exits `1` when it is
not ready to make calls (no credential, or the backend is unreachable), after
printing its report.

## MCP server

`portal mcp` speaks the Model Context Protocol on stdio, built on the official
`@modelcontextprotocol/sdk`. It always serves four catalog tools:
`portal_search`, `portal_describe`, `portal_invoke`, and `portal_status`. Four
rather than 202, because a tool definition per capability would crowd out the
conversation it is meant to serve; the catalog is searched at runtime instead.

Account tools are opt-in:

| Flag | Adds |
| --- | --- |
| `--account` | `portal_whoami`, `portal_balance`, `portal_ledger` |
| `--allow-payments` | the above and `portal_deposit`, which spends real money |
| `--max-deposit <usd>` | refuses any `portal_deposit` above this amount |

```json
{
  "mcpServers": {
    "portal": {
      "command": "npx",
      "args": ["-y", "@tinyhumans/portal", "mcp"],
      "env": { "TINYHUMANS_API_KEY": "..." }
    }
  }
}
```

Tool arguments are checked against each tool's schema: an undeclared argument,
a missing one, or a wrong type is a tool error the model can correct. An
unknown tool is JSON-RPC `-32602`.

## SDK

```ts
import { Portal, evmWallet, catalog } from "@tinyhumans/portal";

// Discovery needs no credential and no network.
catalog.search("web search")[0]?.id;            // "search.web"
catalog.find("search.web")?.provider;           // "Parallel AI"

const portal = Portal.fromEnv();                 // TINYHUMANS_*, PORTAL_API_URL
const results = await portal.invoke("search.web", {
  objective: "who ships the fastest rust http client",
  search_queries: ["fastest rust http client"],
});

const wallet = evmWallet(process.env.PORTAL_EVM_PRIVATE_KEY!);
const { terms_version } = await portal.account.config();
await portal.account.signIn(wallet, { acceptTerms: terms_version });
const { account, settlement } = await portal.account.deposit(5_000_000, { wallet }); // micro-USDC

portal.gpus.available;                           // false: coming soon
```

| Export | What it is |
| --- | --- |
| `Portal` | the facade: `account`, `capabilities`, `search`, `describe`, `invoke`, and the coming-soon products |
| `AccountClient` | the hosted Portal API: `config`, `signIn`, `me`, `ledger`, `deposit`, `serverDeposit`, `logout` |
| `evmWallet`, `solanaWallet` | wallets from a key, a viem account, or a Solana Kit signer |
| `CatalogClient` | capability calls: `invoke`, `invokeBytes`, `raw`, `reachability` |
| `catalog` | offline discovery: `find`, `search`, `describe`, `inputSchema`, ... |
| `plan` | pure argument validation and request planning |
| `SessionStore` | the session file `portal login` writes |
| `parseUsd`, `formatUsd` | exact USD and micro-USDC conversion |
| `PortalError` and subclasses | one class per failure, with a stable `code` |

## Configuration

| Variable | Meaning | Default |
| --- | --- | --- |
| `TINYHUMANS_API_KEY` | Catalog API key, sent as `x-api-key` | unset |
| `TINYHUMANS_TOKEN` | Catalog bearer token, sent as `Authorization` | unset |
| `TINYHUMANS_BASE_URL` | Capability backend origin | `https://api.tinyhumans.ai` |
| `PORTAL_API_URL` | Portal API origin | `https://portal.tinyhumans.ai` |
| `PORTAL_EVM_PRIVATE_KEY` | EVM wallet key (hex) for `login` and payments | unset |
| `PORTAL_SOLANA_SECRET_KEY` | Solana wallet key (base58 or JSON bytes) | unset |
| `PORTAL_SOLANA_RPC_URL` | Solana RPC used to build payments | the x402 library's |
| `PORTAL_SESSION_FILE` | Where the session is stored | `~/.config/portal/session.json` |

Secrets are never printed: `portal status` and every rendering report the
credential *kind*, not the secret.

## How the catalog is built

`scripts/sync-catalog.mjs` reads the committed contract snapshot at
`api/tinyhumans.openapi.json`, intersects it with the public-route allowlist in
`api/public-routes.json` (so Portal can never expose an administrative route or
a webhook receiver), and generates `src/catalog/generated.ts` and
`api/portal.catalog.json`.

```sh
pnpm catalog                             # regenerate from the snapshot
pnpm catalog:check                       # what CI runs
node scripts/sync-catalog.mjs --fetch    # refresh the snapshot from the backend
```

Editorial metadata (which family a route belongs to, which product serves it,
and the short id an agent types) lives in `scripts/curation.mjs`.

## Development

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build                               # dist/
pnpm pack                                # the npm tarball
```

See [`AGENTS.md`](AGENTS.md) for the working agreement and [`docs/`](docs/) for
the specifications and decisions behind the code.
