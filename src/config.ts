/**
 * Where Portal gets its addresses and catalog credentials.
 *
 * | Variable | Meaning | Default |
 * | --- | --- | --- |
 * | `TINYHUMANS_BASE_URL` | Capability backend origin | `https://api.tinyhumans.ai` |
 * | `TINYHUMANS_API_KEY` | Long-lived API key, sent as `x-api-key` | unset |
 * | `TINYHUMANS_TOKEN` | User bearer token, sent as `Authorization` | unset |
 * | `PORTAL_API_URL` | Hosted Portal API origin (accounts, deposits) | `https://portal.tinyhumans.ai` |
 *
 * Unset or blank variables are treated as absent, so an exported-but-empty
 * `TINYHUMANS_TOKEN` never becomes an `Authorization: Bearer ` header.
 */

/** The environment variable naming the capability backend origin. */
export const BASE_URL_VAR = "TINYHUMANS_BASE_URL";
/** The environment variable holding a long-lived API key. */
export const API_KEY_VAR = "TINYHUMANS_API_KEY";
/** The environment variable holding a user bearer token. */
export const TOKEN_VAR = "TINYHUMANS_TOKEN";
/** The environment variable naming the hosted Portal API origin. */
export const API_URL_VAR = "PORTAL_API_URL";
/** The capability backend used when {@link BASE_URL_VAR} is unset. */
export const DEFAULT_BASE_URL = "https://api.tinyhumans.ai";
/** The hosted Portal API used when {@link API_URL_VAR} is unset. */
export const DEFAULT_API_URL = "https://portal.tinyhumans.ai";

/** Which credential a catalog client presents, for diagnostics. Never the secret. */
export type CredentialKind = "api key and bearer token" | "api key" | "bearer token" | "none";

/** Capability backend address and credentials. */
export interface Settings {
  /** The backend origin, without a trailing slash. */
  readonly baseUrl: string;
  readonly apiKey: string | undefined;
  readonly token: string | undefined;
}

/** Trim a value and treat a blank one as absent. */
export function clean(value: string | undefined | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** Drop trailing slashes so path joining stays predictable. */
export function trimOrigin(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** Build settings, trimming the origin and treating blank credentials as absent. */
export function settings(
  options: { baseUrl?: string | undefined; apiKey?: string | undefined; token?: string | undefined } = {},
): Settings {
  return {
    baseUrl: trimOrigin(clean(options.baseUrl) ?? DEFAULT_BASE_URL),
    apiKey: clean(options.apiKey),
    token: clean(options.token),
  };
}

/** Read the catalog settings from an environment (the process's by default). */
export function settingsFromEnv(env: Record<string, string | undefined> = process.env): Settings {
  return settings({ baseUrl: env[BASE_URL_VAR], apiKey: env[API_KEY_VAR], token: env[TOKEN_VAR] });
}

/** The hosted Portal API origin from an environment, or the default. */
export function apiUrlFromEnv(env: Record<string, string | undefined> = process.env): string {
  return trimOrigin(clean(env[API_URL_VAR]) ?? DEFAULT_API_URL);
}

/** Whether at least one credential is present. */
export function isAuthenticated(value: Settings): boolean {
  return value.apiKey !== undefined || value.token !== undefined;
}

/** Which credential the client will present. Safe to print. */
export function credentialKind(value: Settings): CredentialKind {
  if (value.apiKey !== undefined && value.token !== undefined) return "api key and bearer token";
  if (value.apiKey !== undefined) return "api key";
  if (value.token !== undefined) return "bearer token";
  return "none";
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Whether `origin` is cleartext HTTP to a non-loopback host. Only an explicit
 * non-loopback `http://` origin is insecure enough to refuse a credential;
 * loopback stays allowed for local development.
 */
export function isInsecureOrigin(origin: string): boolean {
  if (!origin.toLowerCase().startsWith("http://")) return false;
  const rest = origin.slice("http://".length);
  for (const host of LOOPBACK_HOSTS) {
    if (rest === host || rest.startsWith(`${host}/`) || rest.startsWith(`${host}:`)) return false;
  }
  return true;
}
