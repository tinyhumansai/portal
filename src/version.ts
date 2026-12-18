/**
 * The package version, as reported by `portal --version` and the MCP server.
 *
 * Injected at build time from `package.json` by tsup; tests and type checks
 * read it from the same file through the fallback.
 */
declare const __PORTAL_VERSION__: string | undefined;

/** The version of this package. */
export const VERSION: string = typeof __PORTAL_VERSION__ === "string" ? __PORTAL_VERSION__ : "0.0.0-dev";
