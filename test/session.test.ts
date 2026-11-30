import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionFileError, SessionStore, sessionPath, type Session } from "../src/session.js";

const SESSION: Session = {
  api: "https://portal.tinyhumans.ai",
  token: "tok_secret",
  address: "0xabc",
  chain: "evm",
  created_at: "2026-11-30T12:00:00.000Z",
};

const posix = process.platform !== "win32";

describe("the session file", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "portal-session-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("lives under XDG_CONFIG_HOME, ~/.config, or PORTAL_SESSION_FILE", () => {
    expect(sessionPath({ PORTAL_SESSION_FILE: "/x/s.json" })).toBe("/x/s.json");
    expect(sessionPath({ XDG_CONFIG_HOME: "/cfg" })).toBe(join("/cfg", "portal", "session.json"));
    expect(sessionPath({})).toMatch(/\.config[\\/]portal[\\/]session\.json$/);
  });

  it.runIf(posix)("is written with mode 0600 in a 0700 directory, even under a permissive umask", async () => {
    const previous = process.umask(0o000);
    try {
      const store = new SessionStore(join(directory, "nested", "portal", "session.json"));
      await store.save(SESSION);
      expect((await stat(store.path)).mode & 0o777).toBe(0o600);
      expect((await stat(join(directory, "nested", "portal"))).mode & 0o777).toBe(0o700);
    } finally {
      process.umask(previous);
    }
  });

  it("round-trips a session and never holds anything but the token", async () => {
    const store = new SessionStore(join(directory, "session.json"));
    await store.save(SESSION);
    expect(await store.load()).toEqual(SESSION);
    expect(Object.keys(JSON.parse(await readFile(store.path, "utf8")) as object).sort()).toEqual(
      ["address", "api", "chain", "created_at", "token"],
    );
  });

  it("is absent before login and after logout", async () => {
    const store = new SessionStore(join(directory, "session.json"));
    expect(await store.load()).toBeUndefined();
    await store.save(SESSION);
    await store.clear();
    expect(await store.load()).toBeUndefined();
    await store.clear();
  });

  it.runIf(posix)("is refused when other users can read it", async () => {
    const store = new SessionStore(join(directory, "session.json"));
    await store.save(SESSION);
    await chmod(store.path, 0o644);
    await expect(store.load()).rejects.toThrow(SessionFileError);
    await expect(store.load()).rejects.toThrow(/readable by other users/);
  });

  it("is refused when it is not a session", async () => {
    const path = join(directory, "session.json");
    await writeFile(path, "{not json", { mode: 0o600 });
    await expect(new SessionStore(path).load()).rejects.toThrow(/not valid JSON/);
    await writeFile(path, JSON.stringify({ token: "" }), { mode: 0o600 });
    await expect(new SessionStore(path).load()).rejects.toThrow(/not a Portal session/);
  });
});
