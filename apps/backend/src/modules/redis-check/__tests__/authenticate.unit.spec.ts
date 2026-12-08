import { MedusaError } from "@medusajs/framework/utils";
import { authenticateRedis, RedisClientFactory } from "../loaders/authenticate";

const URL = "redis://:secret-password@redis.internal:6379";

const fakeClient = (failure?: Error) => ({
  connect: jest.fn(async () => undefined),
  ping: jest.fn(async () => {
    if (failure) {
      throw failure;
    }
    return "PONG";
  }),
  disconnect: jest.fn(),
});

describe("authenticateRedis", () => {
  it("does nothing without a Redis URL", async () => {
    const create = jest.fn() as unknown as RedisClientFactory;

    await authenticateRedis({}, create);
    await authenticateRedis(undefined, create);

    expect(create).not.toHaveBeenCalled();
  });

  it("pings Redis once with the providers' TLS options and closes the client", async () => {
    const client = fakeClient();
    const create = jest.fn(() => client) as unknown as RedisClientFactory;
    const tls = { ca: "ca", rejectUnauthorized: true as const };

    await authenticateRedis({ redisUrl: URL, redisOptions: { tls } }, create);

    expect(create).toHaveBeenCalledWith(
      URL,
      expect.objectContaining({ tls, lazyConnect: true, retryStrategy: expect.any(Function) })
    );
    expect(client.ping).toHaveBeenCalledTimes(1);
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it("stops startup when Redis refuses the client, without naming the URL", async () => {
    const client = fakeClient(new Error("NOAUTH Authentication required."));
    const create = jest.fn(() => client) as unknown as RedisClientFactory;

    const check = authenticateRedis({ redisUrl: URL }, create);

    await expect(check).rejects.toThrow(MedusaError);
    await expect(check).rejects.toThrow(/NOAUTH/);
    await expect(check).rejects.not.toThrow(/secret-password/);
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });
});
