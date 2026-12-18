import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

export default defineConfig({
  entry: { index: "src/index.ts", cli: "src/cli/main.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  // Shared code is split into chunks, so `portal search` never loads the
  // wallet, x402, or MCP libraries: those are imported on first use.
  splitting: true,
  sourcemap: true,
  clean: true,
  dts: { entry: { index: "src/index.ts" } },
  loader: { ".md": "text" },
  define: { __PORTAL_VERSION__: JSON.stringify(version) },
});
