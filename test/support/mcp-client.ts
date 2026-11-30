/**
 * An in-process harness for the MCP server: it serves on a pair of
 * PassThrough streams and matches responses to requests by id.
 */
import { PassThrough } from "node:stream";
import { serve } from "../../src/mcp/server.js";
import type { ToolContext } from "../../src/mcp/tools.js";

export interface Response {
  jsonrpc: string;
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export class McpHarness {
  readonly lines: string[] = [];
  readonly closed: Promise<void>;
  private readonly input = new PassThrough();
  private readonly output = new PassThrough();
  private readonly waiting = new Map<string, (response: Response) => void>();
  private nextId = 1;
  private buffer = "";

  constructor(context: ToolContext) {
    this.output.setEncoding("utf8");
    this.output.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf("\n");
      while (newline !== -1) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        this.lines.push(line);
        const message = JSON.parse(line) as Response;
        const key = JSON.stringify(message.id);
        this.waiting.get(key)?.(message);
        this.waiting.delete(key);
        newline = this.buffer.indexOf("\n");
      }
    });
    this.closed = serve(context, this.input, this.output);
  }

  /** Write a raw line and wait for the response carrying `id`. */
  raw(line: string, id: string | number | null): Promise<Response> {
    const response = this.waitFor(id);
    this.input.write(line.endsWith("\n") ? line : `${line}\n`);
    return response;
  }

  /** Write raw bytes, without a trailing newline. */
  write(text: string): void {
    this.input.write(text);
  }

  waitFor(id: string | number | null): Promise<Response> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no response to ${JSON.stringify(id)}`)), 5_000);
      this.waiting.set(JSON.stringify(id), (response) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
  }

  request(method: string, params?: unknown): Promise<Response> {
    const id = this.nextId++;
    return this.raw(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }), id);
  }

  notify(method: string): void {
    this.input.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  async initialize(): Promise<Response> {
    const response = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    this.notify("notifications/initialized");
    return response;
  }

  /** Call a tool and return its text and error flag. */
  async tool(name: string, args: unknown): Promise<{ text: string; isError: boolean; response: Response }> {
    const response = await this.request("tools/call", { name, arguments: args });
    const result = response.result as { content?: { text: string }[]; isError?: boolean } | undefined;
    return { text: result?.content?.[0]?.text ?? "", isError: result?.isError ?? false, response };
  }

  async close(): Promise<void> {
    this.input.end();
    await this.closed;
  }
}
