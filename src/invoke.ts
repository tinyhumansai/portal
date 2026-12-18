/**
 * Turning capability arguments into an outgoing backend request.
 *
 * Planning is deliberately separate from sending. {@link plan} is a pure
 * function from a capability and a JSON object to a {@link PlannedRequest}, so
 * every argument rule (required, typed, known) is enforced and tested without a
 * network, and an agent's mistake comes back as a precise local error instead
 * of an opaque `400` from three services away.
 *
 * @example
 * ```ts
 * const request = plan(catalog.find("research.status")!, { run_id: "run 42" });
 * request.path; // "/agent-integrations/parallel/research/run%2042"
 * ```
 */
import { accepts, describeKind, paramOf } from "./catalog/index.js";
import type { Capability } from "./catalog/types.js";
import {
  InvalidArgumentError,
  InvalidArgumentsError,
  MissingArgumentError,
  UnexpectedArgumentError,
} from "./errors.js";

/** A fully resolved backend request, ready to send. */
export interface PlannedRequest {
  /** The capability the request was planned from. */
  readonly capability: Capability;
  /** The path with every placeholder substituted and percent-encoded. */
  readonly path: string;
  /** Query string pairs, in the catalog's parameter order. */
  readonly query: [string, string][];
  /** The JSON body, when the capability sends one. */
  readonly body: unknown;
  /** `multipart/form-data` text fields. */
  readonly form: [string, string][];
  /** `multipart/form-data` file fields, as local paths. */
  readonly files: [string, string][];
}

/** The request as a single line, for logs and dry runs. */
export function describeRequest(request: PlannedRequest): string {
  let line = `${request.capability.method} ${request.path}`;
  if (request.query.length > 0) {
    line += `?${request.query.map(([name, value]) => `${name}=${value}`).join("&")}`;
  }
  return line;
}

/** The JSON type name used in argument errors. */
export function jsonTypeName(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "boolean":
      return "boolean";
    case "number":
    case "bigint":
      return "number";
    case "string":
      return "string";
    default:
      return "object";
  }
}

/**
 * Validate `args` against `capability` and build the request it implies.
 *
 * Rejects, in order: arguments that are not an object (or null), an argument
 * the capability does not declare, an absent required argument, and a value of
 * the wrong JSON type. Either spelling of a parameter is accepted: the
 * agent-facing `snake_case` name or the backend's wire name.
 *
 * @throws {InvalidArgumentsError | UnexpectedArgumentError | MissingArgumentError | InvalidArgumentError}
 */
export function plan(capability: Capability, args: unknown): PlannedRequest {
  let supplied: Record<string, unknown>;
  if (args === null || args === undefined) {
    supplied = {};
  } else if (typeof args === "object" && !Array.isArray(args)) {
    supplied = args as Record<string, unknown>;
  } else {
    throw new InvalidArgumentsError(jsonTypeName(args));
  }

  for (const name of Object.keys(supplied)) {
    if (paramOf(capability, name) === undefined) throw new UnexpectedArgumentError(capability.id, name);
  }

  let path = capability.path;
  const query: [string, string][] = [];
  const body: Record<string, unknown> = {};
  const form: [string, string][] = [];
  const files: [string, string][] = [];
  // A capability the contract does not describe carries its whole body under a
  // synthetic object-kind `body` parameter, which replaces the body rather than
  // nesting under a `body` key. The object kind is what makes that safe:
  // `feedback.create` declares a real *string* field called `body`, which must
  // stay one field among several. Applied after the loop so every remaining
  // parameter is still validated.
  let freeFormBody: unknown;

  for (const param of capability.params) {
    const value = lookup(supplied, param.name) ?? lookup(supplied, param.wire_name);
    if (value === undefined) {
      if (param.required) throw new MissingArgumentError(capability.id, param.name);
      continue;
    }
    if (!accepts(param.kind, value)) throw new InvalidArgumentError(param.name, describeKind(param.kind));
    switch (param.location) {
      case "path":
        path = path.split(`{${param.wire_name}}`).join(encodeURIComponent(scalar(value)));
        break;
      case "query":
        query.push([param.wire_name, scalar(value)]);
        break;
      case "body":
        if (capability.body === "multipart") {
          if (param.kind === "file") files.push([param.wire_name, scalar(value)]);
          else form.push([param.wire_name, scalar(value)]);
        } else if (param.kind === "object" && param.name === "body" && param.wire_name === "body") {
          freeFormBody = value;
        } else {
          body[param.wire_name] = value;
        }
        break;
    }
  }

  let planned: unknown;
  if (capability.body === "json") planned = freeFormBody ?? body;
  return { capability, path, query, body: planned, form, files };
}

/** Fetch an argument, treating an explicit `null` as absent. */
function lookup(args: Record<string, unknown>, name: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(args, name)) return undefined;
  const value = args[name];
  return value === null ? undefined : value;
}

/**
 * Render a value for a path segment, a query pair, or a form field. Strings
 * pass through unquoted; everything else keeps its JSON spelling, so `true`
 * stays `true` rather than becoming `"true"`.
 */
function scalar(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}
