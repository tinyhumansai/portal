/**
 * The Portal session the CLI keeps between commands.
 *
 * `portal login` stores the session token in
 * `$XDG_CONFIG_HOME/portal/session.json` (`~/.config/portal/session.json` by
 * default), or wherever `PORTAL_SESSION_FILE` points. The file holds a bearer
 * token and nothing else secret (never a wallet key), is created with mode
 * `0600` in a `0700` directory, and is written atomically. A session file that
 * other users can read is refused rather than used.
 */
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { clean } from "./config.js";
import { PortalError } from "./errors.js";
import type { Chain } from "./account/types.js";

/** The environment variable that overrides the session file's location. */
export const SESSION_FILE_VAR = "PORTAL_SESSION_FILE";

/** What a session file holds. */
export interface Session {
  /** The Portal API origin the token was issued by. */
  api: string;
  /** The bearer token. A secret. */
  token: string;
  /** The wallet address that signed in. */
  address: string;
  chain: Chain;
  /** When the session was created, RFC 3339. Sessions last 7 days. */
  created_at: string;
}

/** The session file was unreadable, malformed, or too widely readable. */
export class SessionFileError extends PortalError {
  constructor(message: string) {
    super("session_file", message);
  }
}

/** Where the session file lives for an environment. */
export function sessionPath(env: Record<string, string | undefined> = process.env): string {
  const explicit = clean(env[SESSION_FILE_VAR]);
  if (explicit !== undefined) return explicit;
  const config = clean(env.XDG_CONFIG_HOME) ?? join(homedir(), ".config");
  return join(config, "portal", "session.json");
}

/** Reads and writes one session file. */
export class SessionStore {
  constructor(readonly path: string = sessionPath()) {}

  /** The stored session, or undefined when there is none. */
  async load(): Promise<Session | undefined> {
    let text: string;
    try {
      if (process.platform !== "win32") {
        const info = await stat(this.path);
        if ((info.mode & 0o077) !== 0) {
          throw new SessionFileError(
            `${this.path} is readable by other users; run \`chmod 600 ${this.path}\` or \`portal logout\``,
          );
        }
      }
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      if (error instanceof SessionFileError) throw error;
      throw new SessionFileError(`could not read ${this.path}: ${(error as Error).message}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SessionFileError(`${this.path} is not valid JSON; run \`portal logout\` and sign in again`);
    }
    if (!isSession(parsed)) {
      throw new SessionFileError(`${this.path} is not a Portal session; run \`portal logout\` and sign in again`);
    }
    return parsed;
  }

  /** Store a session, readable by the current user only. */
  async save(session: Session): Promise<void> {
    const directory = dirname(this.path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid.toString()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
    // The mode passed to writeFile is filtered by the umask; set it outright.
    await chmod(temporary, 0o600);
    await rename(temporary, this.path);
  }

  /** Remove the session file. Missing is fine. */
  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

function isSession(value: unknown): value is Session {
  if (typeof value !== "object" || value === null) return false;
  const session = value as Record<string, unknown>;
  return (
    typeof session.api === "string" &&
    typeof session.token === "string" &&
    session.token !== "" &&
    typeof session.address === "string" &&
    (session.chain === "evm" || session.chain === "solana") &&
    typeof session.created_at === "string"
  );
}
