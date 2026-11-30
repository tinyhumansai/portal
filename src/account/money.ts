/**
 * Exact conversions between USD strings and integer micro-USDC.
 *
 * Amounts never pass through floating point: `"5.25"` is parsed digit by digit
 * into `5_250_000n`, so a deposit pays exactly what was typed.
 */
import { InvalidArgumentError } from "../errors.js";

/** Micro-USDC per USDC. */
export const MICROS_PER_USDC = 1_000_000n;

/**
 * Parse a positive USD amount, such as `5`, `5.25`, or `$0.000001`, into
 * micro-USDC. More than six decimal places, zero, and anything that is not a
 * plain decimal number are rejected.
 */
export function parseUsd(text: string): bigint {
  const match = /^\$?(\d+)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (match === null) {
    throw new InvalidArgumentError("amount", "a positive USD amount with at most six decimal places, such as 5 or 5.25");
  }
  const micros = BigInt(match[1] ?? "0") * MICROS_PER_USDC + BigInt((match[2] ?? "").padEnd(6, "0"));
  if (micros <= 0n) throw new InvalidArgumentError("amount", "greater than zero");
  return micros;
}

/** Validate an amount of micro-USDC given as a number or bigint. */
export function toMicros(amount: number | bigint): bigint {
  if (typeof amount === "number" && !Number.isSafeInteger(amount)) {
    throw new InvalidArgumentError("amount_micros", "a whole number of micro-USDC");
  }
  const micros = BigInt(amount);
  if (micros <= 0n) throw new InvalidArgumentError("amount_micros", "greater than zero");
  return micros;
}

/**
 * Format micro-USDC as a USD decimal with at least two places: `5250000` is
 * `"5.25"`, `1` is `"0.000001"`, and `-2000000` is `"-2.00"`.
 */
export function formatUsd(micros: number | bigint): string {
  const value = BigInt(micros);
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const whole = magnitude / MICROS_PER_USDC;
  let fraction = (magnitude % MICROS_PER_USDC).toString().padStart(6, "0").replace(/0+$/, "");
  if (fraction.length < 2) fraction = fraction.padEnd(2, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${fraction}`;
}

/** The x402 money string for an exact amount: `5000000n` is `"$5.000000"`. */
export function toMoney(micros: bigint): string {
  const whole = micros / MICROS_PER_USDC;
  const fraction = (micros % MICROS_PER_USDC).toString().padStart(6, "0");
  return `$${whole.toString()}.${fraction}`;
}
