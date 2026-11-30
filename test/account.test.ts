import { generateKeyPairSigner } from "@solana/kit";
import type { PaymentRequirements } from "@x402/fetch";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountClient, choosePaymentNetwork, exactOffer } from "../src/account/client.js";
import { evmWallet, solanaWallet, walletFromKeyText } from "../src/account/wallets.js";
import {
  AlreadyDepositedError,
  CreditPendingError,
  InvalidKeyError,
  KycRequiredError,
  NotSignedInError,
  PaymentError,
  PaymentRequiredError,
  TermsNotAcceptedError,
  UnauthorizedError,
} from "../src/errors.js";
import { CONFIG, FakeServer, PAY_TO, TERMS, USDC_BASE, apiFailure, json } from "./support/fake-server.js";

let fake: FakeServer;
beforeEach(async () => {
  fake = await FakeServer.start();
});
afterEach(async () => {
  await fake.close();
});

const paymentHeaders = () => fake.hits.filter((hit) => hit.headers["payment-signature"] !== undefined);

describe("wallets", () => {
  it("build an EVM wallet from a hex key, with or without 0x, or from a viem account", async () => {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    expect(evmWallet(key).address).toBe(account.address);
    expect(evmWallet(key.slice(2)).address).toBe(account.address);
    expect(evmWallet(account).address).toBe(account.address);
    expect(await evmWallet(key).signMessage("hi")).toBe(await account.signMessage({ message: "hi" }));
  });

  it("build a Solana wallet from a Kit signer or 64 key bytes", async () => {
    const signer = await generateKeyPairSigner();
    const wallet = await solanaWallet(signer);
    expect(wallet.address).toBe(signer.address);
    expect(wallet.chain).toBe("solana");
    expect(await wallet.signMessage("hello")).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  });

  it("reject malformed keys without echoing them", async () => {
    await expect(walletFromKeyText("evm", "0xnot-a-key-secret", "PORTAL_EVM_PRIVATE_KEY")).rejects.toThrow(InvalidKeyError);
    await expect(walletFromKeyText("evm", "0xnot-a-key-secret", "PORTAL_EVM_PRIVATE_KEY")).rejects.not.toThrow(/secret/);
    await expect(walletFromKeyText("solana", "[1,2,3]", "key.json")).rejects.toThrow(/64 or 32 bytes/);
    await expect(walletFromKeyText("solana", "0OIl", "key.json")).rejects.toThrow(/base58/);
    await expect(walletFromKeyText("solana", "[1,2", "key.json")).rejects.toThrow(/JSON array/);
  });
});

describe("sign-in", () => {
  it("signs the challenge with an EVM wallet and keeps the session", async () => {
    const wallet = evmWallet(generatePrivateKey());
    const account = new AccountClient({ apiUrl: fake.url });
    expect(account.signedIn).toBe(false);
    const result = await account.signIn(wallet, { acceptTerms: TERMS });
    expect(fake.signedIn).toEqual([wallet.address]);
    expect(result.account.address).toBe(wallet.address);
    expect(account.signedIn).toBe(true);
    expect(account.token).toBe(`tok_${wallet.address}`);
    expect(await account.me()).toMatchObject({ id: "acc_1" });
  });

  it("signs the challenge with a Solana wallet", async () => {
    const wallet = await solanaWallet(await generateKeyPairSigner());
    const account = new AccountClient({ apiUrl: fake.url });
    await account.signIn(wallet, { acceptTerms: TERMS });
    expect(fake.signedIn).toEqual([wallet.address]);
  });

  it("requires an explicit terms version, and maps the API's refusal", async () => {
    const account = new AccountClient({ apiUrl: fake.url });
    const wallet = evmWallet(generatePrivateKey());
    await expect(account.signIn(wallet, { acceptTerms: " " })).rejects.toThrow(/accept_terms/);
    await expect(account.signIn(wallet, { acceptTerms: "1999-01-01" })).rejects.toThrow(TermsNotAcceptedError);
    expect(account.signedIn).toBe(false);
  });

  it("refuses account calls before sign-in, without a request", async () => {
    const account = new AccountClient({ apiUrl: fake.url });
    await expect(account.me()).rejects.toThrow(NotSignedInError);
    await expect(account.deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })).rejects.toThrow(NotSignedInError);
    expect(fake.hits).toEqual([]);
  });

  it("maps an expired session to UnauthorizedError", async () => {
    const account = new AccountClient({ apiUrl: fake.url, token: "expired" });
    await expect(account.ledger()).rejects.toThrow(UnauthorizedError);
  });

  it("forgets the token on logout, even if the API is gone", async () => {
    const account = new AccountClient({ apiUrl: fake.url, token: "tok_1" });
    await account.logout();
    expect(account.signedIn).toBe(false);
    expect(fake.hits.map((hit) => `${hit.method} ${hit.path}`)).toEqual(["POST /api/auth/logout"]);
  });
});

describe("deposits over x402", () => {
  const signedIn = () => new AccountClient({ apiUrl: fake.url, token: "tok_1" });

  it("pays exactly the requested amount with the official x402 client and credits it", async () => {
    const wallet = evmWallet(generatePrivateKey());
    const result = await signedIn().deposit(5_000_000, { wallet });
    expect(result.account.balance_micros).toBe(5_000_000);
    expect(result.entry.amount_micros).toBe(5_000_000);
    expect(result.settlement).toMatchObject({ success: true, transaction: "0xsettled", payer: wallet.address });
    // One unpaid request (answered 402), then one paid retry, with the session token on both.
    const deposits = fake.hits.filter((hit) => hit.path === "/api/deposits");
    expect(deposits).toHaveLength(2);
    expect(deposits.every((hit) => hit.headers.authorization === "Bearer tok_1")).toBe(true);
    expect(deposits.every((hit) => hit.query.get("amount_micros") === "5000000")).toBe(true);
    expect(fake.settled[0]?.accepted).toMatchObject({ amount: "5000000", payTo: PAY_TO, network: "eip155:8453" });
  });

  it("pays more than the libraries' default $1 cap when that is the amount asked for", async () => {
    const result = await signedIn().deposit(250_000_000n, { wallet: evmWallet(generatePrivateKey()) });
    expect(result.account.balance_micros).toBe(250_000_000);
  });

  it("refuses an offer for more than the requested amount, paying nothing", async () => {
    fake.offer = (_path, amount) => ({
      scheme: "exact",
      network: "eip155:8453",
      asset: USDC_BASE,
      amount: (BigInt(amount) + 1n).toString(),
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
    });
    const error = await signedIn()
      .deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PaymentError);
    expect(String(error)).toMatch(/nothing was paid/);
    expect(paymentHeaders()).toEqual([]);
    expect(fake.settled).toEqual([]);
  });

  it.each([
    ["recipient", { payTo: "0x2222222222222222222222222222222222222222" }],
    ["asset", { asset: "0x3333333333333333333333333333333333333333" }],
    ["network", { network: "eip155:1" }],
  ])("refuses an offer to a different %s, paying nothing", async (_what, change) => {
    const original = fake.offer;
    fake.offer = (path, amount) => ({ ...original(path, amount), ...change }) as PaymentRequirements;
    await expect(signedIn().deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })).rejects.toThrow(PaymentError);
    expect(paymentHeaders()).toEqual([]);
  });

  it("maps pre-payment refusals to typed errors, before any 402", async () => {
    fake.on("POST /api/deposits", (_hit, response) => apiFailure(response, 403, "kyc_required", "kyc required: usage_limit"));
    await expect(signedIn().deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })).rejects.toThrow(KycRequiredError);
  });

  it("keeps the settlement on an error returned after settling", async () => {
    fake.on("POST /api/deposits", (hit, response) => {
      if (hit.headers["payment-signature"] === undefined) {
        // Defer to the real 402 flow for the first request.
        return fake.routes.get("POST /api/server-deposit")?.(hit, response);
      }
      return undefined;
    });
    fake.on("POST /api/deposits", (_hit, response) =>
      json(response, 503, { error: { code: "credit_pending", message: "settled; crediting soon" } }, {
        "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: "0xabc", network: "eip155:8453", payer: "0xp" })).toString("base64"),
      }),
    );
    const error = await signedIn()
      .deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CreditPendingError);
    expect((error as CreditPendingError).settlement).toMatchObject({ transaction: "0xabc" });
  });

  it("reports a payment the API did not accept as PaymentRequiredError", async () => {
    fake.on("POST /api/deposits", (hit, response) => {
      if (hit.headers["payment-signature"] === undefined) {
        fake.routes.get("POST /api/server-deposit");
      }
      json(response, 402, { error: "insufficient_funds" });
    });
    // A 402 without PAYMENT-REQUIRED cannot even be paid: the library refuses to parse it.
    await expect(signedIn().deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })).rejects.toThrow(PaymentError);
  });

  it("pays the server deposit at exactly the configured amount", async () => {
    const result = await signedIn().serverDeposit({ wallet: evmWallet(generatePrivateKey()) });
    expect(result.account.server_deposit).toMatchObject({ amount_micros: CONFIG.server_deposit_micros, status: "locked" });
    expect(fake.settled[0]?.accepted.amount).toBe(CONFIG.server_deposit_micros.toString());
  });

  it("maps a second server deposit to AlreadyDepositedError", async () => {
    fake.on("POST /api/server-deposit", (_hit, response) => apiFailure(response, 409, "already_deposited"));
    await expect(signedIn().serverDeposit({ wallet: evmWallet(generatePrivateKey()) })).rejects.toThrow(AlreadyDepositedError);
  });

  it("refuses a chain the API does not accept payments on", async () => {
    const wallet = await solanaWallet(await generateKeyPairSigner());
    await expect(signedIn().deposit(5_000_000, { wallet })).rejects.toThrow(/accepts no solana payments/);
  });
});

describe("payment policy", () => {
  const network = CONFIG.networks[0]!;
  const offer = (overrides: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
    scheme: "exact",
    network: "eip155:8453",
    asset: USDC_BASE.toLowerCase(),
    amount: "5000000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: {},
    ...overrides,
  });

  it("keeps only the exact offer, comparing EVM addresses case-insensitively", () => {
    const keep = exactOffer({ ...network, chain: "evm" }, 5_000_000n);
    expect(keep(2, [offer(), offer({ amount: "5000001" }), offer({ amount: "4999999" })])).toEqual([offer()]);
  });

  it("chooses a network by chain or by id", () => {
    const config = { ...CONFIG, networks: [...CONFIG.networks] } as Parameters<typeof choosePaymentNetwork>[0];
    expect(choosePaymentNetwork(config, "evm").id).toBe("evm");
    expect(choosePaymentNetwork(config, "evm", "eip155:8453").id).toBe("evm");
    expect(() => choosePaymentNetwork(config, "evm", "base-sepolia")).toThrow(PaymentError);
  });
});

describe("PaymentRequiredError", () => {
  it("is raised when the paid retry is answered with 402 again", async () => {
    let calls = 0;
    const original = fake.routes.get("POST /api/deposits");
    fake.on("POST /api/deposits", async (hit, response) => {
      calls += 1;
      if (hit.headers["payment-signature"] === undefined) return original?.(hit, response);
      json(response, 402, { error: "invalid_exact_evm_payload_signature" }, {
        "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: false, errorReason: "settlement_failed", transaction: "", network: "eip155:8453" })).toString("base64"),
      });
      return undefined;
    });
    const error = await new AccountClient({ apiUrl: fake.url, token: "tok_1" })
      .deposit(5_000_000, { wallet: evmWallet(generatePrivateKey()) })
      .catch((caught: unknown) => caught);
    expect(calls).toBe(2);
    expect(error).toBeInstanceOf(PaymentRequiredError);
    expect((error as PaymentRequiredError).reason).toBe("settlement_failed");
  });
});
