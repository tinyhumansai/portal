import { describe, expect, it } from "vitest";
import * as catalog from "../src/catalog/index.js";
import type { Capability } from "../src/catalog/types.js";
import {
  InvalidArgumentError,
  InvalidArgumentsError,
  MissingArgumentError,
  UnexpectedArgumentError,
} from "../src/errors.js";
import { describeRequest, plan } from "../src/invoke.js";

const capability = (id: string): Capability => {
  const found = catalog.find(id);
  if (found === undefined) throw new Error(`missing ${id}`);
  return found;
};

describe("plan", () => {
  it("builds a JSON body from declared arguments under their wire names", () => {
    const request = plan(capability("search.web"), { objective: "find rust", search_queries: ["rust"], mode: "fast" });
    expect(request.path).toBe("/agent-integrations/parallel/search");
    expect(request.body).toEqual({ objective: "find rust", searchQueries: ["rust"], mode: "fast" });
  });

  it("accepts the backend's spelling of an argument", () => {
    const request = plan(capability("search.web"), { objective: "x", searchQueries: ["a"] });
    expect(request.body).toEqual({ objective: "x", searchQueries: ["a"] });
  });

  it("percent-encodes path arguments like encodeURIComponent", () => {
    const request = plan(capability("research.status"), { run_id: "run 42/x?" });
    expect(request.path).toBe("/agent-integrations/parallel/research/run%2042%2Fx%3F");
  });

  it("places query arguments in the query string", () => {
    const request = plan(capability("models.list"), { limit: 5 });
    expect(request.query).toEqual([["limit", "5"]]);
    expect(describeRequest(request)).toBe("GET /openai/v1/models?limit=5");
    expect(request.body).toBeUndefined();
  });

  it("omits absent and null optional arguments", () => {
    const request = plan(capability("search.web"), { objective: "x", search_queries: [], mode: null });
    expect(request.body).toEqual({ objective: "x", searchQueries: [] });
  });

  it("splits a multipart upload into files and form fields", () => {
    const request = plan(capability("models.transcribe"), { file: "./call.mp3", model: "whisper" });
    expect(request.files).toEqual([["file", "./call.mp3"]]);
    expect(request.form).toContainEqual(["model", "whisper"]);
    expect(request.body).toBeUndefined();
  });

  it("sends a free-form body as the body, not nested under a key", () => {
    const request = plan(capability("search.agentic"), { body: { query: "rust" } });
    expect(request.body).toEqual({ query: "rust" });
  });

  it("keeps a real string field named body as one field among several", () => {
    const feedback = catalog.all().find((candidate) =>
      candidate.params.some((param) => param.name === "body" && param.kind === "string"),
    );
    expect(feedback).toBeDefined();
    if (feedback === undefined) return;
    const args: Record<string, unknown> = {};
    for (const param of feedback.params) {
      if (param.required || param.name === "body") args[param.name] = param.kind === "string" ? "text" : param.kind === "array" ? [] : {};
    }
    const request = plan(feedback, args);
    expect(request.body).toMatchObject({ body: "text" });
  });

  it("treats null arguments as no arguments", () => {
    expect(plan(capability("credits.balance"), null).path).toBe("/payments/credits/balance");
  });

  it("rejects arguments that are not an object", () => {
    expect(() => plan(capability("search.web"), [1, 2])).toThrow(InvalidArgumentsError);
    expect(() => plan(capability("search.web"), "x")).toThrow(/got string/);
  });

  it("rejects an undeclared argument, naming it", () => {
    expect(() => plan(capability("search.web"), { objective: "x", search_queries: [], bogus: 1 })).toThrow(
      new UnexpectedArgumentError("search.web", "bogus"),
    );
  });

  it("rejects a missing required argument, naming it", () => {
    expect(() => plan(capability("search.web"), { objective: "x" })).toThrow(MissingArgumentError);
    expect(() => plan(capability("search.web"), { objective: "x" })).toThrow(/search_queries/);
  });

  it("rejects an argument of the wrong type, naming the type", () => {
    expect(() => plan(capability("search.web"), { objective: "x", search_queries: 5 })).toThrow(
      new InvalidArgumentError("search_queries", "an array"),
    );
  });
});
