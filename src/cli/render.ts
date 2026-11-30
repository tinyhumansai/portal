/**
 * Human-readable rendering for the command line.
 *
 * Every function here is pure: it takes data and returns a string, which keeps
 * terminal output under test without a process.
 */
import { formatUsd } from "../account/money.js";
import type { Account, LedgerEntry } from "../account/types.js";
import * as catalog from "../catalog/index.js";
import { CATEGORIES, CATEGORY_DESCRIPTIONS, type Capability } from "../catalog/types.js";

const padEnd = (text: string, width: number) => text.padEnd(width);

/** A one-line summary of a capability, aligned for a listing. */
export function line(capability: Capability): string {
  return `${padEnd(capability.id, 34)} ${padEnd(capability.category, 10)} ${capability.summary}`;
}

/** A listing of capabilities, or a note when there are none. */
export function listing(capabilities: readonly Capability[]): string {
  if (capabilities.length === 0) return "No capability matches. Run `portal catalog` to see every category.";
  const count = capabilities.length;
  return `${capabilities.map((capability) => `${line(capability)}\n`).join("")}\n${count.toString()} ${count === 1 ? "capability" : "capabilities"}\n`;
}

/** The category overview shown by `portal catalog` with no filter. */
export function categories(): string {
  let out = "Portal capability categories\n\n";
  for (const category of CATEGORIES) {
    const count = catalog.inCategory(category).length.toString();
    out += `  ${padEnd(category, 11)} ${count.padStart(3)}  ${CATEGORY_DESCRIPTIONS[category]}\n`;
  }
  out +=
    `\n${catalog.size().toString()} capabilities in total. Filter with \`portal catalog --category <name>\`,\n` +
    "search with `portal search <words>`, then read one with `portal describe <id>`.\n";
  return out;
}

/** The full, human-readable description of one capability. */
export function describe(capability: Capability): string {
  let out =
    `${capability.id}\n\n  ${capability.summary}\n\n` +
    `  provider   ${capability.provider}\n` +
    `  category   ${capability.category}\n` +
    `  route      ${catalog.route(capability)}\n` +
    `  returns    ${catalog.isBinary(capability) ? "bytes (use --out <path>)" : "json"}\n` +
    `  auth       ${catalog.needsAuth(capability) ? "credential required" : "public"}\n`;
  if (capability.aliases.length > 0) out += `  aliases    ${capability.aliases.join(", ")}\n`;
  if (capability.params.length === 0) return `${out}\n  No arguments.\n`;
  out += "\nArguments\n";
  for (const param of capability.params) {
    const kind = catalog.describeKind(param.kind);
    const text = param.description.trim() === "" ? kind : `${kind}. ${param.description.trim()}`;
    out += `  ${padEnd(param.name, 24)} ${padEnd(param.location, 8)} ${padEnd(param.required ? "required" : "optional", 9)} ${text}\n`;
  }
  return `${out}\nExample\n  ${example(capability)}\n`;
}

/** An invocation an agent can copy, filled with placeholders. */
export function example(capability: Capability): string {
  let command = `portal call ${capability.id}`;
  for (const param of catalog.requiredParams(capability)) command += ` --arg ${param.name}=<${param.name}>`;
  if (catalog.isBinary(capability)) command += " --out ./downloaded";
  return command;
}

/** A JSON value as the CLI prints it. */
export function json(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null";
}

/** `portal whoami`. */
export function account(value: Account): string {
  const rows: [string, string][] = [
    ["address", value.address],
    ["chain", value.chain],
    ["account", value.id],
    ["status", value.status],
    ["balance", `${formatUsd(value.balance_micros)} USDC`],
    ["kyc", value.kyc.status === "required" ? `required (${value.kyc.required_reason})` : value.kyc.status],
    ["servers", value.can_run_servers ? "can run servers" : "cannot run servers (needs a server deposit)"],
    ["terms", value.terms_version],
  ];
  return table(rows);
}

/** `portal balance`. */
export function balance(value: Account): string {
  const rows: [string, string][] = [["balance", `${formatUsd(value.balance_micros)} USDC (prepaid, non-refundable)`]];
  const deposit = value.server_deposit;
  if (deposit === null) {
    rows.push(["server deposit", "none (`portal server-deposit` to run servers)"]);
  } else {
    const when = deposit.status === "locked" ? ` until ${deposit.unlocks_at}` : "";
    rows.push(["server deposit", `${formatUsd(deposit.amount_micros)} USDC ${deposit.status}${when}`]);
  }
  return table(rows);
}

/** `portal ledger`. */
export function ledger(entries: readonly LedgerEntry[]): string {
  if (entries.length === 0) return "No ledger entries yet. Fund the account with `portal deposit <usd>`.\n";
  const header = `${padEnd("when", 21)} ${padEnd("kind", 22)} ${"amount".padStart(14)} ${"held".padStart(14)} ${"balance".padStart(14)}  reference\n`;
  return (
    header +
    entries
      .map(
        (entry) =>
          `${padEnd(entry.created_at, 21)} ${padEnd(entry.kind, 22)} ${signed(entry.amount_micros).padStart(14)} ` +
          `${signed(entry.held_micros).padStart(14)} ${formatUsd(entry.balance_after_micros).padStart(14)}  ${entry.reference}\n`,
      )
      .join("")
  );
}

function signed(micros: number): string {
  if (micros === 0) return "0";
  return micros > 0 ? `+${formatUsd(micros)}` : formatUsd(micros);
}

function table(rows: [string, string][]): string {
  const width = Math.max(...rows.map(([label]) => label.length)) + 2;
  return rows.map(([label, value]) => `  ${padEnd(label, width)}${value}\n`).join("");
}
