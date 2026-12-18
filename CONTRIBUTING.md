# Contributing

Thanks for contributing. The best changes here are small, explicit, tested, and
easy to review. [`AGENTS.md`](AGENTS.md) holds the full repository guidelines;
this document is the short path through them.

## Development Setup

Install Node 20 or later and pnpm (the version is pinned in `package.json`'s
`packageManager`; `corepack enable` picks it up), then run the checks CI runs:

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
node scripts/sync-catalog.mjs --check
pnpm pack
```

To try the CLI from the checkout, `pnpm build` and run `node dist/cli.js
<command>`.

## Making A Change

1. Branch from `main`; never commit directly to it.
2. Put a feature area in its own module under `src/`, and export anything public
   from `src/index.ts` only.
3. Add a `PortalError` subclass with a stable `code` rather than encoding new
   failure context into a message string.
4. Add or update tests in `test/` with every behaviour change, covering the
   failure paths. Tests never touch the network: use the fake servers in
   `test/support/`.
5. Document exported items with TSDoc.
6. Update `README.md`, `docs/`, and `skills/portal/SKILL.md` in the same commit
   when behaviour, the public API, or usage changes.

Do not disable lint rules without a comment saying why, skip tests, or relax CI
to get a green run. Fix the cause, or raise the blocker in the pull request.

Never run a real deposit while developing. The tests cover the x402 flow
against a local fake API and a mock facilitator.

## Changing The Catalog

The catalog is generated. Edit `scripts/curation.mjs` to rename or refile a
capability, refresh `api/tinyhumans.openapi.json` with
`node scripts/sync-catalog.mjs --fetch` in its own commit, then run
`pnpm catalog`. Capability ids are a public contract: renaming one is a
breaking change.

## Adding A Dependency

Check whether Node or an existing dependency already covers the need. If not,
add it with a caret range and say why in the pull request. A dependency the
catalog commands do not need must be imported lazily by the CLI. A dependency
with an install script must be approved in `pnpm-workspace.yaml`.

## Pull Request Checklist

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `node scripts/sync-catalog.mjs --check`
- [ ] `pnpm pack`, and the installed tarball's `portal --help` runs
- [ ] tests added or updated for behaviour changes
- [ ] documentation and the Agent Skill updated for public API or usage changes
- [ ] the pull request is focused on one logical change

Open pull requests ready for review rather than as drafts, unless the work
genuinely must not merge yet; say in the body what has to happen first.

## Commit Style

Use concise, imperative subjects scoped to one logical change:

```text
Add retry policy to the client
Document the error taxonomy
```

Never commit secrets or wallet keys; `.env` is git-ignored and new variables are
documented in `.env.example` with placeholder values.

## Security

Do not report vulnerabilities through public issues. Follow the process in
[SECURITY.md](SECURITY.md).
