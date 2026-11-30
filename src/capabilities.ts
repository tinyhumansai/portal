/**
 * The client that calls the TinyHumans capability backend.
 *
 * {@link CatalogClient} resolves a capability identifier through the catalog,
 * plans the request with {@link plan}, and sends it. Three guards run before
 * anything leaves the process, because each turns a confusing remote failure
 * into an obvious local one:
 *
 * 1. an unknown identifier is rejected against the catalog;
 * 2. a capability that needs a credential is refused when none is configured;
 * 3. a byte-returning capability refuses the JSON entry point, so an audio file
 *    never lands in an agent's context as a wall of encoded text.
 *
 * Credentials live in private fields: they never appear when the client is
 * logged or inspected.
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import * as catalog from "./catalog/index.js";
import type { Capability, Method } from "./catalog/types.js";
import {
  credentialKind,
  isInsecureOrigin,
  settings,
  settingsFromEnv,
  type CredentialKind,
  type Settings,
} from "./config.js";
import {
  BackendError,
  BinaryResponseError,
  InsecureCredentialsError,
  InvalidArgumentError,
  MissingCredentialsError,
  RouteNotExposedError,
  TransportError,
  UnknownCapabilityError,
} from "./errors.js";
import { plan, type PlannedRequest } from "./invoke.js";
import { VERSION } from "./version.js";

/** Options for a {@link CatalogClient}. Anything omitted is absent, not read from the environment. */
export interface CatalogClientOptions {
  /** Backend origin. Defaults to `https://api.tinyhumans.ai`. */
  baseUrl?: string;
  /** A long-lived API key, sent as `x-api-key`. */
  apiKey?: string;
  /** A user bearer token, sent as `Authorization: Bearer`. */
  token?: string;
  /** The fetch implementation, for tests or custom transports. */
  fetch?: typeof globalThis.fetch;
}

/** What a client is configured with, safe to print. */
export interface CatalogClientInfo {
  baseUrl: string;
  credential: CredentialKind;
}

/** The outcome of a reachability check. */
export type Reachability = { ok: true } | { ok: false; error: string };

/** A configured door to every capability in the catalog. */
export class CatalogClient {
  readonly #settings: Settings;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: CatalogClientOptions = {}) {
    this.#settings = settings(options);
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** A client configured from `TINYHUMANS_BASE_URL`, `TINYHUMANS_API_KEY`, and `TINYHUMANS_TOKEN`. */
  static fromEnv(env: Record<string, string | undefined> = process.env, fetch?: typeof globalThis.fetch): CatalogClient {
    const value = settingsFromEnv(env);
    return new CatalogClient({
      baseUrl: value.baseUrl,
      ...(value.apiKey === undefined ? {} : { apiKey: value.apiKey }),
      ...(value.token === undefined ? {} : { token: value.token }),
      ...(fetch === undefined ? {} : { fetch }),
    });
  }

  /** The backend and the credential kind, never the secret. */
  get info(): CatalogClientInfo {
    return { baseUrl: this.#settings.baseUrl, credential: credentialKind(this.#settings) };
  }

  /** Whether a credential is configured. */
  get authenticated(): boolean {
    return credentialKind(this.#settings) !== "none";
  }

  /** Keep `console.log(client)` and `util.inspect` free of credentials. */
  toJSON(): CatalogClientInfo {
    return this.info;
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `CatalogClient ${JSON.stringify(this.info)}`;
  }

  /**
   * Resolve a capability, check it can be invoked as JSON, and plan the request.
   *
   * @throws {UnknownCapabilityError | MissingCredentialsError | BinaryResponseError} and argument errors from {@link plan}
   */
  prepare(id: string, args: unknown = {}): PlannedRequest {
    const capability = this.resolve(id);
    if (catalog.isBinary(capability)) throw new BinaryResponseError(capability.id);
    return plan(capability, args);
  }

  /** Invoke a capability and return its JSON result. */
  async invoke(id: string, args: unknown = {}): Promise<unknown> {
    return this.send(this.prepare(id, args));
  }

  /**
   * Invoke a capability whose response is bytes: downloads and generated
   * audio. Unlike the JSON entry point this accepts every kind of capability,
   * and sends its query and body like any other request.
   */
  async invokeBytes(id: string, args: unknown = {}): Promise<Uint8Array> {
    const request = plan(this.resolve(id), args);
    const response = await this.#request(request);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok) throw statusError(response.status, decode(new TextDecoder().decode(bytes)));
    return bytes;
  }

  /** Send an already-planned request and return its JSON result. */
  async send(request: PlannedRequest): Promise<unknown> {
    const response = await this.#request(request);
    return readJson(response, request.capability.envelope === "unwrap");
  }

  /**
   * Call a backend route directly, for anything the catalog does not model
   * yet. Administrative routes and webhook receivers are still refused.
   */
  async raw(method: Method, path: string, body?: unknown): Promise<unknown> {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    if (catalog.isUnexposedRoute(method, normalized.split("?")[0] ?? normalized)) {
      throw new RouteNotExposedError(method, normalized);
    }
    this.#checkTransportSecurity();
    const response = await this.#fetchOrThrow(`${this.#settings.baseUrl}${normalized}`, {
      method,
      headers: this.#headers(body !== undefined),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return readJson(response, true);
  }

  /** Check whether the backend answers its public health check. Never throws. */
  async reachability(): Promise<Reachability> {
    try {
      await this.invoke("health.check");
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Look up a capability and confirm the client can authenticate it. */
  resolve(id: string): Capability {
    const capability = catalog.find(id);
    if (capability === undefined) throw new UnknownCapabilityError(id, suggest(id));
    if (catalog.needsAuth(capability) && !this.authenticated) throw new MissingCredentialsError();
    return capability;
  }

  async #request(request: PlannedRequest): Promise<Response> {
    this.#checkTransportSecurity();
    const url = new URL(`${this.#settings.baseUrl}${request.path}`);
    for (const [name, value] of request.query) url.searchParams.append(name, value);
    if (request.capability.body === "multipart") {
      const form = new FormData();
      for (const [field, path] of request.files) {
        let bytes: Buffer;
        try {
          bytes = await readFile(path);
        } catch (error) {
          throw new InvalidArgumentError(field, `a readable file (${(error as NodeJS.ErrnoException).code ?? "unreadable"}: ${path})`);
        }
        form.append(field, new Blob([new Uint8Array(bytes)]), basename(path) || "upload");
      }
      for (const [field, value] of request.form) form.append(field, value);
      return this.#fetchOrThrow(url.toString(), { method: request.capability.method, headers: this.#headers(false), body: form });
    }
    const hasBody = request.body !== undefined;
    return this.#fetchOrThrow(url.toString(), {
      method: request.capability.method,
      headers: this.#headers(hasBody),
      ...(hasBody ? { body: JSON.stringify(request.body) } : {}),
    });
  }

  async #fetchOrThrow(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(url, init);
    } catch (error) {
      throw new TransportError(url, error);
    }
  }

  #headers(json: boolean): Record<string, string> {
    const headers: Record<string, string> = { accept: "application/json", "x-sdk-client": `portal-typescript/${VERSION}` };
    if (json) headers["content-type"] = "application/json";
    if (this.#settings.token !== undefined) headers.authorization = `Bearer ${this.#settings.token}`;
    if (this.#settings.apiKey !== undefined) headers["x-api-key"] = this.#settings.apiKey;
    return headers;
  }

  /**
   * Refuse to send a configured credential over cleartext HTTP. Credentials go
   * on every request once configured, so a non-loopback `http://` origin would
   * put them on the wire unencrypted.
   */
  #checkTransportSecurity(): void {
    if (this.authenticated && isInsecureOrigin(this.#settings.baseUrl)) {
      throw new InsecureCredentialsError(this.#settings.baseUrl);
    }
  }
}

/**
 * The closest identifiers to a mistyped one, by shared prefix: `models.chatt`
 * finds `models.chat`, which a word search never would.
 */
export function suggest(id: string): string[] {
  const shared = (left: string, right: string) => {
    let count = 0;
    while (count < left.length && count < right.length && left[count] === right[count]) count += 1;
    return count;
  };
  return catalog
    .all()
    .map((capability) => [shared(id, capability.id), capability.id] as const)
    .filter(([count]) => count >= 3)
    .sort((left, right) => right[0] - left[0] || (left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0))
    .slice(0, 3)
    .map(([, candidate]) => candidate);
}

/** Decode a body as JSON, falling back to the text, or null when empty. */
function decode(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function readJson(response: Response, unwrap: boolean): Promise<unknown> {
  const value = decode(await response.text());
  if (!response.ok) throw statusError(response.status, value);
  return unwrap ? unwrapEnvelope(value) : value;
}

function statusError(status: number, body: unknown): BackendError {
  return new BackendError(`http ${status}: ${typeof body === "string" ? body : JSON.stringify(body)}`, { status, body });
}

/**
 * Unwrap the backend's `{success, data}` envelope. `success: false` becomes a
 * {@link BackendError}, because the backend does not always pair a failed
 * operation with an error status. A successful envelope without `data` yields
 * its other fields, so `{success, jwt}` does not leak the flag.
 */
export function unwrapEnvelope(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
  const { success, ...rest } = body as Record<string, unknown>;
  if (success === true) return "data" in rest ? rest.data : rest;
  if (success === false) {
    const reason = typeof rest.error === "string" ? rest.error : typeof rest.message === "string" ? rest.message : "request unsuccessful";
    return Promise.reject(
      new BackendError(`backend reported failure: ${reason}`, {
        body,
        ...(typeof rest.errorCode === "string" ? { errorCode: rest.errorCode } : {}),
      }),
    );
  }
  return body;
}
