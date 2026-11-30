import { describe, expect, it } from "vitest";
import { formatUsd, parseUsd, toMicros, toMoney } from "../src/account/money.js";
import {
  API_ERROR_CLASSES,
  InvalidArgumentError,
  InvalidPayloadError,
  KycRequiredError,
  MissingCredentialsError,
  PortalApiError,
  PortalError,
  RateLimitedError,
  UnknownCapabilityError,
  apiError,
} from "../src/errors.js";

describe("Portal API error mapping", () => {
  it.each(Object.entries(API_ERROR_CLASSES))("maps %s to its own class", (code, Class) => {
    const error = apiError(400, { error: { code, message: `about ${code}` } });
    expect(error).toBeInstanceOf(Class);
    expect(error).toBeInstanceOf(PortalApiError);
    expect(error).toBeInstanceOf(PortalError);
    expect(error.code).toBe(code);
    expect(error.status).toBe(400);
    expect(error.message).toBe(`about ${code}`);
  });

  it("carries the message the API sent", () => {
    const error = apiError(403, { error: { code: "kyc_required", message: "kyc required: usage_limit" } });
    expect(error).toBeInstanceOf(KycRequiredError);
    expect(error.message).toBe("kyc required: usage_limit");
    expect(error.name).toBe("KycRequiredError");
  });

  it("reads Retry-After for rate limiting", () => {
    const error = apiError(429, { error: { code: "rate_limited", message: "slow down" } }, "3");
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfterSeconds).toBe(3);
    expect((apiError(429, { error: { code: "rate_limited" } }, "soon") as RateLimitedError).retryAfterSeconds).toBeUndefined();
  });

  it("understands the x402 library's string error bodies", () => {
    const error = apiError(400, { error: "invalid_payload" });
    expect(error).toBeInstanceOf(InvalidPayloadError);
  });

  it("keeps an undocumented code, and falls back to the status for anything else", () => {
    const unknown = apiError(418, { error: { code: "teapot", message: "short and stout" } });
    expect(unknown.constructor).toBe(PortalApiError);
    expect(unknown.code).toBe("teapot");
    const opaque = apiError(502, "<html>bad gateway</html>");
    expect(opaque.code).toBe("http_502");
    expect(opaque.message).toMatch(/502/);
  });
});

describe("local errors", () => {
  it("name both credential variables", () => {
    expect(new MissingCredentialsError().message).toMatch(/TINYHUMANS_API_KEY.*TINYHUMANS_TOKEN/);
  });

  it("suggest the closest capability", () => {
    const error = new UnknownCapabilityError("models.chatt", ["models.chat"]);
    expect(error.message).toBe("unknown capability: models.chatt (did you mean models.chat?)");
    expect(new UnknownCapabilityError("zz").message).toBe("unknown capability: zz");
  });

  it("have stable codes", () => {
    expect(new InvalidArgumentError("x", "a string").code).toBe("invalid_argument");
  });
});

describe("money", () => {
  it("parses USD amounts exactly, without floating point", () => {
    expect(parseUsd("5")).toBe(5_000_000n);
    expect(parseUsd("5.25")).toBe(5_250_000n);
    expect(parseUsd("$0.000001")).toBe(1n);
    expect(parseUsd("0.1")).toBe(100_000n);
    expect(parseUsd("123456789.123456")).toBe(123_456_789_123_456n);
  });

  it.each(["0", "0.0", "-1", "1.0000001", "1e3", "abc", "", "1.", ".5"])("rejects %j", (text) => {
    expect(() => parseUsd(text)).toThrow(InvalidArgumentError);
  });

  it("validates micro amounts", () => {
    expect(toMicros(5)).toBe(5n);
    expect(toMicros(7n)).toBe(7n);
    expect(() => toMicros(0)).toThrow(/greater than zero/);
    expect(() => toMicros(1.5)).toThrow(/whole number/);
  });

  it("formats micro-USDC for people", () => {
    expect(formatUsd(5_250_000)).toBe("5.25");
    expect(formatUsd(5_000_000)).toBe("5.00");
    expect(formatUsd(1)).toBe("0.000001");
    expect(formatUsd(-2_000_000)).toBe("-2.00");
  });

  it("formats an exact x402 money cap", () => {
    expect(toMoney(5_000_000n)).toBe("$5.000000");
    expect(toMoney(1n)).toBe("$0.000001");
  });
});
