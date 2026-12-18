/**
 * Wallets: the account a Portal user signs in with and pays from.
 *
 * A {@link Wallet} does two things: it signs the sign-in challenge (EIP-191
 * `personal_sign` on EVM, ed25519 over the UTF-8 bytes on Solana) and it hands
 * the official x402 scheme its signer for payments. Build one from a raw key,
 * a viem account, or a Solana Kit signer. Key material is held by the viem or
 * Kit signer only; it is never stored on the wallet or printed.
 */
import {
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createSignableMessage,
  getBase58Decoder,
  getBase58Encoder,
  type MessagePartialSigner,
  type TransactionSigner,
} from "@solana/kit";
import type { ClientEvmSigner } from "@x402/evm";
import type { LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { InvalidKeyError } from "../errors.js";
import type { Chain } from "./types.js";

/** An EVM wallet: an address, a message signer, and an x402 payment signer. */
export interface EvmWallet {
  readonly chain: "evm";
  readonly address: string;
  /** Sign a sign-in message with EIP-191 `personal_sign`; returns `0x`-prefixed hex. */
  signMessage(message: string): Promise<string>;
  /** The signer the official `ExactEvmScheme` pays with. */
  readonly paymentSigner: ClientEvmSigner;
}

/** A Solana wallet: an address, a message signer, and an x402 payment signer. */
export interface SolanaWallet {
  readonly chain: "solana";
  readonly address: string;
  /** Sign a sign-in message with ed25519; returns the base58 signature. */
  signMessage(message: string): Promise<string>;
  /** The signer the official `ExactSvmScheme` pays with. */
  readonly paymentSigner: TransactionSigner;
}

/** A wallet on either chain. */
export type Wallet = EvmWallet | SolanaWallet;

/** A Solana signer that can both sign messages and pay. A Kit `KeyPairSigner` is one. */
export type SolanaSigner = MessagePartialSigner & TransactionSigner;

/**
 * An EVM wallet from a `0x`-prefixed (or bare) 32-byte hex private key, or
 * from a viem `LocalAccount` such as `privateKeyToAccount(...)`.
 */
export function evmWallet(source: string | LocalAccount): EvmWallet {
  const account = typeof source === "string" ? privateKeyToAccount(parseEvmKey(source)) : source;
  return {
    chain: "evm",
    address: account.address,
    signMessage: (message) => account.signMessage({ message }),
    paymentSigner: account,
  };
}

/**
 * A Solana wallet from a secret key or a Kit signer.
 *
 * A secret key may be 64 bytes (the Solana CLI keypair layout: private then
 * public half), 32 bytes (the private half), the JSON byte array a
 * `solana-keygen` file holds, or a base58 string of either length.
 */
export async function solanaWallet(source: Uint8Array | string | SolanaSigner): Promise<SolanaWallet> {
  const signer = typeof source === "object" && !(source instanceof Uint8Array) ? source : await solanaSignerFrom(source);
  return {
    chain: "solana",
    address: signer.address,
    async signMessage(message) {
      const [signatures] = await signer.signMessages([createSignableMessage(message)]);
      const signature = signatures?.[signer.address];
      if (signature === undefined) throw new InvalidKeyError("the Solana signer returned no signature for its own address");
      return getBase58Decoder().decode(signature);
    },
    paymentSigner: signer,
  };
}

/**
 * A wallet from key text, as the CLI reads it from an environment variable or
 * a key file. The error never contains the key.
 */
export async function walletFromKeyText(chain: Chain, text: string, origin: string): Promise<Wallet> {
  try {
    return chain === "evm" ? evmWallet(text) : await solanaWallet(text);
  } catch (error) {
    if (error instanceof InvalidKeyError) throw new InvalidKeyError(`${origin}: ${error.message}`);
    throw new InvalidKeyError(`${origin} does not hold a valid ${chain === "evm" ? "EVM" : "Solana"} key`);
  }
}

function parseEvmKey(text: string): `0x${string}` {
  const trimmed = text.trim();
  const hex = trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new InvalidKeyError("an EVM private key must be 32 bytes of hex, optionally 0x-prefixed");
  }
  return `0x${hex.toLowerCase()}`;
}

async function solanaSignerFrom(source: Uint8Array | string): Promise<SolanaSigner> {
  const bytes = typeof source === "string" ? parseSolanaKey(source) : source;
  if (bytes.length === 64) return createKeyPairSignerFromBytes(bytes);
  if (bytes.length === 32) return createKeyPairSignerFromPrivateKeyBytes(bytes);
  throw new InvalidKeyError(`a Solana secret key must be 64 or 32 bytes, got ${bytes.length.toString()}`);
}

function parseSolanaKey(text: string): Uint8Array {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new InvalidKeyError("a Solana key file must hold a JSON array of bytes");
    }
    if (!Array.isArray(parsed) || parsed.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new InvalidKeyError("a Solana key file must hold a JSON array of bytes");
    }
    return Uint8Array.from(parsed as number[]);
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(trimmed)) {
    throw new InvalidKeyError("a Solana secret key must be base58 or a JSON array of bytes");
  }
  return Uint8Array.from(getBase58Encoder().encode(trimmed));
}
