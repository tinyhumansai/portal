# Repository Guidelines

This file is the single source of truth for how humans and coding agents work
in this repository. `CLAUDE.md` is a symlink to this file, so every agent reads
the same instructions.

## What This Repository Is

`@tinyhumans/portal`: infrastructure for AI agents, as one npm package with an
SDK, a CLI (`portal`), an MCP server (`portal mcp`), and an Agent Skill.

It has two halves:

- **The Portal account.** A client for the hosted Portal API at
  `portal.tinyhumans.ai`: wallet sign-in (EVM or Solana), the account and its
  ledger, and deposits paid in USDC over x402 with the official x402 libraries.
  GPU rental, server hosting, email, and tunnels are announced as coming soon.
- **The capability catalog.** About two hundred TinyHumans backend operations,
  each with a stable identifier, a category, typed arguments, and documentation
  generated from the backend's OpenAPI contract.

This is a **public** repository. Never commit secrets, infrastructure details
(clusters, cloud accounts, internal hosts), or links and paths to private
repositories. Describe the hosted Portal API only by its public behaviour at
`portal.tinyhumans.ai`.

The catalog is an invariant: a change that adds a surface reuses it, and a
change that adds a capability belongs in the generator, not in hand-written
code. Payments are another: they go through `@x402/fetch`, `@x402/evm`, and
`@x402/svm` only; nothing in this repository builds, signs, or encodes a
payment itself.

## Project Structure

```text
src/
├── index.ts            # the entire public export surface
├── portal.ts           # the Portal facade
├── errors.ts           # PortalError and every subclass, API error mapping
├── config.ts           # environment variables and defaults
├── version.ts          # VERSION, injected at build time
├── catalog/
│   ├── types.ts        # Capability, Param, Category, and friends
│   ├── generated.ts    # GENERATED: do not edit; see scripts/sync-catalog.mjs
│   └── index.ts        # find, search, describe, inputSchema, the raw-route guard
├── invoke.ts           # plan(): pure argument validation and request planning
├── capabilities.ts     # CatalogClient: resolve, guard, plan, send
├── account/
│   ├── types.ts        # the Portal API's data types
│   ├── wallets.ts      # EVM and Solana wallets
│   ├── money.ts        # exact USD and micro-USDC conversion
│   └── client.ts       # AccountClient: sign-in, account, ledger, x402 deposits
├── session.ts          # the CLI's session file
├── coming-soon.ts      # placeholders for unreleased products
├── mcp/
│   ├── tools.ts        # tool definitions, argument checks, and handlers
│   ├── transport.ts    # line-delimited JSON-RPC transport for the MCP SDK
│   └── server.ts       # the MCP server, on @modelcontextprotocol/sdk
└── cli/
    ├── main.ts         # the `portal` executable
    ├── program.ts      # the command tree (commander) and catalog commands
    ├── account.ts      # account commands, loaded lazily
    ├── render.ts       # human-readable output
    └── skill.ts        # the embedded Agent Skill
skills/portal/SKILL.md  # the Agent Skill, embedded in the build
scripts/
├── sync-catalog.mjs    # generates the catalog from the contract snapshot
└── curation.mjs        # the editorial metadata the generator layers on
api/
├── tinyhumans.openapi.json  # pinned public contract snapshot
├── public-routes.json       # the public-route allowlist
└── portal.catalog.json      # the generated catalog, as JSON
test/                   # vitest suites; test/support holds the fake servers
docs/
├── specs/              # behaviour and architecture specifications
├── plans/              # test-first implementation plans
└── adr/                # immutable architecture decision records
```

### The catalog is generated

`src/catalog/generated.ts` and `api/portal.catalog.json` are written by
`scripts/sync-catalog.mjs`. Never hand-edit them; CI runs the generator with
`--check` and fails on drift.

- Route data, parameters, and summaries come from the committed contract
  snapshot at `api/tinyhumans.openapi.json`.
- Editorial metadata (capability groups, provider labels, short ids, category
  corrections) lives in `scripts/curation.mjs`.
- The route set is intersected with `api/public-routes.json`. Administrative
  routes and webhook receivers must never be added to its `public` list.
- Refresh the snapshot with `node scripts/sync-catalog.mjs --fetch`, in its own
  commit, so the catalog diff is reviewable.

A capability identifier is a public contract. Renaming one is a breaking change
to every agent and Skill that uses it, not a refactor; `test/catalog.test.ts`
pins the flagship ids for exactly this reason. The serialized catalog shape
(`portal catalog --json`) is a contract too.

## Build And Test

Run every command from the repository root. These are the contract; CI runs
exactly them, so a green local run should mean a green CI run.

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
node scripts/sync-catalog.mjs --check
pnpm pack
```

Supporting commands:

- `pnpm build`: build `dist/` with tsup.
- `pnpm vitest run test/<file>`: run one suite while iterating.
- `node dist/cli.js <command>`: drive the built CLI from the checkout.
- `pnpm catalog`: regenerate the catalog.

To check the CLI against the black-box e2e suite (`@tinyhumans/portal-e2e`),
pack the package, install the tarball somewhere outside the repository, and
point the suite at the installed `portal` with `--bin`.

Never skip, `.skip`, or delete a failing test to make a command pass. Fix the
root cause, or stop and report the blocker.

## Coding Style

TypeScript in strict mode, ESM, Node 20 or later. `typescript-eslint`'s strict
type-checked rules are the style guide; do not disable a rule without a comment
saying why.

- `camelCase` for functions, variables, and methods; `PascalCase` for types and
  classes; `SCREAMING_SNAKE_CASE` for constants. The catalog's serialized
  field names (`wire_name`, `read_only`) are wire names and stay as they are.
- Name things for what they are, not for their layer.
- Keep the public surface minimal and export it from `src/index.ts` only.
- No `any`. Narrow `unknown` at the boundary.
- Credentials and tokens live in private (`#`) fields and never reach
  `toJSON`, `util.inspect`, logs, or errors.

### Errors

- Every failure is a `PortalError` subclass in `src/errors.ts` with a stable
  snake_case `code`. Add a class rather than encoding new context into a
  message; callers branch on the class or the code, never on the text.
- Messages are lowercase, without trailing punctuation, and never contain a
  secret or a key.
- Every documented Portal API error code maps to its own class through
  `apiError`; add new codes to `API_ERROR_CLASSES` and its test.

### Dependencies

Adding a dependency is a design decision. Check whether Node or an existing
dependency already covers the need. Pin a caret range (the x402 packages use a
tilde range, as their own packages do), and say in the pull request why it is
needed. Anything only the account or MCP side needs must be imported lazily by
the CLI, so catalog commands stay fast. A dependency with an install script
must be approved in `pnpm-workspace.yaml`.

Keep `pnpm-lock.yaml` committed.

## Testing

- Tests live in `test/` and use vitest. Shared fixtures go in `test/support/`.
- Integration tests use the local fake servers in `test/support/fake-server.ts`
  for both the capability API and the Portal API, including the x402 `402`
  flow with a mock facilitator. Tests never touch the network.
- Use descriptive, behavioural test names: `rejects an empty name`, not
  `test 2`.
- Cover the failure paths, not just the happy path. Every new error class needs
  a test that produces it.
- Tests must be deterministic and independent of network, wall-clock time, and
  execution order.

Write the test first when fixing a bug: a failing test that reproduces the
report, then the fix that turns it green.

## Documentation

- Every exported item gets a TSDoc comment; every module starts with a comment
  saying what it is for.
- Keep `README.md`, `docs/`, and `skills/portal/SKILL.md` aligned with code
  changes in the same commit that changes behaviour. `portal skill` prints the
  embedded Skill, so it ships with the CLI it describes.
- Write accepted behaviour and constraints in `docs/specs/` before creating a
  linked, implementation-ordered plan in `docs/plans/`.
- Keep every Markdown file, including this one, at 500 lines or fewer.

## Git Workflow

- Never commit directly to `main`. Branch first, one branch per logical change.
- Do feature work in a git worktree so the main checkout stays clean.
- Commit subjects are concise and imperative, under about 72 characters.
- Make small, focused commits that each cover one logical change.
- Never commit secrets. `.env` is git-ignored; document new variables in
  `.env.example` with placeholder values.
- Never force-push a shared branch, rewrite published history, or bypass hooks
  with `--no-verify`.

## Pull Requests

Open pull requests ready for review, not as drafts, unless the work genuinely
must not merge yet. A pull request should:

- summarize what changed and why, in a few sentences;
- call out public API or behaviour changes explicitly, or state "None";
- list the validation commands actually run, with their outcome;
- link the related issue;
- include updated tests, docs, and the Skill in the same change.

The template in `.github/PULL_REQUEST_TEMPLATE.md` encodes this checklist.

## Releases

`.github/workflows/publish.yml` publishes to npm, with provenance, when a tag
`vX.Y.Z` matching `package.json`'s `version` is pushed. Bump the version in a
pull request, merge it, then tag the merge commit. Follow semantic versioning;
before 1.0, a breaking change is a minor bump.

## Agent Working Agreement

For automated contributors specifically:

1. **Read before writing.** Inspect the surrounding module and match its
   conventions and comment density.
2. **Verify, do not assume.** Run the contract commands and read their output
   before reporting a task complete. Never claim a check passed that you did
   not run.
3. **Stay in scope.** Implement what was asked. Do not opportunistically
   refactor, reformat, or upgrade dependencies.
4. **No placeholders in delivered code**, beyond the deliberate coming-soon
   descriptors. If something cannot be finished, say so explicitly.
5. **Do not weaken the guardrails.** Never relax a lint, skip a test, or loosen
   CI to get a green run. Fix the cause.
6. **Secrets stay out.** Never read, echo, or commit `.env` contents, tokens,
   wallet keys, or credentials, and never paste them into a pull request or
   issue.
7. **Money is real.** Never run `portal deposit`, `portal server-deposit`, or
   `portal_deposit` against the hosted API as part of development or testing.
8. **Ask only when blocked.** Make routine judgment calls yourself; escalate
   only irreversible decisions or genuine forks with no clear default.
