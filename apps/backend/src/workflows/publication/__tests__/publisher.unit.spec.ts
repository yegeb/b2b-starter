import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  classifyPublishError,
  ClaimedPublicationIntent,
  DEFAULT_RETRY_POLICY,
  describePublishError,
  failureReason,
  MAX_FAILURE_REASON_LENGTH,
  PublicationIntentStore,
  PublicationPublisher,
  PublicationTransport,
  publicationMessage,
  PubSubTransport,
  quoteDocumentRequestedIntent,
  redactFailureText,
  retryDelayCeilingMs,
  retryDelayMs,
  TRANSIENT_GRPC_CODES,
} from "../../../modules/publication";
import { EVENT_FIXTURES_DIR, quoteFixtureSnapshot } from "./event-fixtures";
import { orderPlacedIntent } from "./notification-fixtures";

const silentLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const claimed = (orderId: string, attempts = 1): ClaimedPublicationIntent => {
  const intent = orderPlacedIntent({
    id: orderId,
    cart_id: `cart_${orderId}`,
    created_at: new Date("2026-11-29T10:00:00.000Z"),
  });
  return {
    id: `pubint_${orderId}`,
    event_id: intent.event_id,
    topic: intent.topic,
    kind: intent.kind,
    envelope: intent.envelope,
    attempts,
    claimed_by: "unit",
    claim_expires_at: new Date(Date.now() + 60_000),
  };
};

/** A store that hands out the given batches, one per claim. */
const storeWith = (...batches: ClaimedPublicationIntent[][]) => {
  const queue = [...batches];
  return {
    claimPublicationIntents: jest.fn(async () => queue.shift() ?? []),
    markPublicationIntentPublished: jest.fn(async (): Promise<boolean> => true),
    schedulePublicationIntentRetry: jest.fn(async (): Promise<boolean> => true),
    failPublicationIntent: jest.fn(
      async (
        _id: string,
        _input: { owner: string; reason: string }
      ): Promise<boolean> => true
    ),
  } satisfies PublicationIntentStore;
};

const options = {
  owner: "unit",
  batchSize: 2,
  leaseMs: 60_000,
  pollIntervalMs: 10,
  retry: { initialDelayMs: 100, multiplier: 2, maxDelayMs: 300 },
  maxAttempts: 3,
};

describe("retry backoff", () => {
  it("doubles the ceiling from 1 s up to the 60 s bound", () => {
    expect(
      Array.from({ length: 9 }, (_, index) => retryDelayCeilingMs(index + 1))
    ).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ]);
  });

  it("keeps each delay between half the ceiling and the ceiling", () => {
    for (let attempts = 1; attempts <= 12; attempts++) {
      const ceiling = retryDelayCeilingMs(attempts);
      for (const random of [0, 0.25, 0.5, 0.999999, 1, -1, 2]) {
        const delay = retryDelayMs(
          attempts,
          DEFAULT_RETRY_POLICY,
          () => random
        );
        expect(delay).toBeGreaterThanOrEqual(ceiling / 2);
        expect(delay).toBeLessThanOrEqual(ceiling);
        expect(delay).toBeLessThanOrEqual(DEFAULT_RETRY_POLICY.maxDelayMs);
      }
    }
  });
});

describe("publish error classes", () => {
  it.each([
    [1, "CANCELLED"],
    [2, "UNKNOWN"],
    [4, "DEADLINE_EXCEEDED"],
    [8, "RESOURCE_EXHAUSTED"],
    [10, "ABORTED"],
    [13, "INTERNAL"],
    [14, "UNAVAILABLE"],
  ])("treats gRPC code %i as the transient %s", (code, name) => {
    expect(classifyPublishError({ code })).toEqual({
      code: name,
      category: "transient",
    });
  });

  it("treats every code that the client retries for Publish as transient (#140)", () => {
    // The retry codes of the Publish method in the client that the
    // transport uses, resolved from the client's own location.
    const configPath = require.resolve(
      "@google-cloud/pubsub-api/build/src/v1/publisher_client_config.json",
      { paths: [dirname(require.resolve("@google-cloud/pubsub"))] }
    );
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const publisher = config.interfaces["google.pubsub.v1.Publisher"];
    const retried: string[] =
      publisher.retry_codes[publisher.methods.Publish.retry_codes_name];
    expect(retried.length).toBeGreaterThan(0);
    expect(Object.values(TRANSIENT_GRPC_CODES).sort()).toEqual(
      [...retried].sort()
    );
  });

  it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN"])(
    "treats the network error %s as transient",
    (code) => {
      expect(classifyPublishError({ code })).toEqual({
        code,
        category: "transient",
      });
    }
  );

  it.each([
    [3, "INVALID_ARGUMENT"],
    [5, "NOT_FOUND"],
    [7, "PERMISSION_DENIED"],
    [9, "FAILED_PRECONDITION"],
    [16, "UNAUTHENTICATED"],
  ])("treats gRPC code %i as the permanent %s", (code, name) => {
    expect(classifyPublishError({ code })).toEqual({
      code: name,
      category: "permanent",
    });
  });

  it.each([
    [{ code: 0 }, "OK"],
    [{ code: 99 }, "GRPC_99"],
    [{ code: "ENOENT" }, "ENOENT"],
    [{ code: "a@b.example: no" }, "UNKNOWN"],
    [new Error("plain"), "UNKNOWN"],
    [undefined, "UNKNOWN"],
  ])("leaves %j unclassified as %s", (error, code) => {
    expect(classifyPublishError(error)).toEqual({
      code,
      category: "unclassified",
    });
  });

  it("stores the code and the redacted first line of the message only", () => {
    const error = Object.assign(new Error("14 UNAVAILABLE: no\nstack"), {
      code: 14,
    });
    expect(describePublishError(error)).toBe("UNAVAILABLE: 14 UNAVAILABLE: no");
    expect(describePublishError(new Error("x".repeat(900)))).toHaveLength(
      MAX_FAILURE_REASON_LENGTH
    );
    expect(
      describePublishError(
        Object.assign(
          new Error(
            "7 PERMISSION_DENIED: buyer@example.com at https://user:pw@pubsub.example/v1?sig=abc token=s3cr3t"
          ),
          { code: 7 }
        )
      )
    ).toBe(
      "PERMISSION_DENIED: 7 PERMISSION_DENIED: <email> at <url> token=<redacted>"
    );
  });
});

describe("failure reason redaction", () => {
  const cases: { input: string; expected: string }[] = JSON.parse(
    readFileSync(
      join(EVENT_FIXTURES_DIR, "redaction-cases.json"),
      "utf8"
    )
  ).cases;

  it.each(cases)("redacts $input", ({ input, expected }) => {
    expect(redactFailureText(input)).toBe(expected);
  });

  it("prefixes the code and bounds the length", () => {
    expect(failureReason("NOT_FOUND", "topic missing\nsecond line")).toBe(
      "NOT_FOUND: topic missing"
    );
    expect(failureReason("X", "y".repeat(1_000))).toHaveLength(
      MAX_FAILURE_REASON_LENGTH
    );
  });
});

describe("publication message", () => {
  it("sends the envelope as JSON data with the event ID as an attribute", () => {
    const intent = orderPlacedIntent({
      id: "order_1",
      cart_id: "cart_1",
      created_at: "2026-11-29T10:00:00.000Z",
    });
    const message = publicationMessage(intent);
    expect(message.topic).toBe("notifications");
    expect(JSON.parse(message.data.toString("utf8"))).toEqual(intent.envelope);
    expect(message.attributes).toEqual({
      event_id: "order-order_1-placed-to-cus_synthetic01",
      kind: "order.placed",
      version: "1",
    });
  });

  it("routes a quote document request to the quote-documents topic", () => {
    const intent = quoteDocumentRequestedIntent({
      quote_id: "quo_1",
      revision: 2,
      snapshot: quoteFixtureSnapshot(),
      sent_at: "2026-11-29T10:00:00.000Z",
    });
    expect(publicationMessage(intent)).toEqual(
      expect.objectContaining({
        topic: "quote-documents",
        attributes: {
          event_id: "quote-quo_1-sent-r2",
          kind: "quote.document.requested",
          version: "1",
        },
      })
    );
  });
});

describe("PublicationPublisher", () => {
  beforeEach(() => jest.clearAllMocks());

  it("marks a row only after the topic acknowledges the message", async () => {
    const row = claimed("order_ack");
    const store = storeWith([row]);
    const ack = deferred<string>();
    const transport: PublicationTransport = {
      publish: jest.fn(() => ack.promise),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );

    const cycle = publisher.publishOnce();
    await new Promise((resolve) => setImmediate(resolve));
    expect(transport.publish).toHaveBeenCalledWith(publicationMessage(row));
    expect(store.markPublicationIntentPublished).not.toHaveBeenCalled();

    ack.resolve("message-1");
    await expect(cycle).resolves.toEqual({
      claimed: 1,
      published: 1,
      retried: 0,
      failed: 0,
      unscheduled: 0,
      unmarked: 0,
    });
    expect(store.markPublicationIntentPublished).toHaveBeenCalledWith(
      row.id,
      "message-1"
    );
    expect(store.schedulePublicationIntentRetry).not.toHaveBeenCalled();
    expect(store.claimPublicationIntents).toHaveBeenCalledWith({
      owner: "unit",
      limit: 2,
      leaseMs: 60_000,
    });
  });

  it("stores a bounded retry time after a failed publish and never marks it", async () => {
    const rows = [claimed("order_r1", 1), claimed("order_r3", 3)];
    const store = storeWith(rows);
    const transport: PublicationTransport = {
      publish: jest.fn(async () => {
        throw Object.assign(new Error("14 UNAVAILABLE: down"), { code: 14 });
      }),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      { ...options, maxAttempts: 5, random: () => 0.5 }
    );

    await expect(publisher.publishOnce()).resolves.toEqual(
      expect.objectContaining({ claimed: 2, retried: 2, published: 0 })
    );
    expect(store.markPublicationIntentPublished).not.toHaveBeenCalled();
    // Ceilings 100 ms and min(400, 300) ms with a jitter of one half.
    expect(store.schedulePublicationIntentRetry.mock.calls).toEqual([
      [
        rows[0].id,
        {
          owner: "unit",
          delayMs: 75,
          error: "UNAVAILABLE: 14 UNAVAILABLE: down",
        },
      ],
      [
        rows[1].id,
        {
          owner: "unit",
          delayMs: 225,
          error: "UNAVAILABLE: 14 UNAVAILABLE: down",
        },
      ],
    ]);
  });

  it("counts a failed publish whose retry time was not stored as unscheduled", async () => {
    const lost = claimed("order_lost");
    const broken = claimed("order_broken");
    const store = storeWith([lost, broken]);
    store.schedulePublicationIntentRetry
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("connection lost"));
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const transport: PublicationTransport = {
      publish: jest.fn(async () => {
        throw Object.assign(new Error("14 UNAVAILABLE: down"), { code: 14 });
      }),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger },
      options
    );

    await expect(publisher.publishOnce()).resolves.toEqual({
      claimed: 2,
      published: 0,
      retried: 0,
      failed: 0,
      unscheduled: 2,
      unmarked: 0,
    });
    const logged = [...logger.warn.mock.calls, ...logger.error.mock.calls]
      .map(([message]) => message)
      .join("\n");
    expect(logged).not.toContain("retry_in_ms");
  });

  it("leaves the claim of an acknowledged row whose mark fails", async () => {
    const row = claimed("order_unmarked");
    const store = storeWith([row]);
    store.markPublicationIntentPublished.mockRejectedValueOnce(
      new Error("connection lost")
    );
    const transport: PublicationTransport = {
      publish: jest.fn(async () => "message-2"),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );
    await expect(publisher.publishOnce()).resolves.toEqual(
      expect.objectContaining({ claimed: 1, unmarked: 1 })
    );
    expect(store.schedulePublicationIntentRetry).not.toHaveBeenCalled();
  });

  it("drains full batches and stops after a partial batch", async () => {
    const store = storeWith(
      [claimed("order_a"), claimed("order_b")],
      [claimed("order_c")]
    );
    const transport: PublicationTransport = {
      publish: jest.fn(async () => "id"),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );
    await expect(publisher.drain()).resolves.toEqual({
      claimed: 3,
      published: 3,
      retried: 0,
      failed: 0,
      unscheduled: 0,
      unmarked: 0,
    });
    expect(store.claimPublicationIntents).toHaveBeenCalledTimes(2);
  });

  it("publishes at start, never overlaps cycles and waits for the running cycle on stop", async () => {
    const row = claimed("order_start");
    const store = storeWith([row]);
    const ack = deferred<string>();
    const transport: PublicationTransport = {
      publish: jest.fn(() => ack.promise),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );

    publisher.start();
    publisher.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The first cycle waits for the acknowledgement, so no second claim runs.
    expect(store.claimPublicationIntents).toHaveBeenCalledTimes(1);
    expect(transport.publish).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = publisher.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    ack.resolve("message-3");
    await stopping;
    expect(store.markPublicationIntentPublished).toHaveBeenCalledWith(
      row.id,
      "message-3"
    );

    const claims = store.claimPublicationIntents.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.claimPublicationIntents).toHaveBeenCalledTimes(claims);
    expect(publisher.isStarted).toBe(false);
  });

  it("ends a long backlog drain after the current batch when it stops", async () => {
    let claims = 0;
    const store = storeWith();
    store.claimPublicationIntents.mockImplementation(async () => {
      claims += 1;
      return [claimed(`order_b${claims}a`), claimed(`order_b${claims}b`)];
    });
    const transport: PublicationTransport = {
      publish: jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return "id";
      }),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );
    publisher.start();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await publisher.stop();
    const atStop = claims;
    expect(atStop).toBeGreaterThan(1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(claims).toBe(atStop);
  });

  it("never runs two cycles at once after a quick stop and start", async () => {
    let active = 0;
    let most = 0;
    const store = storeWith();
    store.claimPublicationIntents.mockImplementation(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return [];
    });
    const transport: PublicationTransport = {
      publish: jest.fn(async () => "id"),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );
    publisher.start();
    const stopping = publisher.stop();
    publisher.start();
    await stopping;
    await new Promise((resolve) => setTimeout(resolve, 80));
    await publisher.stop();
    expect(most).toBe(1);
    expect(store.claimPublicationIntents.mock.calls.length).toBeGreaterThan(1);
  });

  it("keeps polling after a failed claim", async () => {
    const store = storeWith();
    store.claimPublicationIntents.mockRejectedValueOnce(new Error("db down"));
    const transport: PublicationTransport = {
      publish: jest.fn(async () => "id"),
      close: jest.fn(async () => undefined),
    };
    const publisher = new PublicationPublisher(
      { store, transport, logger: silentLogger },
      options
    );
    publisher.start();
    try {
      // Wait for a second claim instead of a fixed time, so a slow host
      // does not fail the test. The deadline keeps a real stall visible.
      const deadline = Date.now() + 5_000;
      while (
        store.claimPublicationIntents.mock.calls.length < 2 &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(
        store.claimPublicationIntents.mock.calls.length
      ).toBeGreaterThanOrEqual(2);
      expect(silentLogger.error).toHaveBeenCalledWith(
        expect.stringContaining("Publication claim cycle failed"),
        expect.any(Error)
      );
    } finally {
      await publisher.stop();
    }
  });

  it.each(["batchSize", "leaseMs", "pollIntervalMs", "maxAttempts"] as const)(
    "rejects a %s that is not a positive integer",
    (name) => {
      expect(
        () =>
          new PublicationPublisher(
            {
              store: storeWith(),
              transport: { publish: jest.fn(), close: jest.fn() },
              logger: silentLogger,
            },
            { ...options, [name]: 0 }
          )
      ).toThrow(`${name} must be a positive integer`);
    }
  );
});

describe("PublicationPublisher terminal failures (E4)", () => {
  beforeEach(() => jest.clearAllMocks());

  const rejecting = (error: unknown): PublicationTransport => ({
    publish: jest.fn(async () => {
      throw error;
    }),
    close: jest.fn(async () => undefined),
  });
  const grpcError = (code: number, message: string) =>
    Object.assign(new Error(message), { code });
  const publisherFor = (
    store: ReturnType<typeof storeWith>,
    transport: PublicationTransport,
    logger = silentLogger
  ) =>
    new PublicationPublisher(
      { store, transport, logger },
      { ...options, random: () => 0.5 }
    );

  it.each([
    [3, "INVALID_ARGUMENT"],
    [5, "NOT_FOUND"],
    [7, "PERMISSION_DENIED"],
  ])(
    "fails a row on its first attempt after the permanent gRPC code %i",
    async (code, name) => {
      const row = claimed(`order_perm${code}`, 1);
      const store = storeWith([row]);
      const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
      const transport = rejecting(
        grpcError(code, `${code} ${name}: rejected for buyer@example.com`)
      );
      await expect(
        publisherFor(store, transport, logger).publishOnce()
      ).resolves.toEqual(
        expect.objectContaining({ claimed: 1, failed: 1, retried: 0 })
      );
      expect(store.schedulePublicationIntentRetry).not.toHaveBeenCalled();
      expect(store.failPublicationIntent).toHaveBeenCalledWith(row.id, {
        owner: "unit",
        reason: `${name}: ${code} ${name}: rejected for <email>`,
      });
      const logged = logger.error.mock.calls.map(([line]) => line).join("\n");
      expect(logged).toContain("Publication failed terminally");
      expect(logged).toContain(`event_id=${row.event_id}`);
      expect(logged).toContain(`code=${name}`);
      expect(logged).not.toContain("buyer@example.com");
    }
  );

  it("retries a transient error until the attempt budget and then fails the row", async () => {
    const error = grpcError(14, "14 UNAVAILABLE: down");
    const attempts = [1, 2, 3].map((attempt) =>
      claimed("order_budget", attempt)
    );
    const store = storeWith(...attempts.map((row) => [row]));
    const publisher = publisherFor(store, rejecting(error));

    for (const expected of [
      { retried: 1, failed: 0 },
      { retried: 1, failed: 0 },
      { retried: 0, failed: 1 },
    ]) {
      await expect(publisher.publishOnce()).resolves.toEqual(
        expect.objectContaining({ claimed: 1, ...expected })
      );
    }
    expect(store.schedulePublicationIntentRetry).toHaveBeenCalledTimes(2);
    expect(store.failPublicationIntent).toHaveBeenCalledTimes(1);
    expect(store.failPublicationIntent).toHaveBeenCalledWith(attempts[2].id, {
      owner: "unit",
      reason:
        "ATTEMPTS_EXHAUSTED: attempt 3 of 3 failed with UNAVAILABLE: 14 UNAVAILABLE: down",
    });
  });

  it("retries an unclassified error within the budget, also after expired leases", async () => {
    const store = storeWith(
      [claimed("order_unclassified", 1)],
      // Two leases ended without a result, so the claim is attempt 5.
      [claimed("order_unclassified", 5)]
    );
    const publisher = publisherFor(store, rejecting(new Error("socket hang up")));
    await expect(publisher.publishOnce()).resolves.toEqual(
      expect.objectContaining({ retried: 1, failed: 0 })
    );
    await expect(publisher.publishOnce()).resolves.toEqual(
      expect.objectContaining({ retried: 0, failed: 1 })
    );
    expect(store.failPublicationIntent.mock.calls[0][1].reason).toBe(
      "ATTEMPTS_EXHAUSTED: attempt 5 of 3 failed with UNKNOWN: socket hang up"
    );
  });

  it("fails an invalid row before any publish and keeps publishing the valid rows", async () => {
    const valid = claimed("order_valid");
    const wrongVersion = {
      ...claimed("order_v2"),
      envelope: { ...claimed("order_v2").envelope, version: 2 },
    } as unknown as ClaimedPublicationIntent;
    const oversized = {
      ...claimed("order_big"),
      envelope: {
        ...claimed("order_big").envelope,
        padding: "€".repeat(43_691),
      },
    } as unknown as ClaimedPublicationIntent;
    const empty = {
      ...claimed("order_null"),
      envelope: null,
    } as unknown as ClaimedPublicationIntent;
    const store = storeWith([wrongVersion, valid, oversized, empty]);
    const transport: PublicationTransport = {
      publish: jest.fn(async () => "message-valid"),
      close: jest.fn(async () => undefined),
    };
    await expect(publisherFor(store, transport).publishOnce()).resolves.toEqual(
      {
        claimed: 4,
        published: 1,
        retried: 0,
        failed: 3,
        unscheduled: 0,
        unmarked: 0,
      }
    );
    expect(transport.publish).toHaveBeenCalledTimes(1);
    expect(transport.publish).toHaveBeenCalledWith(publicationMessage(valid));
    expect(store.markPublicationIntentPublished).toHaveBeenCalledWith(
      valid.id,
      "message-valid"
    );
    const reasons = Object.fromEntries(
      store.failPublicationIntent.mock.calls.map(([id, input]) => [
        id,
        input.reason,
      ])
    );
    expect(reasons).toEqual({
      [wrongVersion.id]:
        "UNSUPPORTED_VERSION: the envelope version is 2. This publisher sends version 1.",
      [oversized.id]: expect.stringMatching(
        /^MESSAGE_TOO_LARGE: the message data is \d+ bytes\. The limit is 131072 bytes\.$/
      ),
      [empty.id]: "INVALID_ENVELOPE: the envelope is not a JSON object",
    });
  });

  it("counts a terminal status that was not stored as unscheduled", async () => {
    const lost = claimed("order_fail_lost");
    const broken = claimed("order_fail_broken");
    const store = storeWith([lost, broken]);
    store.failPublicationIntent
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("connection lost"));
    await expect(
      publisherFor(store, rejecting(grpcError(3, "3 INVALID_ARGUMENT"))).publishOnce()
    ).resolves.toEqual(
      expect.objectContaining({ claimed: 2, failed: 0, unscheduled: 2 })
    );
    expect(store.schedulePublicationIntentRetry).not.toHaveBeenCalled();
  });

  it("keeps the other rows going when one row throws unexpectedly", async () => {
    const valid = claimed("order_ok");
    const throwing = {
      ...claimed("order_throws"),
      envelope: {
        toJSON() {
          throw new Error("cannot serialize");
        },
      },
    } as unknown as ClaimedPublicationIntent;
    const store = storeWith([throwing, valid]);
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const transport: PublicationTransport = {
      publish: jest.fn(async () => "message-ok"),
      close: jest.fn(async () => undefined),
    };
    await expect(
      publisherFor(store, transport, logger).publishOnce()
    ).resolves.toEqual(
      expect.objectContaining({ claimed: 2, published: 1, unscheduled: 1 })
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(
        `Publication settle failed event_id=${throwing.event_id}`
      ),
      expect.any(Error)
    );
  });
});

describe("PubSubTransport", () => {
  const isolatedEnv = [
    "PUBSUB_EMULATOR_HOST",
    "GCE_METADATA_HOST",
    "GCE_METADATA_IP",
    "METADATA_SERVER_DETECTION",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "HOME",
  ] as const;
  const previousEnv = Object.fromEntries(
    isolatedEnv.map((name) => [name, process.env[name]])
  );
  let metadataServer: Server;
  let metadataRequests: string[];
  let emptyHome: string;

  beforeEach(async () => {
    metadataRequests = [];
    metadataServer = createServer((request, response) => {
      metadataRequests.push(request.url ?? "");
      response.writeHead(404, { "Metadata-Flavor": "Google" });
      response.end();
    });
    await new Promise<void>((resolve) =>
      metadataServer.listen(0, "127.0.0.1", resolve)
    );
    const { port } = metadataServer.address() as AddressInfo;
    emptyHome = await mkdtemp(join(tmpdir(), "pubsub-transport-"));
    for (const name of isolatedEnv) delete process.env[name];
    process.env.GCE_METADATA_HOST = `127.0.0.1:${port}`;
    process.env.HOME = emptyHome;
  });

  afterEach(async () => {
    for (const name of isolatedEnv) {
      const value = previousEnv[name];
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    await new Promise((resolve) => metadataServer.close(resolve));
    await rm(emptyHome, { recursive: true, force: true });
  });

  const client = (transport: PubSubTransport) =>
    (
      transport as unknown as {
        client: {
          isEmulator: boolean;
          auth: { getUniverseDomain(): Promise<string> };
        };
      }
    ).client;
  const options = {
    projectId: "b2b-local-test",
    topicNames: {
      notifications: "notifications",
      "quote-documents": "quote-documents",
    },
    publishTimeoutMs: 1_000,
  };

  it("uses the emulator without a metadata server request when the emulator host is set", async () => {
    process.env.PUBSUB_EMULATOR_HOST = "127.0.0.1:8085";
    const transport = new PubSubTransport(options);
    try {
      expect(client(transport).isEmulator).toBe(true);
      // The default universe domain of Google APIs.
      await expect(client(transport).auth.getUniverseDomain()).resolves.toBe(
        "googleapis.com"
      );
      expect(metadataRequests).toEqual([]);
    } finally {
      await transport.close();
    }
  });

  it("leaves credentials to Application Default Credentials without an emulator", async () => {
    const transport = new PubSubTransport(options);
    try {
      expect(client(transport).isEmulator).toBe(false);
      await client(transport).auth.getUniverseDomain();
      expect(metadataRequests.length).toBeGreaterThan(0);
    } finally {
      await transport.close();
    }
  });
});
