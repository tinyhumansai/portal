import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CatalogClient, unwrapEnvelope } from "../src/capabilities.js";
import {
  BackendError,
  BinaryResponseError,
  InsecureCredentialsError,
  InvalidArgumentError,
  MissingCredentialsError,
  RouteNotExposedError,
  TransportError,
  UnknownCapabilityError,
} from "../src/errors.js";
import { Portal } from "../src/portal.js";
import { FakeServer, json } from "./support/fake-server.js";

let fake: FakeServer;
beforeEach(async () => {
  fake = await FakeServer.start();
});
afterEach(async () => {
  await fake.close();
});

const client = (options: { apiKey?: string; token?: string } = { apiKey: "th-key" }) =>
  new CatalogClient({ baseUrl: `${fake.url}/`, ...options });

describe("CatalogClient", () => {
  it("invokes a capability, sending credentials and unwrapping the envelope", async () => {
    fake.on("POST /agent-integrations/parallel/search", (hit, response) =>
      json(response, 200, { success: true, data: { echoed: JSON.parse(hit.body.toString()) as unknown } }),
    );
    const result = await client({ apiKey: "th-key", token: "th-token" }).invoke("search.web", {
      objective: "rust",
      search_queries: ["rust"],
    });
    expect(result).toEqual({ echoed: { objective: "rust", searchQueries: ["rust"] } });
    const hit = fake.hits[0];
    expect(hit?.headers["x-api-key"]).toBe("th-key");
    expect(hit?.headers.authorization).toBe("Bearer th-token");
    expect(hit?.headers["content-type"]).toBe("application/json");
  });

  it("returns OpenAI-compatible bodies as sent", async () => {
    fake.on("GET /openai/v1/models", (_hit, response) => json(response, 200, { object: "list", data: [{ id: "tiny-1" }] }));
    expect(await client().invoke("models.list")).toEqual({ object: "list", data: [{ id: "tiny-1" }] });
  });

  it("sends query arguments", async () => {
    fake.on("GET /openai/v1/models", (_hit, response) => json(response, 200, { data: [] }));
    await client().invoke("models.list", { limit: 5 });
    expect(fake.hits[0]?.query.get("limit")).toBe("5");
  });

  it("uploads a local file as multipart form data", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portal-upload-"));
    try {
      const file = join(directory, "call.mp3");
      await writeFile(file, "audio-bytes");
      fake.on("POST /openai/v1/audio/transcriptions", (hit, response) => {
        expect(String(hit.headers["content-type"])).toMatch(/^multipart\/form-data; boundary=/);
        expect(hit.body.toString()).toContain('filename="call.mp3"');
        expect(hit.body.toString()).toContain("audio-bytes");
        json(response, 200, { text: "hello" });
      });
      expect(await client().invoke("models.transcribe", { file, model: "whisper" })).toEqual({ text: "hello" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports an unreadable upload before calling the backend", async () => {
    await expect(client().invoke("models.transcribe", { file: "/no/such/file.mp3" })).rejects.toThrow(InvalidArgumentError);
    expect(fake.hits).toEqual([]);
  });

  it("downloads bytes, and sends the body a byte capability needs", async () => {
    fake.on("POST /openai/v1/audio/speech", (hit, response) => {
      expect(JSON.parse(hit.body.toString())).toMatchObject({ input: "hi" });
      response.writeHead(200, { "content-type": "audio/mpeg" });
      response.end(Buffer.from([9, 8, 7]));
    });
    const speak = await client().invokeBytes("models.speak", { model: "tts", input: "hi", voice: "alloy" });
    expect([...speak]).toEqual([9, 8, 7]);
  });

  it("refuses a byte capability through the JSON entry point", async () => {
    await expect(client().invoke("files.download", { file_id: "f" })).rejects.toThrow(BinaryResponseError);
    expect(fake.hits).toEqual([]);
  });

  it("surfaces a failure status with its body", async () => {
    fake.on("GET /payments/credits/balance", (_hit, response) => json(response, 403, { message: "nope" }));
    const error = await client().invoke("credits.balance").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackendError);
    expect(error).toMatchObject({ status: 403, body: { message: "nope" } });
  });

  it("turns an unsuccessful envelope into an error even with a 200", async () => {
    fake.on("GET /payments/credits/balance", (_hit, response) =>
      json(response, 200, { success: false, error: "no team", errorCode: "TEAM_MISSING" }),
    );
    await expect(client().invoke("credits.balance")).rejects.toMatchObject({ errorCode: "TEAM_MISSING", message: /no team/ });
  });

  it("calls a public route through raw, and refuses administrative ones locally", async () => {
    fake.on("GET /teams/me/usage", (_hit, response) => json(response, 200, { success: true, data: { used: 1 } }));
    expect(await client().raw("GET", "teams/me/usage")).toEqual({ used: 1 });
    await expect(client().raw("POST", "/admin/coupons", {})).rejects.toThrow(RouteNotExposedError);
    await expect(client().raw("POST", "/webhooks/github")).rejects.toThrow(RouteNotExposedError);
    expect(fake.hits).toHaveLength(1);
  });

  it("calls a public capability without a credential", async () => {
    fake.on("GET /", (hit, response) => {
      expect(hit.headers["x-api-key"]).toBeUndefined();
      json(response, 200, { success: true, data: { status: "ok" } });
    });
    expect(await client({}).invoke("health.check")).toEqual({ status: "ok" });
    expect(await client({}).reachability()).toEqual({ ok: true });
  });

  it("refuses an authenticated capability without a credential, and an unknown one, locally", async () => {
    await expect(client({}).invoke("credits.balance")).rejects.toThrow(MissingCredentialsError);
    await expect(client().invoke("models.chatt")).rejects.toThrow(UnknownCapabilityError);
    await expect(client().invoke("models.chatt")).rejects.toThrow(/did you mean models\.chat/);
    expect(fake.hits).toEqual([]);
  });

  it("refuses to send credentials over cleartext http to a non-loopback host", async () => {
    const remote = new CatalogClient({ baseUrl: "http://api.example.test", apiKey: "k" });
    await expect(remote.invoke("credits.balance")).rejects.toThrow(InsecureCredentialsError);
    const anonymous = new CatalogClient({ baseUrl: "http://127.0.0.1:1" });
    expect((await anonymous.reachability()).ok).toBe(false);
  });

  it("reports an unreachable backend as a transport error", async () => {
    const dead = new CatalogClient({ baseUrl: "http://127.0.0.1:1", apiKey: "k" });
    await expect(dead.invoke("credits.balance")).rejects.toThrow(TransportError);
  });

  it("never prints its credentials", () => {
    const configured = client({ apiKey: "secret-key", token: "secret-token" });
    expect(configured.info).toEqual({ baseUrl: fake.url, credential: "api key and bearer token" });
    expect(inspect(configured)).not.toMatch(/secret/);
    expect(JSON.stringify(configured)).not.toMatch(/secret/);
    expect(inspect(new Portal({ apiKey: "secret-key", sessionToken: "secret-session" }), { depth: 5 })).not.toMatch(/secret/);
  });

  it("is configured from the environment, treating blank values as absent", () => {
    const configured = CatalogClient.fromEnv({ TINYHUMANS_BASE_URL: "https://x.test/", TINYHUMANS_API_KEY: " ", TINYHUMANS_TOKEN: "t" });
    expect(configured.info).toEqual({ baseUrl: "https://x.test", credential: "bearer token" });
    expect(CatalogClient.fromEnv({}).info).toEqual({ baseUrl: "https://api.tinyhumans.ai", credential: "none" });
  });
});

describe("the envelope", () => {
  it("unwraps data, strips the flag from inline payloads, and passes other bodies through", () => {
    expect(unwrapEnvelope({ success: true, data: [1] })).toEqual([1]);
    expect(unwrapEnvelope({ success: true, jwt: "x" })).toEqual({ jwt: "x" });
    expect(unwrapEnvelope({ plain: true })).toEqual({ plain: true });
    expect(unwrapEnvelope([1, 2])).toEqual([1, 2]);
    expect(() => unwrapEnvelope({ success: false, message: "bad" })).toThrow(/bad/);
  });
});

describe("the Portal facade", () => {
  it("searches and describes offline, and marks coming-soon products", () => {
    const portal = new Portal();
    expect(portal.search("transcribe audio", 1)[0]?.id).toBe("models.transcribe");
    expect(portal.describe("research.search").id).toBe("search.web");
    expect(() => portal.describe("nope.nope")).toThrow(UnknownCapabilityError);
    for (const product of [portal.gpus, portal.servers, portal.email, portal.tunnels]) {
      expect(product.available).toBe(false);
      expect(() => product.require()).toThrow(/coming soon/);
    }
  });
});
