/**
 * Every failure Portal reports, as a typed error.
 *
 * Callers branch on the class (or on `code`, which is stable), never on the
 * message text. The classes fall into four groups, which is the distinction an
 * agent needs to decide what to do next:
 *
 * - **Configuration**: {@link MissingCredentialsError}, {@link NotSignedInError},
 *   {@link InvalidKeyError}. Nothing works until the operator fixes it.
 * - **Request construction**: {@link UnknownCapabilityError}, the argument
 *   errors, {@link BinaryResponseError}, and friends. The call was rejected
 *   locally, before any network traffic.
 * - **Catalog execution**: {@link BackendError} and {@link TransportError}. The
 *   call left the process and something downstream failed.
 * - **Account API**: {@link PortalApiError} and one subclass per documented
 *   error code of the hosted Portal API, plus the payment errors
 *   {@link PaymentRequiredError} and {@link PaymentError}.
 */

/** The base class of every error Portal throws. */
export class PortalError extends Error {
  /** A stable, snake_case identifier for the failure. */
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

// ---- configuration ------------------------------------------------------

/** No bearer token and no API key were configured for a catalog call. */
export class MissingCredentialsError extends PortalError {
  constructor() {
    super("missing_credentials", "no credential configured: set TINYHUMANS_API_KEY or TINYHUMANS_TOKEN");
  }
}

/** An account call needs a Portal session and there is none. */
export class NotSignedInError extends PortalError {
  constructor(message = "not signed in to Portal: run `portal login` first") {
    super("not_signed_in", message);
  }
}

/** A wallet key could not be read or parsed. The key itself is never echoed. */
export class InvalidKeyError extends PortalError {
  constructor(message: string) {
    super("invalid_key", message);
  }
}

/** A product that is announced but not yet available through the API. */
export class ComingSoonError extends PortalError {
  readonly product: string;

  constructor(product: string) {
    super("coming_soon", `${product} on Portal is coming soon and is not available through the API yet`);
    this.product = product;
  }
}

// ---- request construction ----------------------------------------------

/** The requested capability identifier is not in the catalog. */
export class UnknownCapabilityError extends PortalError {
  readonly capability: string;
  readonly suggestions: string[];

  constructor(capability: string, suggestions: string[] = []) {
    const hint = suggestions.length === 0 ? "" : ` (did you mean ${suggestions.join(", ")}?)`;
    super("unknown_capability", `unknown capability: ${capability}${hint}`);
    this.capability = capability;
    this.suggestions = suggestions;
  }
}

/** A required argument was absent. */
export class MissingArgumentError extends PortalError {
  readonly capability: string;
  readonly param: string;

  constructor(capability: string, param: string) {
    super("missing_argument", `capability ${capability} requires the argument ${param}`);
    this.capability = capability;
    this.param = param;
  }
}

/** An argument was present but had the wrong JSON type, or could not be read. */
export class InvalidArgumentError extends PortalError {
  readonly param: string;
  readonly expected: string;

  constructor(param: string, expected: string) {
    super("invalid_argument", `argument ${param} must be ${expected}`);
    this.param = param;
    this.expected = expected;
  }
}

/**
 * An argument was supplied that the capability does not declare. Rejected
 * rather than ignored: a silently dropped argument reads as a successful call
 * that quietly did something else.
 */
export class UnexpectedArgumentError extends PortalError {
  readonly capability: string;
  readonly param: string;

  constructor(capability: string, param: string) {
    super("unexpected_argument", `capability ${capability} has no argument named ${param}`);
    this.capability = capability;
    this.param = param;
  }
}

/** The top-level arguments were not a JSON object. */
export class InvalidArgumentsError extends PortalError {
  readonly got: string;

  constructor(got: string) {
    super("invalid_arguments", `arguments must be a json object, got ${got}`);
    this.got = got;
  }
}

/**
 * A JSON capability was invoked but its response is bytes. Bytes are never
 * inlined into a JSON result; use `invokeBytes`, `portal call --out <path>`, or
 * the MCP `save_to` argument.
 */
export class BinaryResponseError extends PortalError {
  readonly capability: string;

  constructor(capability: string) {
    super("binary_response", `capability ${capability} returns bytes: invoke it with an output path`);
    this.capability = capability;
  }
}

/** A byte-returning capability was invoked with query or body arguments it cannot send. */
export class UnsupportedByteRequestError extends PortalError {
  readonly capability: string;

  constructor(capability: string) {
    super(
      "unsupported_byte_request",
      `capability ${capability} needs query or body arguments that the byte transport cannot send; ` +
        "call it without those arguments or use invoke() if it returns json",
    );
    this.capability = capability;
  }
}

/** A credential is configured but the origin is non-loopback cleartext HTTP. */
export class InsecureCredentialsError extends PortalError {
  readonly baseUrl: string;

  constructor(baseUrl: string) {
    super(
      "insecure_credentials",
      `refusing to send credentials to ${baseUrl} over unencrypted http; use https, or omit ` +
        "credentials for local development against localhost or 127.0.0.1",
    );
    this.baseUrl = baseUrl;
  }
}

/** A raw request targeted an administrative route or a webhook receiver. */
export class RouteNotExposedError extends PortalError {
  constructor(method: string, path: string) {
    super("route_not_exposed", `route is intentionally not exposed: ${method} ${path}`);
  }
}

// ---- catalog execution ---------------------------------------------------

/**
 * The TinyHumans backend rejected a catalog call: a non-2xx status, or a
 * `{success: false}` envelope (which the backend does not always pair with an
 * error status).
 */
export class BackendError extends PortalError {
  /** The HTTP status, when the failure was a status rather than an envelope. */
  readonly status: number | undefined;
  /** The decoded response body. */
  readonly body: unknown;
  /** The backend's own `errorCode`, when the envelope carried one. */
  readonly errorCode: string | undefined;

  constructor(message: string, details: { status?: number; body?: unknown; errorCode?: string }) {
    super("backend_error", `backend call failed: ${message}`);
    this.status = details.status;
    this.body = details.body;
    this.errorCode = details.errorCode;
  }
}

/** The request never got an HTTP response: DNS, connection, or TLS failure. */
export class TransportError extends PortalError {
  constructor(url: string, cause: unknown) {
    super("transport_error", `could not reach ${url}: ${describeCause(cause)}`, { cause });
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const inner = (cause as { cause?: unknown }).cause;
    if (inner instanceof Error && inner.message !== "") return inner.message;
    return cause.message;
  }
  return String(cause);
}

// ---- the hosted Portal API -----------------------------------------------

/**
 * An error the hosted Portal API returned as
 * `{"error": {"code": "...", "message": "..."}}`. Each documented code has its
 * own subclass; an undocumented one arrives as this base class with its code.
 */
export class PortalApiError extends PortalError {
  /** The HTTP status. */
  readonly status: number;
  /**
   * The on-chain settlement, when a paid call settled before the API refused
   * it (`wallet_blocked` or `credit_pending` after settlement).
   */
  settlement?: Settlement;

  constructor(status: number, code: string, message: string) {
    super(code, message);
    this.status = status;
  }
}

/** `400 invalid_request`: bad JSON, a bad chain or address, or a bad amount. */
export class InvalidRequestError extends PortalApiError {}
/** `401 invalid_signature`: the sign-in signature did not verify. Request a new nonce. */
export class InvalidSignatureError extends PortalApiError {}
/** `401 nonce_expired`: the nonce expired, was used, or was issued to another address. */
export class NonceExpiredError extends PortalApiError {}
/** `400 terms_not_accepted`: sign-in must accept the current terms version. */
export class TermsNotAcceptedError extends PortalApiError {}
/** `403 wallet_blocked`: wallet screening refused the wallet or the payer; the account is frozen. */
export class WalletBlockedError extends PortalApiError {}
/** `503 screening_unavailable`: screening could not answer and fails closed. Retry later. */
export class ScreeningUnavailableError extends PortalApiError {}
/** `401 unauthorized`: the session token is missing, unknown, or expired. */
export class UnauthorizedError extends PortalApiError {}
/** `403 kyc_required`: identity verification is required before this is allowed. */
export class KycRequiredError extends PortalApiError {}
/** `403 account_frozen`: the account is frozen until KYC is completed. */
export class AccountFrozenError extends PortalApiError {}
/** `400 below_minimum`: the deposit is below `min_deposit_micros`. */
export class BelowMinimumError extends PortalApiError {}
/** `409 already_deposited`: a locked or released server deposit already exists. */
export class AlreadyDepositedError extends PortalApiError {}
/**
 * `503 credit_pending`: the payment settled but is not credited yet. It is
 * credited automatically; do not pay again.
 */
export class CreditPendingError extends PortalApiError {}
/** `402 insufficient_balance`: the balance cannot cover a metered call. */
export class InsufficientBalanceError extends PortalApiError {}
/** `413 request_too_large`: the request body is over the API's limit. */
export class RequestTooLargeError extends PortalApiError {}
/** `404 not_found`. */
export class NotFoundError extends PortalApiError {}
/** `400 invalid_payload`: the x402 payment header did not decode. */
export class InvalidPayloadError extends PortalApiError {}

/** `429 rate_limited`: too many sign-in requests from this address. */
export class RateLimitedError extends PortalApiError {
  /** Seconds to wait, from `Retry-After`, when the API sent one. */
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(status, code, message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Every documented Portal API error code and the class it maps to. */
export const API_ERROR_CLASSES = {
  invalid_request: InvalidRequestError,
  invalid_signature: InvalidSignatureError,
  nonce_expired: NonceExpiredError,
  terms_not_accepted: TermsNotAcceptedError,
  wallet_blocked: WalletBlockedError,
  screening_unavailable: ScreeningUnavailableError,
  unauthorized: UnauthorizedError,
  kyc_required: KycRequiredError,
  account_frozen: AccountFrozenError,
  below_minimum: BelowMinimumError,
  already_deposited: AlreadyDepositedError,
  credit_pending: CreditPendingError,
  insufficient_balance: InsufficientBalanceError,
  request_too_large: RequestTooLargeError,
  rate_limited: RateLimitedError,
  not_found: NotFoundError,
  invalid_payload: InvalidPayloadError,
} as const;

/** A documented Portal API error code. */
export type ApiErrorCode = keyof typeof API_ERROR_CLASSES;

/** Settlement details the x402 library reports in `PAYMENT-RESPONSE`. */
export interface Settlement {
  success: boolean;
  transaction?: string;
  network?: string;
  payer?: string;
  errorReason?: string;
}

/**
 * The x402 payment did not go through: the API answered `402`, either asking
 * for payment again (the payment failed verification or did not match) or
 * reporting a failed settlement. No credit was applied.
 */
export class PaymentRequiredError extends PortalError {
  readonly status = 402;
  /** Why, as the library reported it. */
  readonly reason: string;
  /** The settlement result, when the API attempted one. */
  readonly settlement: Settlement | undefined;

  constructor(reason: string, settlement?: Settlement) {
    super("payment_required", `payment was not accepted: ${reason}`);
    this.reason = reason;
    this.settlement = settlement;
  }
}

/**
 * The payment could not be created on this side: the offer did not match the
 * exact amount, asset, and network expected, a spend control refused it, or
 * the wallet could not sign. Nothing was paid.
 */
export class PaymentError extends PortalError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("payment_failed", message, options);
  }
}

/**
 * Build the typed error for a Portal API failure.
 *
 * Accepts the documented `{"error": {"code", "message"}}` body and the x402
 * library's `{"error": "..."}` body, and falls back to a generic
 * {@link PortalApiError} for anything else.
 */
export function apiError(status: number, body: unknown, retryAfter?: string | null): PortalApiError {
  let code = `http_${status}`;
  let message = `the Portal API answered ${status}`;
  const error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  if (typeof error === "object" && error !== null) {
    const fields = error as { code?: unknown; message?: unknown };
    if (typeof fields.code === "string" && fields.code !== "") code = fields.code;
    if (typeof fields.message === "string" && fields.message !== "") message = fields.message;
  } else if (typeof error === "string" && error !== "") {
    // The x402 library's own bodies are `{"error": "invalid_payload"}` style.
    if (/^[a-z_]+$/.test(error)) code = error;
    message = error;
  }
  if (code === "rate_limited") {
    const seconds = retryAfter == null ? undefined : Number(retryAfter);
    return new RateLimitedError(status, code, message, Number.isFinite(seconds) ? seconds : undefined);
  }
  const Known = (API_ERROR_CLASSES as Record<string, typeof PortalApiError | undefined>)[code];
  return Known === undefined ? new PortalApiError(status, code, message) : new Known(status, code, message);
}
