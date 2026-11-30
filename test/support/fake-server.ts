/**
 * A local stand-in for both backends, so integration tests never touch the
 * network: the TinyHumans capability API and the hosted Portal API, including
 * an x402 `402` flow settled by a mock facilitator.
 *
 * The 402 side uses the official x402 header codecs (`@x402/core/http`), so
 * the client under test sees exactly what the real library middleware sends.
 * The "facilitator" checks the EIP-3009 signature with viem and reports a
 * settlement; nothing touches a chain.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { getBase58Encoder, getPublicKeyFromAddress, getUtf8Encoder, verifySignature, address as solanaAddress, type SignatureBytes } from "@solana/kit";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { verifyMessage, verifyTypedData } from "viem";

/** One request the fake received. */
export interface Hit {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** A canned answer for one route. */
export type Handler = (hit: Hit, response: ServerResponse) => void | Promise<void>;

export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const PAY_TO = "0x1111111111111111111111111111111111111111";
export const TERMS = "2026-11-30";

export const CONFIG = {
  terms_version: TERMS,
  min_deposit_micros: 1_000_000,
  server_deposit_micros: 25_000_000,
  server_deposit_lock_days: 90,
  networks: [
    { id: "evm", chain: "evm", x402_network: "eip155:8453", asset: "USDC", asset_address: USDC_BASE, pay_to: PAY_TO },
  ],
  screening_provider: "trm",
  kyc_usage_limit_micros: 250_000_000,
};

export function account(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "acc_1",
    address: "0xabc",
    chain: "evm",
    status: "active",
    balance_micros: 0,
    server_deposit: null,
    can_run_servers: false,
    terms_version: TERMS,
    created_at: "2026-11-30T12:00:00Z",
    kyc: { status: "none", required_reason: "", required_at: null, verified_at: null },
    ...overrides,
  };
}

/** Write a JSON response. */
export function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

/** The documented Portal API error shape. */
export function apiFailure(response: ServerResponse, status: number, code: string, message = code): void {
  json(response, status, { error: { code, message } });
}

/** A fake backend with overridable routes and a log of every request. */
export class FakeServer {
  readonly hits: Hit[] = [];
  readonly routes = new Map<string, Handler>();
  /** Signed sign-in requests the fake verified, by address. */
  readonly signedIn: string[] = [];
  /** Payments the mock facilitator settled. */
  readonly settled: PaymentPayload[] = [];
  /** What the 402 asks for, keyed by path; override to test a mismatching offer. */
  offer: (path: string, amount: string) => PaymentRequirements = (_path, amount) => ({
    scheme: "exact",
    network: "eip155:8453",
    asset: USDC_BASE,
    amount,
    payTo: PAY_TO,
    maxTimeoutSeconds: 300,
    extra: { name: "USD Coin", version: "2" },
  });
  balance = 0;

  private constructor(
    private readonly server: Server,
    readonly url: string,
  ) {}

  static async start(): Promise<FakeServer> {
    const ready: { fake?: FakeServer } = {};
    const server = createServer((request, response) => {
      void ready.fake?.handle(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const fake = new FakeServer(server, `http://127.0.0.1:${port.toString()}`);
    ready.fake = fake;
    fake.installPortalApi();
    return fake;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Register a handler for `METHOD /path` (exact path, without the query). */
  on(route: string, handler: Handler): this {
    this.routes.set(route, handler);
    return this;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const url = new URL(request.url ?? "/", this.url);
    const hit: Hit = {
      method: request.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      headers: request.headers,
      body: Buffer.concat(chunks),
    };
    this.hits.push(hit);
    const handler = this.routes.get(`${hit.method} ${hit.path}`);
    if (handler === undefined) {
      json(response, 404, { error: { code: "not_found", message: `no fake route for ${hit.method} ${hit.path}` } });
      return;
    }
    try {
      await handler(hit, response);
    } catch (error) {
      json(response, 500, { error: { code: "fake_failure", message: String(error) } });
    }
  }

  /** The Portal API routes, with real signature checks and an x402 flow. */
  private installPortalApi(): void {
    const nonces = new Map<string, { message: string; address: string; chain: string }>();
    this.on("GET /api/config", (_hit, response) => json(response, 200, CONFIG));
    this.on("POST /api/auth/nonce", (hit, response) => {
      const { address, chain } = JSON.parse(hit.body.toString()) as { address: string; chain: string };
      const nonce = `n${(nonces.size + 1).toString()}`;
      const message = `portal.tinyhumans.ai wants you to sign in with your account:\n${address}\n\nNonce: ${nonce}`;
      nonces.set(nonce, { message, address, chain });
      json(response, 200, { nonce, message, expires_at: "2026-11-30T12:10:00Z" });
    });
    this.on("POST /api/auth/verify", async (hit, response) => {
      const body = JSON.parse(hit.body.toString()) as Record<string, string>;
      const issued = nonces.get(body.nonce ?? "");
      if (issued === undefined || issued.address !== body.address) return apiFailure(response, 401, "nonce_expired");
      if (body.accept_terms !== TERMS) return apiFailure(response, 400, "terms_not_accepted", `accept terms ${TERMS}`);
      nonces.delete(body.nonce ?? "");
      const valid =
        issued.chain === "evm"
          ? await verifyMessage({ address: issued.address as `0x${string}`, message: issued.message, signature: body.signature as `0x${string}` })
          : await verifySolana(issued.address, issued.message, body.signature ?? "");
      if (!valid) return apiFailure(response, 401, "invalid_signature");
      this.signedIn.push(issued.address);
      json(response, 200, { token: `tok_${issued.address}`, account: account({ address: issued.address, chain: issued.chain }) });
    });
    this.on("POST /api/auth/logout", (_hit, response) => {
      response.writeHead(204);
      response.end();
    });
    this.on("GET /api/me", (hit, response) => {
      if (!authorized(hit)) return apiFailure(response, 401, "unauthorized");
      json(response, 200, account({ balance_micros: this.balance }));
    });
    this.on("GET /api/ledger", (hit, response) => {
      if (!authorized(hit)) return apiFailure(response, 401, "unauthorized");
      json(response, 200, {
        entries: [
          {
            id: "led_1",
            kind: "deposit",
            amount_micros: 5_000_000,
            held_micros: 0,
            balance_after_micros: 5_000_000,
            reference: "0xsettled",
            network: "eip155:8453",
            created_at: "2026-11-30T12:00:00Z",
          },
        ],
      });
    });
    this.on("POST /api/deposits", (hit, response) => this.paid(hit, response, hit.query.get("amount_micros") ?? ""));
    this.on("POST /api/server-deposit", (hit, response) =>
      this.paid(hit, response, CONFIG.server_deposit_micros.toString()),
    );
  }

  /** The x402 flow: 402 with PAYMENT-REQUIRED, then verify, settle, and credit. */
  private async paid(hit: Hit, response: ServerResponse, amount: string): Promise<void> {
    if (!authorized(hit)) return apiFailure(response, 401, "unauthorized");
    if (!/^\d+$/.test(amount)) return apiFailure(response, 400, "invalid_request");
    const requirements = this.offer(hit.path, amount);
    const header = hit.headers["payment-signature"];
    if (typeof header !== "string") {
      const required = encodePaymentRequiredHeader({
        x402Version: 2,
        error: "Payment required",
        resource: { url: `${this.url}${hit.path}`, description: "deposit", mimeType: "application/json" },
        accepts: [requirements],
      });
      json(response, 402, { error: "Payment required" }, { "PAYMENT-REQUIRED": required });
      return;
    }
    const payload = decodePaymentSignatureHeader(header);
    const authorization = (payload.payload as { authorization: Record<string, string>; signature: `0x${string}` }).authorization;
    const verified = await verifyTypedData({
      address: authorization.from as `0x${string}`,
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC_BASE },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: {
        from: authorization.from as `0x${string}`,
        to: authorization.to as `0x${string}`,
        value: BigInt(authorization.value ?? "0"),
        validAfter: BigInt(authorization.validAfter ?? "0"),
        validBefore: BigInt(authorization.validBefore ?? "0"),
        nonce: authorization.nonce as `0x${string}`,
      },
      signature: (payload.payload as { signature: `0x${string}` }).signature,
    });
    if (!verified || authorization.value !== requirements.amount || authorization.to !== requirements.payTo) {
      json(response, 402, { error: "invalid_exact_evm_payload_signature" }, {
        "PAYMENT-REQUIRED": encodePaymentRequiredHeader({
          x402Version: 2,
          error: "invalid signature",
          resource: { url: `${this.url}${hit.path}` },
          accepts: [requirements],
        }),
      });
      return;
    }
    this.settled.push(payload);
    const settlement = encodePaymentResponseHeader({
      success: true,
      transaction: "0xsettled",
      network: "eip155:8453",
      payer: authorization.from ?? "",
    });
    if (hit.path === "/api/server-deposit") {
      json(
        response,
        200,
        {
          account: account({
            server_deposit: { amount_micros: Number(amount), status: "locked", locked_at: "2026-11-30T12:00:00Z", unlocks_at: "2027-02-28T12:00:00Z" },
            can_run_servers: true,
          }),
        },
        { "PAYMENT-RESPONSE": settlement },
      );
      return;
    }
    this.balance += Number(amount);
    json(
      response,
      200,
      {
        entry: {
          id: "led_2",
          kind: "deposit",
          amount_micros: Number(amount),
          held_micros: 0,
          balance_after_micros: this.balance,
          reference: "0xsettled",
          network: "eip155:8453",
          created_at: "2026-11-30T12:00:00Z",
        },
        account: account({ balance_micros: this.balance }),
      },
      { "PAYMENT-RESPONSE": settlement },
    );
  }
}

function authorized(hit: Hit): boolean {
  return typeof hit.headers.authorization === "string" && hit.headers.authorization.startsWith("Bearer tok_");
}

async function verifySolana(address: string, message: string, signature: string): Promise<boolean> {
  // Kit types the key as the DOM `CryptoKey`, which this Node-only project's lib does not declare.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const key = await getPublicKeyFromAddress(solanaAddress(address));
  const bytes = Uint8Array.from(getBase58Encoder().encode(signature)) as SignatureBytes;
  return verifySignature(key, bytes, getUtf8Encoder().encode(message));
}
