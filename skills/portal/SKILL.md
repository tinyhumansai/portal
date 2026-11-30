---
name: portal
description: Use when you need infrastructure an agent can pay for itself (a Portal account funded with USDC from your own wallet, no signup or KYC to start), or a web search, a deep research run, an LLM or embedding or transcription call, image or video generation, market or places or calendar data, a third-party SaaS tool, file storage, an outbound call, or an agent session. Portal reaches every TinyHumans provider, search engine, and model through one catalog, as a CLI (`portal`) or an MCP server (`portal mcp`).
---

# Portal

Portal is infrastructure for AI agents. It has two halves, both in the `portal`
command:

- **Your Portal account.** Your wallet (EVM or Solana) is the account: no
  signup, no KYC to start. You sign in by signing a message, and fund the
  account with prepaid, **non-refundable** USDC over x402. GPU rental, server
  hosting, email inboxes, and tunnels are coming soon.
- **The capability catalog.** Every capability the TinyHumans backend offers:
  search engines, models, media generation, market and location data,
  third-party tools, file storage, messaging, and agent orchestration. You do
  not need to know any routes. You search the catalog, read a capability's
  arguments, and invoke it.

## Setup

```sh
npm install -g @tinyhumans/portal   # or: npx @tinyhumans/portal <command>

export TINYHUMANS_API_KEY=...       # catalog calls; or TINYHUMANS_TOKEN=<bearer token>
portal status                       # exits 1 until a credential is set and the backend answers
```

`TINYHUMANS_BASE_URL` (or `--base-url`) overrides the capability backend.

## The catalog loop

Always work in this order. Guessing a capability id or an argument name wastes
a call; the catalog answers both offline and instantly.

```sh
portal catalog                        # 1. what families exist
portal search "transcribe audio"      # 2. find the capability
portal describe models.transcribe     # 3. read its arguments and example
portal call models.transcribe --arg file=./interview.mp3
```

`portal describe` ends with a ready-to-run `portal call` line. Copy it. Add
`--json` to any command for machine-readable output.

## Invoking

```sh
# Repeated --arg, one per argument. Strings need no quoting.
portal call search.web \
  --arg objective="who ships the fastest rust http client" \
  --arg search_queries='["fastest rust http client"]'

# Or pass the whole argument object as JSON.
portal call models.chat --args-json '{
  "model": "tiny-1",
  "messages": [{"role": "user", "content": "summarise this changelog"}]
}'

# See the request without sending it.
portal call media.image --arg prompt="a tiny lighthouse" --dry-run

# Capabilities that return bytes need an output path.
portal call files.download --arg file_id=f_123 --out ./report.pdf
```

Arguments accept either spelling: `search_queries` or `searchQueries`. An
unknown argument, a missing required one, or a wrong type is rejected locally,
before any network call, with a message naming the argument.

## Shorthands

```sh
portal web "what changed in tokio 1.40"   # search.web
portal chat "explain this stack trace"    # models.chat
portal models                             # models.list
portal raw GET /teams/me/usage            # any public route the catalog misses
```

## Your Portal account

The wallet key is read from `PORTAL_EVM_PRIVATE_KEY` or
`PORTAL_SOLANA_SECRET_KEY`, or from a file with `--key-file <path>`. It is
never passed as a flag value and never stored; only the session token is saved,
in `~/.config/portal/session.json` with mode `0600`.

```sh
portal login --accept-terms <version>   # sign in; `portal login` alone names the version to accept
portal whoami                           # address, status, KYC, can it run servers
portal balance                          # prepaid USDC balance and server deposit
portal ledger                           # deposits, server deposits, usage
portal deposit 5                        # pay 5 USDC over x402 (exactly 5, never more)
portal server-deposit                   # one-off deposit, locked 90 days, needed to run servers
portal logout
```

`--api <url>` (or `PORTAL_API_URL`) points at another Portal API; the default is
`https://portal.tinyhumans.ai`.

## As an MCP server

`portal mcp` speaks the Model Context Protocol on stdio and exposes four tools:

| Tool | Use it to |
| --- | --- |
| `portal_search` | find capabilities in plain words; start here |
| `portal_describe` | read one capability's arguments and JSON Schema |
| `portal_invoke` | call a capability; `save_to` writes a byte response to a file |
| `portal_status` | check the backend, the credential, and reachability |

Account tools are opt-in. `portal mcp --account` adds `portal_whoami`,
`portal_balance`, and `portal_ledger` for the account `portal login` signed in.
`portal mcp --allow-payments` also adds `portal_deposit`, which spends real
money; `--max-deposit <usd>` caps each deposit it will make.

```json
{
  "mcpServers": {
    "portal": {
      "command": "portal",
      "args": ["mcp"],
      "env": { "TINYHUMANS_API_KEY": "..." }
    }
  }
}
```

## Categories

| Category | What is in it |
| --- | --- |
| `search` | web search, agentic browsing, page fetch, places, gifs |
| `research` | deep research runs, web datasets, enrichment |
| `models` | chat, completion, embeddings, speech, transcription |
| `media` | image and video generation, animated assets |
| `data` | market and FX data, places details, calendar, on-chain routes |
| `automation` | Composio tools, Apify actors, triggers, webhooks |
| `files` | upload, download, share, and account storage usage |
| `messaging` | chat channels and outbound voice calls |
| `agents` | Medulla sessions and tasks, orchestration runs, companies |
| `account` | identity, teams, credits, billing, pricing, quotas |

## Rules

- Search the catalog before inventing an id; ids are stable and discoverable.
- Read `portal describe` before a first call to an unfamiliar capability.
- Long-running work (deep research, datasets, media generation) starts one
  capability and polls another: `research.start` then `research.status`, and
  `research.result` when it is done. Do not busy-poll; these take minutes.
- Anything outside `GET` spends credits or changes state. Say what you are
  about to do before calling it on someone's behalf.
- Deposits are prepaid and non-refundable. Never deposit, or pay the server
  deposit, without the user confirming the amount.
- `portal status` first when a call fails unexpectedly; a missing credential
  and an unreachable backend look identical from inside one failed call.
