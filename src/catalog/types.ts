/**
 * The vocabulary the capability table is written in.
 *
 * These types describe the catalog exactly as it is serialized: the shape
 * `portal catalog --json` prints, `api/portal.catalog.json` is built from, and
 * every surface (SDK, CLI, MCP server) reads. Field names are therefore the
 * wire names (`wire_name`, not `wireName`), so the TypeScript view and the JSON
 * view of a capability are the same object.
 */

/** The families a capability can belong to, in the order they are worth reading. */
export const CATEGORIES = [
  "search",
  "research",
  "models",
  "media",
  "data",
  "automation",
  "files",
  "messaging",
  "agents",
  "account",
] as const;

/** One capability family, such as `search` or `models`. */
export type Category = (typeof CATEGORIES)[number];

/** A one-line description of each category. */
export const CATEGORY_DESCRIPTIONS: Readonly<Record<Category, string>> = {
  search: "web search, page fetching, places, and gifs",
  research: "deep research runs, datasets, and enrichment",
  models: "chat, completion, embedding, speech, and transcription",
  media: "image, video, and animated asset generation",
  data: "market, location, calendar, and on-chain data",
  automation: "third-party tools, scrapers, triggers, and webhooks",
  files: "file storage, upload, download, and sharing",
  messaging: "chat channels and outbound voice calls",
  agents: "agent sessions, workflows, tasks, and companies",
  account: "identity, teams, credits, billing, and quotas",
};

/** The HTTP methods a capability can be invoked with. */
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** An HTTP method. */
export type Method = (typeof METHODS)[number];

/** Where an argument is placed in the outgoing request. */
export type ParamIn = "path" | "query" | "body";

/**
 * The JSON type an argument must have. `file` is a path to a local file that
 * Portal reads and uploads; `any` is unconstrained.
 */
export type ParamKind = "string" | "integer" | "number" | "boolean" | "array" | "object" | "file" | "any";

/** How the request body is encoded. */
export type BodyKind = "none" | "json" | "multipart";

/** Whether the backend wraps the response in a `{success, data}` envelope. */
export type Envelope = "unwrap" | "raw";

/** The shape of a successful response. */
export type ResponseKind = "json" | "binary";

/** Whether a credential is required. */
export type Auth = "required" | "public";

/** A route template such as `GET /teams/{teamId}`. */
export type RouteTemplate = string;

/** One argument a capability accepts. */
export interface Param {
  /** The `snake_case` name an agent supplies. */
  readonly name: string;
  /** The name the backend expects, which may be `camelCase`. */
  readonly wire_name: string;
  /** Where the value ends up in the request. */
  readonly location: ParamIn;
  /** The JSON type the value must have. */
  readonly kind: ParamKind;
  /** Whether the call is rejected when the value is absent. */
  readonly required: boolean;
  /** What the value means, taken from the backend contract. */
  readonly description: string;
}

/**
 * One callable backend operation.
 *
 * A capability carries everything a caller needs to invoke it without further
 * lookup. Its `id` is a public contract: renaming one breaks every agent,
 * Skill, and script that used it.
 */
export interface Capability {
  /** The stable identifier callers invoke, such as `search.web`. */
  readonly id: string;
  /** Other identifiers that resolve to this capability. */
  readonly aliases: readonly string[];
  /** The family the capability belongs to. */
  readonly category: Category;
  /** The catalog group, which is the first segment of the derived id. */
  readonly group: string;
  /** The product actually serving the call. */
  readonly provider: string;
  /** One line describing what the capability does. */
  readonly summary: string;
  /** The HTTP method. */
  readonly method: Method;
  /** The backend path template, with `{placeholder}` path parameters. */
  readonly path: string;
  /** Every argument the capability accepts. */
  readonly params: readonly Param[];
  /** How the request body is encoded. */
  readonly body: BodyKind;
  /** Whether the response envelope is unwrapped. */
  readonly envelope: Envelope;
  /** Whether the response is JSON or bytes. */
  readonly response: ResponseKind;
  /** Whether a credential is required. */
  readonly auth: Auth;
}

/** A JSON Schema for a capability's arguments, as `describe` and MCP advertise it. */
export interface InputSchema {
  type: "object";
  properties: Record<string, { type?: string; description?: string }>;
  required: string[];
  additionalProperties: false;
}

/** The full view of one capability that `portal describe --json` and `portal_describe` return. */
export interface DescribeView {
  id: string;
  aliases: string[];
  category: Category;
  provider: string;
  summary: string;
  route: string;
  read_only: boolean;
  needs_auth: boolean;
  returns: "json" | "bytes";
  input_schema: InputSchema;
}
