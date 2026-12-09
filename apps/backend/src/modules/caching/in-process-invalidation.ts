import { asValue } from "@medusajs/framework/awilix";
import { Modules } from "@medusajs/framework/utils";

/**
 * Cache invalidation without event bus jobs (#338).
 *
 * The Caching Module of Medusa 2.22.7 clears cache entries by entity tags on
 * every event. Its strategy gives the same handler to the event bus twice:
 *
 * - as an interceptor, which the event bus calls in the process that emits
 *   the event, for every event, before it queues the event;
 * - as a subscriber of `*`, which the worker runs from the queue.
 *
 * The Redis event bus queues an event only when the emitting process has a
 * subscriber for it. The `*` subscriber matches every event, so every event
 * becomes a job in the shared Redis, even an event that no cache entry can
 * depend on, such as a cart or payment event. At 1,200 users the API emitted
 * about 560 jobs a second for it.
 *
 * The interceptor already clears the entries of every event, at once, in the
 * process that emits it. Both event buses of Medusa call it, the local one and
 * the Redis one, for ungrouped events when they are emitted and for grouped
 * events when their workflow releases them. The cache entries are in one
 * Redis server, so one clear reaches every API pod. The queued clear repeats
 * it, usually milliseconds later.
 *
 * This strategy keeps the interceptor and drops the `*` subscription. In its
 * place, the interceptor clears the same tags a second time,
 * `SECOND_CLEAR_DELAY_MS` after the event, in the same process. The second
 * clear removes an entry that a read stored after the first clear with data
 * it had read before the write, as the queued clear did. Nothing else
 * subscribes to `*`, so an event without a subscriber is no longer queued.
 *
 * The handler, its tags and its operations are Medusa's: only the place and
 * the time of the second call change. If the event bus has no interceptors,
 * the strategy keeps Medusa's `*` subscription.
 */

/** The delay of the second clear of an event, in milliseconds. */
export const SECOND_CLEAR_DELAY_MS = 2_000;

type Handler = (message: unknown, context?: unknown) => unknown;

type InvalidationEventBus = {
  subscribe(event: string | symbol, handler: Handler, context?: unknown): unknown;
  addInterceptor?(handler: Handler): unknown;
};

type Logger = { warn(message: string): void };

// Medusa constructs the strategy with its container and the module service.
type CacheStrategyClass = new (...args: any[]) => object;

/**
 * Wrap an event bus for the cache strategy. A `*` subscription and an
 * interceptor of the same handler become one interceptor that runs the
 * handler at once and again after `delayMs`. Every other call goes to the
 * event bus unchanged.
 */
export function inProcessInvalidationEventBus<T extends InvalidationEventBus>(
  eventBus: T,
  logger: Logger,
  delayMs: number = SECOND_CLEAR_DELAY_MS
): T {
  if (typeof eventBus.addInterceptor !== "function") {
    return eventBus;
  }

  const intercepted = new WeakSet<Handler>();

  const intercept = (handler: Handler) => {
    if (intercepted.has(handler)) {
      return;
    }
    intercepted.add(handler);

    eventBus.addInterceptor!((message, context) => {
      const timer = setTimeout(() => {
        Promise.resolve()
          .then(() => handler(message, context))
          .catch((error) => {
            logger.warn(
              `[caching] The second cache clear of an event failed: ${error?.message ?? error}`
            );
          });
      }, delayMs);
      // A pending second clear must not keep a stopping process alive.
      timer.unref?.();

      return handler(message, context);
    });
  };

  return new Proxy(eventBus, {
    get(target, key, receiver) {
      if (key === "subscribe") {
        return (event: string | symbol, handler: Handler, context?: unknown) => {
          if (event === "*") {
            intercept(handler);
            return receiver;
          }
          return target.subscribe(event, handler, context);
        };
      }

      if (key === "addInterceptor") {
        return (handler: Handler) => {
          intercept(handler);
          return receiver;
        };
      }

      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * A subclass of the module's cache strategy that sees the event bus through
 * `inProcessInvalidationEventBus`. The strategy reads the event bus from its
 * container when the application starts.
 */
export function withInProcessInvalidation<T extends CacheStrategyClass>(Strategy: T): T {
  return class InProcessInvalidationStrategy extends Strategy {
    constructor(...args: any[]) {
      const [container, cachingModule] = args;
      const logger: Logger = container.logger ?? console;
      let eventBus: InvalidationEventBus | undefined;

      const scoped = new Proxy(container, {
        get(target, key) {
          if (key !== Modules.EVENT_BUS) {
            return target[key];
          }
          eventBus ??= inProcessInvalidationEventBus(target[key], logger);
          return eventBus;
        },
      });

      super(scoped, cachingModule);
    }
  };
}

/**
 * Module loader that runs after the Caching Module's own loaders, which
 * register its default strategy as `strategy`, and before the module service
 * builds the strategy.
 */
export default async function registerInProcessInvalidation({
  container,
}: {
  container: { resolve<T = unknown>(key: string): T; register(key: string, resolver: unknown): unknown };
}): Promise<void> {
  const Strategy = container.resolve<CacheStrategyClass>("strategy");
  container.register("strategy", asValue(withInProcessInvalidation(Strategy)));
}
