import { dirname, join } from "path";
import { asValue, createContainer } from "@medusajs/framework/awilix";
import { GraphQLUtils, Modules } from "@medusajs/framework/utils";
import { discoveryPath } from "@medusajs/medusa/caching";
import CachingModule from "../../modules/caching";
import registerInProcessInvalidation, {
  inProcessInvalidationEventBus,
  SECOND_CLEAR_DELAY_MS,
  withInProcessInvalidation,
} from "../../modules/caching/in-process-invalidation";

/*
  The cache strategy of Medusa 2.22.7 with in-process invalidation (#338).
  These tests use Medusa's own strategy class from the installed package, so
  they fail if a Medusa upgrade changes how the strategy registers its
  invalidation handler.
*/

const { DefaultCacheStrategy } = require(join(dirname(discoveryPath), "utils", "strategy"));

type Handler = (message: any, context?: any) => unknown;

/** An event bus that records subscriptions and interceptors, as Medusa's do. */
const fakeEventBus = (withInterceptors = true) => {
  const subscribers = new Map<string, Handler[]>();
  const interceptors: Handler[] = [];
  const bus: any = {
    subscribe: jest.fn((event: string, handler: Handler) => {
      subscribers.set(event, [...(subscribers.get(event) ?? []), handler]);
      return bus;
    }),
    unsubscribe: jest.fn(() => bus),
    emit: jest.fn(async () => undefined),
  };
  if (withInterceptors) {
    bus.addInterceptor = jest.fn((handler: Handler) => {
      interceptors.push(handler);
      return bus;
    });
  }
  /** What the event bus does on emit: call every interceptor. */
  const emit = async (message: { name: string; data: unknown }) => {
    await Promise.all(interceptors.map((interceptor) => interceptor(message, { isGrouped: false })));
  };
  return { bus, subscribers, interceptors, emit };
};

const schema = GraphQLUtils.makeExecutableSchema({
  typeDefs: `
    type Product { id: ID! title: String }
    type ProductVariant { id: ID! title: String }
  `,
});

/** Medusa's strategy, wrapped, started on a fake event bus. */
const startStrategy = async (bus: any, Strategy: any = DefaultCacheStrategy) => {
  const clear = jest.fn(async () => undefined);
  const logger = { warn: jest.fn() };
  const Wrapped = withInProcessInvalidation(Strategy);
  const strategy = new Wrapped(
    { hasher: (value: string) => value, logger, [Modules.EVENT_BUS]: bus },
    { clear }
  ) as any;
  await strategy.onApplicationStart(schema, []);
  return { strategy, clear, logger };
};

const productEvent = { name: "product.product.updated", data: { id: "prod_1" } };
const productTags = ["Product:prod_1", "Product:list:*"];

describe("in-process cache invalidation", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("registers Medusa's handler as one interceptor and subscribes to no event", async () => {
    const { bus, subscribers, interceptors } = fakeEventBus();
    await startStrategy(bus);

    // Medusa's own strategy would subscribe to `*`, which queues every event.
    expect(subscribers.size).toBe(0);
    expect(bus.subscribe).not.toHaveBeenCalled();
    expect(interceptors).toHaveLength(1);
  });

  it("clears the tags of an event at once and again after the delay", async () => {
    const { bus, emit } = fakeEventBus();
    const { clear } = await startStrategy(bus);

    await emit(productEvent);
    await jest.advanceTimersByTimeAsync(0);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenLastCalledWith({
      tags: productTags,
      options: { autoInvalidate: true },
    });

    await jest.advanceTimersByTimeAsync(SECOND_CLEAR_DELAY_MS - 1);
    expect(clear).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(clear).toHaveBeenLastCalledWith({
      tags: productTags,
      options: { autoInvalidate: true },
    });
  });

  it("clears every entity of an event with several ids", async () => {
    const { bus, emit } = fakeEventBus();
    const { clear } = await startStrategy(bus);

    await emit({ name: "product.product-variant.deleted", data: { id: ["variant_1", "variant_2"] } });
    await jest.advanceTimersByTimeAsync(0);

    expect(clear).toHaveBeenCalledWith({
      tags: [
        "ProductVariant:variant_1",
        "ProductVariant:list:*",
        "ProductVariant:variant_2",
        "ProductVariant:list:*",
      ],
      options: { autoInvalidate: true },
    });
  });

  it("logs a failed second clear and does not reject", async () => {
    const { bus, emit } = fakeEventBus();
    const { clear, logger } = await startStrategy(bus);
    clear.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("cache down"));

    await emit(productEvent);
    await jest.advanceTimersByTimeAsync(SECOND_CLEAR_DELAY_MS);

    expect(clear).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("cache down"));
  });

  it("turns a `*` subscription into the interceptor when the strategy registers no interceptor", async () => {
    // A later Medusa strategy registers its handler as a `*` subscriber only.
    class SubscriberOnlyStrategy {
      constructor(private readonly container: any, private readonly cachingModule: any) {}

      async onApplicationStart() {
        this.container[Modules.EVENT_BUS].subscribe("*", async (event: any) => {
          await this.cachingModule.clear({ tags: [`event:${event.name}`] });
        });
      }
    }
    const { bus, subscribers, interceptors, emit } = fakeEventBus();
    const { clear } = await startStrategy(bus, SubscriberOnlyStrategy);

    expect(subscribers.size).toBe(0);
    expect(interceptors).toHaveLength(1);
    await emit(productEvent);
    await jest.advanceTimersByTimeAsync(SECOND_CLEAR_DELAY_MS);
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it("keeps Medusa's `*` subscription on an event bus without interceptors", async () => {
    const { bus, subscribers } = fakeEventBus(false);
    await startStrategy(bus);

    expect([...subscribers.keys()]).toEqual(["*"]);
  });

  it("passes every other call to the event bus", () => {
    const { bus, subscribers } = fakeEventBus();
    const wrapped = inProcessInvalidationEventBus(bus, console);
    const handler = jest.fn();

    wrapped.subscribe("order.placed", handler);
    (wrapped as any).emit({ name: "order.placed", data: {} });

    expect(subscribers.get("order.placed")).toEqual([handler]);
    expect(bus.emit).toHaveBeenCalledWith({ name: "order.placed", data: {} });
  });

  it("registers the wrapped strategy after the module's own loaders", async () => {
    expect(CachingModule.loaders?.at(-1)).toBe(registerInProcessInvalidation);

    const container = createContainer();
    container.register("strategy", asValue(DefaultCacheStrategy));
    await registerInProcessInvalidation({ container } as any);

    const Strategy = container.resolve<any>("strategy");
    expect(Strategy).not.toBe(DefaultCacheStrategy);
    expect(Strategy.prototype).toBeInstanceOf(DefaultCacheStrategy);
  });
});
