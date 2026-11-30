# `mcp`

The Model Context Protocol server behind `portal mcp`, built on the official
`@modelcontextprotocol/sdk`.

## Design

Four catalog tools (`portal_search`, `portal_describe`, `portal_invoke`,
`portal_status`) rather than one per capability. The reasoning is in
[ADR 4](../../docs/adr/0004-rewrite-as-a-typescript-package.md), carried over
from the Rust-era ADR 3: 202 tool definitions would consume more context than
the work they support, so the catalog is searched at runtime instead.

- `tools.ts`: tool definitions, argument checks against each tool's schema,
  and the handlers. Pure enough to test without a transport.
- `transport.ts`: `LineTransport`, an SDK `Transport` over line-delimited
  stdio that answers `-32700` and `-32600` itself (the SDK's stdio transport
  drops such lines) and answers in-flight requests before closing.
- `server.ts`: the SDK's low-level `Server`, with `tools/list` and `tools/call`
  handlers. The low-level server is used because the high-level `McpServer`
  answers an unknown tool with a tool result rather than `-32602`.

## Constraints

- **Nothing but protocol goes to stdout.** Diagnostics belong on stderr.
- **An unknown tool is JSON-RPC `-32602`.** So is a `tools/call` without a name.
- **Invalid tool arguments are tool results with `isError: true`**: an
  undeclared argument, a missing required one, or a wrong type. A model reads
  a tool failure and corrects it; a protocol error it may never see.
- **Account tools are opt-in.** `--account` serves `portal_whoami`,
  `portal_balance`, and `portal_ledger`; `--allow-payments` adds
  `portal_deposit`. Without the flag those tools do not exist (calling one is
  an unknown tool).
- **Bytes are never inlined.** A byte-returning capability requires `save_to`;
  the tool answers with the path and the length it wrote.
- **`save_to` is confined to the working directory.** It is model-supplied and
  therefore untrusted: an absolute path, a `..` segment, or a path that
  resolves through a symlink out of the working directory is rejected before
  any network call is made.
- Credentials are never echoed. `portal_status` reports the credential kind.
