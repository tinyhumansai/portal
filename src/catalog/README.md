# `catalog`

The table of everything Portal can invoke on the TinyHumans backend, and
discovery over it.

## Design

`generated.ts` holds `CAPABILITIES`, written by `scripts/sync-catalog.mjs` from
the committed OpenAPI snapshot and intersected with the public-route allowlist
in `api/public-routes.json`, plus that allowlist itself (`PUBLIC_ROUTES`,
`UNEXPOSED_ROUTES`) for the raw-route guard. It is data only: no logic and no
I/O, so every surface (SDK, CLI, MCP server) shares one description of each
operation and a lookup cannot fail for want of a file.

`types.ts` is the vocabulary that table is written in. Field names are the
serialized names (`wire_name`), so a capability's TypeScript view and its
`portal catalog --json` view are the same object. `index.ts` is the discovery
layer.

## Public surface

- `find`: resolve an identifier or alias.
- `search`: rank the table against plain words, best match first.
- `all`, `size`, `inCategory`, `inGroup`, `providers`, `groups`: enumerate.
- `describe` and `inputSchema`: the view and the JSON Schema both
  `portal describe --json` and the MCP server hand to a model.
- `isUnexposedRoute`: whether `raw` must refuse a route (administrative routes
  and webhook receivers).

## Constraints

- **Never edit `generated.ts`.** Change `scripts/curation.mjs` and regenerate;
  CI runs `node scripts/sync-catalog.mjs --check`.
- **Identifiers are a public contract.** They appear in the Agent Skill, in
  documentation, and in whatever agents and scripts have already been written
  against them. `test/catalog.test.ts` pins the flagship ones.
- Search requires every term to match. A query that matches nothing returns
  nothing rather than the whole catalog; only an empty query returns everything.
