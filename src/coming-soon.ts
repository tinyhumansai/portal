/**
 * Placeholders for the Portal products that are announced but not yet served.
 *
 * GPU rental, server hosting, email inboxes, and tunnels are coming to Portal.
 * The hosted API does not expose them yet, so this module deliberately defines
 * no endpoints, request shapes, or prices for them: it only names them, so
 * that code can check availability and fail clearly today, and the real
 * clients can replace these descriptors once the API ships them.
 */
import { ComingSoonError } from "./errors.js";

/** The products that are coming soon. */
export const COMING_SOON_PRODUCTS = ["gpus", "servers", "email", "tunnels"] as const;

/** One coming-soon product. */
export type ComingSoonProduct = (typeof COMING_SOON_PRODUCTS)[number];

/** A descriptor for a product that is not available yet. */
export interface ComingSoon {
  readonly product: ComingSoonProduct;
  readonly available: false;
  /** What the product will be, in one line. */
  readonly summary: string;
  /** Throws {@link ComingSoonError}. Call it where the real client will go. */
  require(): never;
}

const SUMMARIES: Record<ComingSoonProduct, string> = {
  gpus: "rent GPUs by the hour, paid from your Portal balance",
  servers: "host servers and agent runtimes on Portal's network",
  email: "email inboxes for agents",
  tunnels: "tunnels that expose a local service to the internet",
};

/** The descriptor for one coming-soon product. */
export function comingSoon(product: ComingSoonProduct): ComingSoon {
  return Object.freeze({
    product,
    available: false as const,
    summary: SUMMARIES[product],
    require(): never {
      throw new ComingSoonError(product);
    },
  });
}
