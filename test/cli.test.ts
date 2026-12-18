import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as catalog from "../src/catalog/index.js";
import { collectArguments, run, type Io } from "../src/cli/program.js";
import { VERSION } from "../src/version.js";
import { FakeServer, TERMS, json } from "./support/fake-server.js";

let fake: FakeServer;
let home: string;

beforeEach(async () => {
  fake = await FakeServer.start();
  home = await mkdtemp(join(tmpdir(), "portal-cli-"));
});
afterEach(async () => {
  await fake.close();
  await rm(home, { recursive: true, force: true });
});

interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

async function portal(args: string[], env: Record<string, string | undefined> = {}, extra: Partial<Io> = {}): Promise<Outcome> {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    env: { TINYHUMANS_BASE_URL: fake.url, PORTAL_SESSION_FILE: join(home, "portal", "session.json"), ...env },
    cwd: home,
    ...extra,
  });
  return { code, stdout, stderr };
}

/** A failed command: exit 1, `portal: ...` on stderr, nothing on stdout. */
function expectFailure(outcome: Outcome, pattern: RegExp): void {
  expect(outcome.code, outcome.stderr).toBe(1);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toMatch(/^portal: /);
  expect(outcome.stderr).toMatch(pattern);
}

describe("usage", () => {
  it("prints the version", async () => {
    for (const flag of ["--version", "-V"]) expect(await portal([flag])).toEqual({ code: 0, stdout: `portal ${VERSION}\n`, stderr: "" });
  });

  it("lists every command and global flag in --help", async () => {
    const { code, stdout } = await portal(["--help"]);
    expect(code).toBe(0);
    for (const command of ["catalog", "search", "describe", "call", "models", "chat", "web", "raw", "status", "mcp", "skill", "login", "logout", "whoami", "balance", "ledger", "deposit", "server-deposit"]) {
      expect(stdout).toMatch(new RegExp(`^\\s+${command}\\s`, "m"));
    }
    for (const flag of ["--json", "--base-url", "--help", "--version"]) expect(stdout).toContain(flag);
  });

  it.each([[[]], [["frobnicate"]], [["catalog", "--no-such-flag"]], [["search"]], [["describe"]], [["search", "x", "--limit", "0"]], [["status", "extra"]], [["login", "--chain", "bitcoin"]]])(
    "exits 2 with a usage hint for %j",
    async (args) => {
      const { code, stderr } = await portal(args);
      expect(code).toBe(2);
      expect(stderr).toMatch(/usage:/i);
    },
  );

  it("never takes a wallet key as a flag value", async () => {
    const { code } = await portal(["login", "--private-key", "0xabc"]);
    expect(code).toBe(2);
  });
});

describe("catalog commands", () => {
  it("prints the category overview with a total", async () => {
    const { stdout } = await portal(["catalog"]);
    expect(stdout).toContain("Portal capability categories");
    expect(stdout).toContain(`${catalog.size().toString()} capabilities in total`);
  });

  it("prints serialized capabilities as JSON, with flags before or after the command", async () => {
    const before = JSON.parse((await portal(["--json", "catalog", "--category", "models"])).stdout) as { id: string; category: string }[];
    const after = JSON.parse((await portal(["catalog", "--category", "models", "--json"])).stdout) as unknown[];
    expect(before).toEqual(after);
    expect(before.every((capability) => capability.category === "models")).toBe(true);
    expect(before[0]).toHaveProperty("params");
  });

  it("rejects an unknown category", async () => {
    expectFailure(await portal(["catalog", "--category", "nonsense"]), /category/);
  });

  it("searches and limits", async () => {
    const hits = JSON.parse((await portal(["search", "list", "--limit", "2", "--json"])).stdout) as unknown[];
    expect(hits).toHaveLength(2);
    expect((await portal(["search", "zzqxv"])).stdout).toContain("No capability matches");
    expect((await portal(["search", "transcribe", "audio"])).stdout).toMatch(/^models\.transcribe\s+models\s/m);
  });

  it("describes a capability for people and as JSON, and suggests on a typo", async () => {
    expect((await portal(["describe", "search.web"])).stdout).toContain(
      "portal call search.web --arg objective=<objective> --arg search_queries=<search_queries>",
    );
    expect(JSON.parse((await portal(["describe", "research.search", "--json"])).stdout)).toMatchObject({ id: "search.web" });
    expect((await portal(["describe", "credits.balance"])).stdout).toContain("No arguments.");
    expectFailure(await portal(["describe", "models.chatt"]), /did you mean.*models\.chat/);
  });

  it("prints the embedded Agent Skill", async () => {
    const { stdout } = await portal(["skill"]);
    expect(stdout.startsWith("---\nname: portal\n")).toBe(true);
    for (const text of ["portal search", "portal describe", "portal call", "portal mcp", "portal_invoke", "portal login", "portal deposit"]) {
      expect(stdout).toContain(text);
    }
  });
});

describe("call", () => {
  it("plans a dry run with wire names and sends nothing", async () => {
    const { code, stdout } = await portal(["call", "search.web", "--arg", "objective=find rust", "--arg", 'search_queries=["rust"]', "--dry-run"]);
    expect(code).toBe(0);
    const [first, ...rest] = stdout.split("\n");
    expect(first).toBe("POST /agent-integrations/parallel/search");
    expect(JSON.parse(rest.join("\n"))).toEqual({ objective: "find rust", searchQueries: ["rust"] });
    expect(fake.hits).toEqual([]);
  });

  it.each([
    [["call", "search.web", "--arg", "objective=x"], /search_queries/],
    [["call", "search.web", "--arg", "objective=x", "--arg", 'search_queries=["a"]', "--arg", "bogus=1"], /bogus/],
    [["call", "search.web", "--arg", "objective=x", "--arg", "search_queries=5"], /search_queries.*array/],
    [["call", "search.web", "--args-json", "[1,2]"], /object.*array/],
    [["call", "search.web", "--args-json", "{not json"], /not valid json/],
    [["call", "search.web", "--arg", "objective"], /name=value/],
    [["call", "no.such.capability"], /unknown capability/],
    [["call", "files.download", "--arg", "file_id=abc"], /bytes/],
    [["raw", "FETCH", "/teams"], /method/],
    [["raw", "POST", "/teams", "--body", "{nope"], /not valid json/],
    [["raw", "POST", "/admin/coupons"], /not exposed/],
  ])("rejects %j locally, with no network call", async (args, pattern) => {
    expectFailure(await portal(args, { TINYHUMANS_API_KEY: "k" }), pattern);
    expect(fake.hits).toEqual([]);
  });

  it("names the credential variables when none is set", async () => {
    for (const args of [["call", "credits.balance"], ["chat", "hello"], ["web", "rust"], ["models"]]) {
      expectFailure(await portal(args), /TINYHUMANS_API_KEY.*TINYHUMANS_TOKEN/);
    }
    expect(fake.hits).toEqual([]);
  });

  it("calls the backend and prints the result", async () => {
    fake.on("POST /openai/v1/chat/completions", (hit, response) => json(response, 200, { echoed: JSON.parse(hit.body.toString()) as unknown }));
    const { code, stdout } = await portal(["chat", "hello", "there", "--model", "tiny-2"], { TINYHUMANS_TOKEN: "t" });
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ echoed: { model: "tiny-2", messages: [{ role: "user", content: "hello there" }] } });
  });

  it("writes a byte response to --out", async () => {
    fake.on("GET /agent-integrations/file-storage/files/f_1/download", (_hit, response) => {
      response.writeHead(200);
      response.end("pdf-bytes");
    });
    const { stdout } = await portal(["call", "files.download", "--arg", "file_id=f_1", "--out", "report.pdf"], { TINYHUMANS_API_KEY: "k" });
    expect(stdout).toBe("wrote 9 bytes to report.pdf\n");
    expect(await readFile(join(home, "report.pdf"), "utf8")).toBe("pdf-bytes");
  });

  it("reads --arg values literally for strings and as JSON otherwise", () => {
    const web = catalog.find("search.web")!;
    expect(collectArguments(web, ["objective=5", "search_queries=[1]", "mode=fast"], '{"objective":"x"}')).toEqual({
      objective: "5",
      search_queries: [1],
      mode: "fast",
    });
    expect(collectArguments(web, ["search_queries=not json"])).toEqual({ search_queries: "not json" });
  });
});

describe("status", () => {
  it("exits 1 without a credential, still printing the report", async () => {
    const outcome = await portal(["status", "--json"]);
    expect(outcome.code).toBe(1);
    expect(JSON.parse(outcome.stdout)).toMatchObject({ credential: "none", base_url: fake.url });
    expect(outcome.stderr).toMatch(/not ready: no credential/);
  });

  it("exits 1 when the backend is unreachable", async () => {
    const outcome = await portal(["status"], { TINYHUMANS_API_KEY: "k", TINYHUMANS_BASE_URL: "http://127.0.0.1:1" });
    expect(outcome.code).toBe(1);
    expect(outcome.stdout).toMatch(/reachability\s+unreachable/);
    expect(outcome.stderr).toMatch(/unreachable/);
  });

  it("exits 0 with a credential and a reachable backend, never printing the secret", async () => {
    fake.on("GET /", (_hit, response) => json(response, 200, { success: true, data: {} }));
    const secret = "secret-key-must-not-print";
    const outcome = await portal(["--base-url", `${fake.url}/`, "status"], { TINYHUMANS_API_KEY: secret, TINYHUMANS_BASE_URL: "http://127.0.0.1:1" });
    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toMatch(/credential\s+api key/);
    expect(outcome.stdout).toMatch(/reachability\s+reachable/);
    expect(outcome.stdout + outcome.stderr).not.toContain(secret);
    expect(fake.hits.map((hit) => hit.path)).toEqual(["/"]);
  });
});

describe("account commands", () => {
  const key = generatePrivateKey();
  const address = privateKeyToAccount(key).address;
  const env = () => ({ PORTAL_API_URL: fake.url, PORTAL_EVM_PRIVATE_KEY: key });

  it("signs in only with explicit terms acceptance, naming the version to accept", async () => {
    expectFailure(await portal(["login"], env()), new RegExp(`--accept-terms ${TERMS}`));
    expect(fake.signedIn).toEqual([]);
  });

  it("needs a wallet key from the environment or a file", async () => {
    expectFailure(await portal(["login", "--accept-terms", TERMS], { PORTAL_API_URL: fake.url }), /PORTAL_EVM_PRIVATE_KEY or PORTAL_SOLANA_SECRET_KEY/);
    expectFailure(
      await portal(["login", "--accept-terms", TERMS], { ...env(), PORTAL_SOLANA_SECRET_KEY: "x" }),
      /pass --chain/,
    );
    expectFailure(await portal(["login", "--accept-terms", TERMS, "--key-file", "missing.key"], env()), /could not read the key file/);
  });

  it("logs in, stores a 0600 session, and reads the account", async () => {
    const login = await portal(["login", "--accept-terms", TERMS], env());
    expect(login.code, login.stderr).toBe(0);
    expect(login.stdout).toContain(`signed in to ${fake.url} as ${address}`);
    const path = join(home, "portal", "session.json");
    const session = JSON.parse(await readFile(path, "utf8")) as Record<string, string>;
    expect(session).toMatchObject({ api: fake.url, address, chain: "evm", token: `tok_${address}` });
    expect(JSON.stringify(session)).not.toContain(key.slice(2));
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(login.stdout).not.toContain(session.token);

    // Later commands find the API from the session, without --api or PORTAL_API_URL.
    fake.balance = 12_500_000;
    expect((await portal(["whoami"])).stdout).toMatch(/account\s+acc_1/);
    expect((await portal(["balance"])).stdout).toMatch(/balance\s+12\.50 USDC/);
    expect(JSON.parse((await portal(["balance", "--json"])).stdout)).toMatchObject({ balance_micros: 12_500_000, balance_usd: "12.50" });
    expect((await portal(["ledger"])).stdout).toMatch(/deposit\s+\+5\.00/);
  });

  it("deposits over x402 and reports the settlement", async () => {
    await portal(["login", "--accept-terms", TERMS], env());
    const outcome = await portal(["deposit", "5.25"], env());
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.stdout).toContain(`deposited 5.25 USDC from ${address} (transaction 0xsettled)`);
    expect(fake.settled[0]?.accepted.amount).toBe("5250000");
    const json = await portal(["server-deposit", "--json"], env());
    expect(JSON.parse(json.stdout)).toMatchObject({ account: { server_deposit: { status: "locked" } } });
  });

  it("refuses a malformed amount before any request", async () => {
    await portal(["login", "--accept-terms", TERMS], env());
    const before = fake.hits.length;
    expectFailure(await portal(["deposit", "5.1234567"], env()), /six decimal places/);
    expect(fake.hits.length).toBe(before);
  });

  it("reads the key from --key-file", async () => {
    await writeFile(join(home, "wallet.key"), `${key}\n`, { mode: 0o600 });
    const { code, stderr } = await portal(["login", "--accept-terms", TERMS, "--key-file", "wallet.key", "--api", fake.url]);
    expect(code, stderr).toBe(0);
    expect(fake.signedIn).toEqual([address]);
  });

  it("refuses account commands when signed out", async () => {
    expectFailure(await portal(["whoami"], env()), /not signed in/);
    expectFailure(await portal(["deposit", "5"], env()), /not signed in/);
  });

  it("logs out, revoking and deleting the session", async () => {
    await portal(["login", "--accept-terms", TERMS], env());
    const outcome = await portal(["logout"]);
    expect(outcome).toMatchObject({ code: 0, stdout: `signed out of ${fake.url}\n` });
    expect(fake.hits.some((hit) => hit.path === "/api/auth/logout")).toBe(true);
    await expect(stat(join(home, "portal", "session.json"))).rejects.toThrow();
    expect((await portal(["logout"])).stdout).toBe("not signed in; nothing to do\n");
  });
});

describe("portal mcp", () => {
  it("serves account tools only when opted in", async () => {
    const list = async (flags: string[]) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      let text = "";
      stdout.on("data", (chunk: Buffer) => (text += chunk.toString()));
      const running = portal(["mcp", ...flags], { PORTAL_API_URL: fake.url }, { stdin, stdoutStream: stdout });
      stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
      const outcome = await running;
      expect(outcome.code, outcome.stderr).toBe(0);
      const response = JSON.parse(text.trim().split("\n")[0] ?? "{}") as { result: { tools: { name: string }[] } };
      return response.result.tools.map((tool) => tool.name);
    };
    expect(await list([])).toHaveLength(4);
    expect(await list(["--account"])).toContain("portal_ledger");
    expect(await list(["--account"])).not.toContain("portal_deposit");
    expect(await list(["--allow-payments", "--max-deposit", "10"])).toContain("portal_deposit");
  });
});
