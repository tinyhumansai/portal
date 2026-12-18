/**
 * The {@link Portal} facade: one object for everything the package does.
 *
 * - `portal.account` is the hosted Portal API: wallet sign-in, balance,
 *   ledger, and x402 deposits.
 * - `portal.capabilities` is the TinyHumans capability catalog behind an API
 *   key or bearer token, with `search`, `describe`, and `invoke` shortcuts.
 * - `portal.gpus`, `portal.servers`, `portal.email`, and `portal.tunnels` are
 *   coming soon and say so.
 */
import { AccountClient } from "./account/client.js";
import { CatalogClient } from "./capabilities.js";
import * as catalog from "./catalog/index.js";
import type { Capability, DescribeView } from "./catalog/types.js";
import { comingSoon, type ComingSoon } from "./coming-soon.js";
import { apiUrlFromEnv, clean, settingsFromEnv } from "./config.js";
import { UnknownCapabilityError } from "./errors.js";
import { suggest } from "./capabilities.js";

/** Options for {@link Portal}. Anything omitted is absent, not read from the environment. */
export interface PortalOptions {
  /** The TinyHumans capability backend. Defaults to `https://api.tinyhumans.ai`. */
  baseUrl?: string;
  /** A TinyHumans API key for capability calls. */
  apiKey?: string;
  /** A TinyHumans bearer token for capability calls. */
  token?: string;
  /** The hosted Portal API. Defaults to `https://portal.tinyhumans.ai`. */
  apiUrl?: string;
  /** A Portal session token from an earlier sign-in. */
  sessionToken?: string;
  /** The fetch implementation both clients use. */
  fetch?: typeof globalThis.fetch;
}

/** Everything Portal offers, behind one object. */
export class Portal {
  /** The hosted Portal API: sign-in, balance, ledger, and deposits. */
  readonly account: AccountClient;
  /** The TinyHumans capability catalog. */
  readonly capabilities: CatalogClient;
  /** GPU rental. Coming soon. */
  readonly gpus: ComingSoon = comingSoon("gpus");
  /** Server and agent-runtime hosting. Coming soon. */
  readonly servers: ComingSoon = comingSoon("servers");
  /** Email inboxes for agents. Coming soon. */
  readonly email: ComingSoon = comingSoon("email");
  /** Tunnels. Coming soon. */
  readonly tunnels: ComingSoon = comingSoon("tunnels");

  constructor(options: PortalOptions = {}) {
    const fetch = options.fetch === undefined ? {} : { fetch: options.fetch };
    this.capabilities = new CatalogClient({
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
      ...(options.token === undefined ? {} : { token: options.token }),
      ...fetch,
    });
    this.account = new AccountClient({
      ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
      ...(options.sessionToken === undefined ? {} : { token: options.sessionToken }),
      ...fetch,
    });
  }

  /**
   * A Portal configured from the environment: `TINYHUMANS_BASE_URL`,
   * `TINYHUMANS_API_KEY`, `TINYHUMANS_TOKEN`, `PORTAL_API_URL`, and
   * `PORTAL_SESSION_TOKEN`.
   */
  static fromEnv(env: Record<string, string | undefined> = process.env): Portal {
    const value = settingsFromEnv(env);
    const sessionToken = clean(env.PORTAL_SESSION_TOKEN);
    return new Portal({
      baseUrl: value.baseUrl,
      apiUrl: apiUrlFromEnv(env),
      ...(value.apiKey === undefined ? {} : { apiKey: value.apiKey }),
      ...(value.token === undefined ? {} : { token: value.token }),
      ...(sessionToken === undefined ? {} : { sessionToken }),
    });
  }

  /** Search the catalog in plain words, best match first. Offline. */
  search(query: string, limit = 20): Capability[] {
    return catalog.search(query).slice(0, limit);
  }

  /** Describe one capability, with the JSON Schema for its arguments. Offline. */
  describe(id: string): DescribeView {
    const capability = catalog.find(id);
    if (capability === undefined) throw new UnknownCapabilityError(id, suggest(id));
    return catalog.describe(capability);
  }

  /** Invoke a capability and return its JSON result. */
  invoke(id: string, args: unknown = {}): Promise<unknown> {
    return this.capabilities.invoke(id, args);
  }
}
