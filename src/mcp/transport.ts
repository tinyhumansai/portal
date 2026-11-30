/**
 * Line-delimited JSON-RPC over a pair of streams, as an MCP SDK transport.
 *
 * The SDK's own `StdioServerTransport` drops a line that is not JSON, or not a
 * valid JSON-RPC message, after reporting it to `onerror`; the client never
 * hears back. JSON-RPC 2.0 requires an answer: `-32700` (parse error, with a
 * null id) for a line that is not JSON, and `-32600` (invalid request) for one
 * that is not a valid message. This transport sends those answers itself and
 * hands every valid message to the SDK, which does everything else.
 *
 * MCP also forbids a `null` request id, and JSON-RPC forbids object, array,
 * and boolean ids; such a message is an invalid request, not a notification.
 *
 * When the input ends, requests already received are answered before the
 * transport reports itself closed, so a client that writes a request and
 * closes stdin still gets its response.
 */
import type { Readable, Writable } from "node:stream";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { JSONRPCMessageSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

/** JSON-RPC: the line is not JSON. */
export const PARSE_ERROR = -32700;
/** JSON-RPC: the message is not a valid request. */
export const INVALID_REQUEST = -32600;

type Id = string | number | null;

/** Serve JSON-RPC lines from `input`, writing responses to `output`. */
export class LineTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  #buffer = "";
  #closed = false;
  #ended = false;
  /** Requests handed to the SDK and not yet answered, by serialized id. */
  readonly #pending = new Set<string>();
  readonly #onData = (chunk: Buffer | string) => {
    this.#buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newline = this.#buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.#buffer.slice(0, newline).replace(/\r$/, "");
      this.#buffer = this.#buffer.slice(newline + 1);
      this.#accept(line);
      newline = this.#buffer.indexOf("\n");
    }
  };
  readonly #onEnd = () => {
    const rest = this.#buffer.replace(/\r$/, "");
    this.#buffer = "";
    if (rest.trim() !== "") this.#accept(rest);
    this.#ended = true;
    this.#closeWhenIdle();
  };
  readonly #onError = (error: Error) => this.onerror?.(error);

  constructor(
    private readonly input: Readable = process.stdin,
    private readonly output: Writable = process.stdout,
  ) {}

  start(): Promise<void> {
    this.input.on("data", this.#onData);
    this.input.on("end", this.#onEnd);
    this.input.on("error", this.#onError);
    return Promise.resolve();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    await this.#write(message);
    if (("result" in message || "error" in message) && "id" in message) {
      this.#pending.delete(JSON.stringify(message.id));
      this.#closeWhenIdle();
    }
  }

  #closeWhenIdle(): void {
    if (this.#ended && this.#pending.size === 0) void this.close();
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.input.off("data", this.#onData);
    this.input.off("end", this.#onEnd);
    this.input.off("error", this.#onError);
    this.onclose?.();
    return Promise.resolve();
  }

  /** Validate one line and either answer it or hand it to the SDK. */
  #accept(line: string): void {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch (error) {
      void this.#fail(null, PARSE_ERROR, `invalid json: ${(error as Error).message}`);
      return;
    }
    const id = echoId(message);
    if (!envelopeIsValid(message)) {
      void this.#fail(
        id,
        INVALID_REQUEST,
        'a jsonrpc request needs "jsonrpc": "2.0" and, if present, a non-null string or integer id',
      );
      return;
    }
    const parsed = JSONRPCMessageSchema.safeParse(message);
    if (!parsed.success) {
      void this.#fail(id, INVALID_REQUEST, "a jsonrpc request needs a method");
      return;
    }
    if ("method" in parsed.data && "id" in parsed.data) this.#pending.add(JSON.stringify(parsed.data.id));
    this.onmessage?.(parsed.data);
  }

  #fail(id: Id, code: number, message: string): Promise<void> {
    return this.#write({ jsonrpc: "2.0", id, error: { code, message } });
  }

  #write(message: unknown): Promise<void> {
    return new Promise((resolve) => {
      if (this.output.write(`${JSON.stringify(message)}\n`)) resolve();
      else this.output.once("drain", resolve);
    });
  }
}

/**
 * Whether a message's envelope is well formed: `jsonrpc` is exactly `"2.0"`,
 * and `id`, when present at all, is a string or an integer.
 */
export function envelopeIsValid(message: unknown): boolean {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return false;
  const record = message as Record<string, unknown>;
  if (record.jsonrpc !== "2.0") return false;
  if (!("id" in record)) return true;
  return typeof record.id === "string" || (typeof record.id === "number" && Number.isInteger(record.id));
}

/** The id to echo in an error response: a valid one, or null. */
function echoId(message: unknown): Id {
  if (typeof message !== "object" || message === null) return null;
  const id = (message as Record<string, unknown>).id;
  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id)) ? id : null;
}
