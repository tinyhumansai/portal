import { describe, expect, it } from "vitest";
import * as catalog from "../src/catalog/index.js";
import { CATEGORIES } from "../src/catalog/types.js";

const byId = (id: string) => {
  const capability = catalog.find(id);
  if (capability === undefined) throw new Error(`missing ${id}`);
  return capability;
};

describe("the capability table", () => {
  it("is not empty and is sorted by identifier", () => {
    const ids = catalog.all().map((capability) => capability.id);
    expect(ids.length).toBeGreaterThan(150);
    expect(ids).toEqual([...ids].sort((left, right) => left.localeCompare(right)));
  });

  it("gives every identifier and alias exactly one owner", () => {
    const owners = new Map<string, string>();
    for (const capability of catalog.all()) {
      for (const name of [capability.id, ...capability.aliases]) {
        expect(owners.get(name), `${name} is claimed twice`).toBeUndefined();
        owners.set(name, capability.id);
      }
    }
  });

  it("has a required path parameter for every path placeholder", () => {
    for (const capability of catalog.all()) {
      for (const match of capability.path.matchAll(/\{([^}]+)\}/g)) {
        const param = capability.params.find((candidate) => candidate.wire_name === match[1]);
        expect(param, `${capability.id} lacks {${match[1] ?? ""}}`).toBeDefined();
        expect(param?.location).toBe("path");
        expect(param?.required).toBe(true);
      }
    }
  });

  it("only lets OpenAI-compatible routes bypass the envelope", () => {
    for (const capability of catalog.all()) {
      expect(capability.envelope === "raw", capability.id).toBe(capability.path.startsWith("/openai/"));
    }
  });

  it("never exposes an administrative route or a webhook receiver", () => {
    for (const capability of catalog.all()) {
      expect(catalog.isUnexposedRoute(capability.method, capability.path), catalog.route(capability)).toBe(false);
      expect(capability.path.split("/")).not.toContain("admin");
    }
  });

  it("keeps the flagship identifiers agents and Skills depend on", () => {
    for (const id of [
      "search.web",
      "search.fetch",
      "research.start",
      "research.status",
      "research.result",
      "models.list",
      "models.chat",
      "models.embed",
      "models.speak",
      "models.transcribe",
      "media.image",
      "media.video",
      "tools.execute",
      "credits.balance",
      "health.check",
      "files.download",
    ]) {
      expect(catalog.find(id)?.id).toBe(id);
    }
  });

  it("fills every category", () => {
    for (const category of CATEGORIES) expect(catalog.inCategory(category).length, category).toBeGreaterThan(0);
  });
});

describe("lookup", () => {
  it("finds a capability by identifier and by alias", () => {
    expect(catalog.find("research.search")).toBe(byId("search.web"));
    expect(catalog.find("  search.web  ")?.id).toBe("search.web");
    expect(catalog.find("no.such.thing")).toBeUndefined();
  });

  it("parses categories case-insensitively", () => {
    expect(catalog.parseCategory(" Models ")).toBe("models");
    expect(catalog.parseCategory("nonsense")).toBeUndefined();
  });

  it("lists groups and providers, sorted and distinct", () => {
    const groups = catalog.groups();
    expect(groups).toContain("medulla");
    expect(new Set(groups).size).toBe(groups.length);
    expect(catalog.providers()).toContain("Parallel AI");
    expect(catalog.inGroup("medulla").every((capability) => capability.group === "medulla")).toBe(true);
  });

  it("matches parameters under either spelling", () => {
    const web = byId("search.web");
    expect(catalog.paramOf(web, "search_queries")).toBe(catalog.paramOf(web, "searchQueries"));
  });
});

describe("search", () => {
  it.each([
    ["web search", "search.web", 1],
    ["transcribe audio", "models.transcribe", 1],
    ["generate image", "media.image", 1],
    ["credits balance", "credits.balance", 1],
    ["embeddings", "models.embed", 1],
    ["deep research", "research.start", 3],
    ["list models", "models.list", 1],
  ])("ranks %s to %s in the top %i", (query, expected, within) => {
    expect(catalog.search(query).slice(0, within).map((capability) => capability.id)).toContain(expected);
  });

  it("ranks an exact identifier first", () => {
    expect(catalog.search("models.chat")[0]?.id).toBe("models.chat");
  });

  it("requires every term to match", () => {
    expect(catalog.search("transcribe zzqxv")).toEqual([]);
  });

  it("returns the whole catalog, in order, for an empty query", () => {
    expect(catalog.search("   ")).toEqual(catalog.all());
  });

  it("matches provider names", () => {
    expect(catalog.search("tenor").some((capability) => capability.provider === "Tenor")).toBe(true);
  });
});

describe("the input schema", () => {
  it("names required arguments and forbids extras", () => {
    const schema = catalog.inputSchema(byId("search.web"));
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required.sort()).toEqual(["objective", "search_queries"]);
    expect(schema.properties.search_queries?.type).toBe("array");
  });

  it("tells the caller a file argument is a local path", () => {
    const schema = catalog.inputSchema(byId("models.transcribe"));
    expect(schema.properties.file?.type).toBe("string");
    expect(schema.properties.file?.description).toMatch(/file on this machine/);
  });

  it("describes route, safety, auth, and return kind", () => {
    const view = catalog.describe(byId("files.download"));
    expect(view).toMatchObject({ route: "GET /agent-integrations/file-storage/files/{fileId}/download", read_only: true, needs_auth: true, returns: "bytes" });
    expect(catalog.describe(byId("health.check")).needs_auth).toBe(false);
  });
});

describe("parameter kinds", () => {
  it("accept only their own JSON type", () => {
    expect(catalog.accepts("integer", 3)).toBe(true);
    expect(catalog.accepts("integer", 3.5)).toBe(false);
    expect(catalog.accepts("number", 3.5)).toBe(true);
    expect(catalog.accepts("string", 3)).toBe(false);
    expect(catalog.accepts("file", "./a.mp3")).toBe(true);
    expect(catalog.accepts("array", {})).toBe(false);
    expect(catalog.accepts("object", [])).toBe(false);
    expect(catalog.accepts("object", null)).toBe(false);
    expect(catalog.accepts("boolean", "true")).toBe(false);
    expect(catalog.accepts("any", null)).toBe(true);
  });
});

describe("the raw route guard", () => {
  it("refuses administrative routes and webhook receivers", () => {
    expect(catalog.isUnexposedRoute("POST", "/admin/coupons")).toBe(true);
    expect(catalog.isUnexposedRoute("POST", "/admin/future-operation")).toBe(true);
    expect(catalog.isUnexposedRoute("GET", "/coupons/admin")).toBe(true);
    expect(catalog.isUnexposedRoute("POST", "/webhooks/stripe-future")).toBe(true);
    expect(catalog.isUnexposedRoute("POST", "/webhooks/ingress/abc/def")).toBe(true);
  });

  it("allows public routes, including user-owned webhook tunnels", () => {
    expect(catalog.isUnexposedRoute("GET", "/teams/me/usage")).toBe(false);
    expect(catalog.isUnexposedRoute("GET", "/webhooks/core/abc")).toBe(false);
    expect(catalog.isUnexposedRoute("PUT", "/teams/t_1")).toBe(false);
  });
});
