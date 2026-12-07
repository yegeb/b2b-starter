import { lookup } from "node:dns/promises";
import { request } from "node:http";
import type { Logger } from "@medusajs/framework/types";
import { MedusaError } from "@medusajs/framework/utils";

/**
 * Catalog revalidation of the storefront (#317).
 *
 * The storefront keeps a shared catalog cache in each of its processes. When
 * a product, price, price list, category, collection or region changes, the
 * worker calls the storefront's revalidation route on every storefront pod,
 * so no pod serves the old catalog.
 *
 * - STOREFRONT_REVALIDATE_URL: the route, for example
 *   `http://storefront-pods.b2b.svc.cluster.local:8000/api/revalidate`. Its
 *   host name is resolved to all its addresses (a headless Service returns
 *   one per ready pod), and each address gets one request.
 * - STOREFRONT_REVALIDATE_SECRET: sent as `Authorization: Bearer <secret>`.
 *
 * Without both settings the revalidation is off: the storefront entries then
 * expire after their freshness time only.
 *
 * Events often come in bursts (an import, a price list with many prices), so
 * the requests of one burst are combined: the first event starts a short
 * timer and every pod gets one request when it ends.
 */
export const STOREFRONT_REVALIDATE_URL_ENV = "STOREFRONT_REVALIDATE_URL";
export const STOREFRONT_REVALIDATE_SECRET_ENV = "STOREFRONT_REVALIDATE_SECRET";

/** Events that change what the storefront shows in its catalog. */
export const STOREFRONT_CATALOG_EVENTS = [
  "product.created",
  "product.updated",
  "product.deleted",
  "product-variant.created",
  "product-variant.updated",
  "product-variant.deleted",
  "product-option.created",
  "product-option.updated",
  "product-option.deleted",
  "product-option-value.updated",
  "product-option-value.deleted",
  "product-tag.updated",
  "product-tag.deleted",
  "product-type.updated",
  "product-type.deleted",
  "product-category.created",
  "product-category.updated",
  "product-category.deleted",
  "product-collection.created",
  "product-collection.updated",
  "product-collection.deleted",
  "price-list.created",
  "price-list.updated",
  "price-list.deleted",
  "price-list.prices_added",
  "price-list.prices_updated",
  "price-list.prices_removed",
  "region.created",
  "region.updated",
  "region.deleted",
  "sales-channel.updated",
  "sales-channel.deleted",
];

const REQUEST_TIMEOUT_MS = 3000;
export const REVALIDATION_DELAY_MS = 500;

export type StorefrontRevalidationConfig = {
  url: URL;
  secret: string;
};

export function storefrontRevalidationConfig(
  env: Record<string, string | undefined> = process.env
): StorefrontRevalidationConfig | null {
  const url = env[STOREFRONT_REVALIDATE_URL_ENV]?.trim();
  const secret = env[STOREFRONT_REVALIDATE_SECRET_ENV]?.trim();

  if (!url || !secret) {
    return null;
  }

  const parsed = new URL(url);
  if (parsed.protocol !== "http:") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${STOREFRONT_REVALIDATE_URL_ENV} must be an http:// URL inside the cluster, not ${parsed.protocol}`
    );
  }

  return { url: parsed, secret };
}

export type RevalidationResult = {
  address: string;
  status: number | null;
  error?: string;
};

type Resolve = (host: string) => Promise<string[]>;
type Send = (
  address: string,
  config: StorefrontRevalidationConfig
) => Promise<RevalidationResult>;

const resolveAll: Resolve = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

export const postRevalidation: Send = (address, config) => {
  return new Promise((done) => {
    const req = request(
      {
        host: address,
        port: config.url.port || 80,
        path: `${config.url.pathname}${config.url.search}`,
        method: "POST",
        headers: {
          host: config.url.host,
          authorization: `Bearer ${config.secret}`,
          "content-length": 0,
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        res.on("end", () => done({ address, status: res.statusCode ?? null }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (error) =>
      done({ address, status: null, error: error.message })
    );
    req.end();
  });
};

/**
 * Sends one revalidation request to each address of the configured host.
 */
export async function revalidateStorefrontCatalog(
  config: StorefrontRevalidationConfig,
  resolve: Resolve = resolveAll,
  send: Send = postRevalidation
): Promise<RevalidationResult[]> {
  const addresses = [...new Set(await resolve(config.url.hostname))];
  return Promise.all(addresses.map((address) => send(address, config)));
}

/**
 * Combines the revalidation requests of a burst of events: the first call
 * starts a timer of `delayMs`, and calls before it ends add nothing. A call
 * while requests are being sent starts a new timer, so a change during that
 * time is not lost.
 */
export function createRevalidationScheduler(
  send: () => Promise<void>,
  delayMs: number = REVALIDATION_DELAY_MS
) {
  let timer: NodeJS.Timeout | null = null;

  return {
    schedule(): void {
      if (timer) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        void send();
      }, delayMs);
      timer.unref?.();
    },
    get pending(): boolean {
      return timer !== null;
    },
  };
}

async function sendAndLog(logger: Logger): Promise<void> {
  let config: StorefrontRevalidationConfig | null;
  try {
    config = storefrontRevalidationConfig();
  } catch (error) {
    logger.error(
      `Storefront catalog revalidation is misconfigured: ${(error as Error).message}`
    );
    return;
  }
  if (!config) {
    return;
  }

  try {
    const results = await revalidateStorefrontCatalog(config);
    const failed = results.filter((result) => result.status !== 200);
    if (!results.length) {
      logger.warn(
        `Storefront catalog revalidation found no address for ${config.url.hostname}`
      );
    } else if (failed.length) {
      logger.warn(
        `Storefront catalog revalidation failed on ${failed.length} of ${results.length} pods: ` +
          failed
            .map(
              (result) =>
                `${result.address} ${result.status ?? result.error ?? "no answer"}`
            )
            .join(", ")
      );
    } else {
      logger.info(
        `Storefront catalog revalidated on ${results.length} pod${results.length === 1 ? "" : "s"}`
      );
    }
  } catch (error) {
    logger.warn(
      `Storefront catalog revalidation failed: ${(error as Error).message}`
    );
  }
}

let scheduler: ReturnType<typeof createRevalidationScheduler> | null = null;

/**
 * Asks every storefront pod to drop its catalog cache, after the current
 * burst of events. Does nothing when the revalidation is not configured.
 */
export function requestStorefrontCatalogRevalidation(logger: Logger): void {
  if (!process.env[STOREFRONT_REVALIDATE_URL_ENV]) {
    return;
  }
  scheduler ??= createRevalidationScheduler(() => sendAndLog(logger));
  scheduler.schedule();
}
