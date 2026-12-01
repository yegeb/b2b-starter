import {
  PermanentSendError,
  SEND_KEY_WINDOW_MS,
  type DeliveryResult,
  type EmailAdapter,
  type OutgoingEmail,
} from "../src/notification/email.ts";

/**
 * Test adapters of the notification function (CMPE 48A task N3).
 *
 * `SimulatedProvider` keeps the idempotency rules of an e-mail provider in
 * memory: one key is accepted once inside its 24-hour window, and after the
 * window the same key delivers the message again. The capture transport
 * keeps its keys longer, so only this adapter shows a second delivery when
 * the handler sends with an old key without reconciling it first.
 *
 * `FaultyTransport` wraps another adapter and injects faults: a timeout
 * after the inner adapter accepted the message, a timeout before it, and a
 * refusal.
 */

/** The error of a send whose answer did not arrive. */
export class TransportTimeoutError extends Error {
  readonly code = "TRANSPORT_TIMEOUT";

  constructor() {
    super("the transport did not answer in time");
    this.name = "TransportTimeoutError";
  }
}

export type AdapterCall = { call: "send" | "lookup"; key: string };

type ProviderSend = { id: string; acceptedAt: number; to: string };

export class SimulatedProvider implements EmailAdapter {
  readonly transport = "simulated";
  readonly calls: AdapterCall[] = [];
  /** Every message that the provider delivered, in order. */
  readonly deliveries: { key: string; id: string; to: string }[] = [];
  /** The latest send of each key. A provider keeps these records longer than its keys. */
  private readonly sends = new Map<string, ProviderSend>();
  private readonly refused = new Set<string>();
  private now: () => number;
  private nextId = 1;

  constructor(now: () => number) {
    this.now = now;
  }

  /** The provider refuses every message to `address`, as for a bounce. */
  refuse(address: string) {
    this.refused.add(address);
  }

  async send(email: OutgoingEmail): Promise<DeliveryResult> {
    this.calls.push({ call: "send", key: email.deliveryKey });
    if (this.refused.has(email.to)) {
      throw new PermanentSendError("RECIPIENT_REJECTED", `the provider refused ${email.to}`);
    }
    const time = this.now();
    const earlier = this.sends.get(email.deliveryKey);
    if (earlier && time - earlier.acceptedAt < SEND_KEY_WINDOW_MS) {
      return { transport: this.transport, transportMessageId: earlier.id };
    }
    // A new key, or a key after its window: the provider delivers again.
    const send = { id: `sim_${this.nextId++}`, acceptedAt: time, to: email.to };
    this.sends.set(email.deliveryKey, send);
    this.deliveries.push({ key: email.deliveryKey, id: send.id, to: email.to });
    return { transport: this.transport, transportMessageId: send.id };
  }

  async lookup(email: OutgoingEmail): Promise<DeliveryResult | undefined> {
    this.calls.push({ call: "lookup", key: email.deliveryKey });
    const send = this.sends.get(email.deliveryKey);
    return send ? { transport: this.transport, transportMessageId: send.id } : undefined;
  }
}

export const Fault = {
  /** The inner adapter accepts the message, and its answer is lost. */
  TIMEOUT_AFTER_ACCEPTANCE: "timeout_after_acceptance",
  /** The answer is lost before the inner adapter gets the message. */
  TIMEOUT_BEFORE_ACCEPTANCE: "timeout_before_acceptance",
  /** The transport refuses the message. */
  REFUSE: "refuse",
} as const;

export type Fault = (typeof Fault)[keyof typeof Fault];

/** One fault for the next `times` sends of one event. */
export type FaultRule = { event_id: string; fault: Fault; times: number };

export class FaultyTransport implements EmailAdapter {
  readonly inner: EmailAdapter;
  readonly transport: string;
  readonly rules: FaultRule[];
  readonly calls: (AdapterCall & { event_id: string; fault?: Fault })[] = [];
  private readonly onCall?: (call: AdapterCall & { event_id: string; fault?: Fault }) => void;

  constructor(
    inner: EmailAdapter,
    rules: FaultRule[],
    onCall?: (call: AdapterCall & { event_id: string; fault?: Fault }) => void
  ) {
    this.inner = inner;
    this.transport = inner.transport;
    this.rules = rules.map((rule) => ({ ...rule }));
    this.onCall = onCall;
  }

  private record(call: AdapterCall & { event_id: string; fault?: Fault }) {
    this.calls.push(call);
    this.onCall?.(call);
  }

  async send(email: OutgoingEmail): Promise<DeliveryResult> {
    const rule = this.rules.find(
      (candidate) => candidate.event_id === email.references.event_id && candidate.times > 0
    );
    const base = { call: "send" as const, key: email.deliveryKey, event_id: email.references.event_id };
    if (!rule) {
      this.record(base);
      return this.inner.send(email);
    }
    rule.times -= 1;
    this.record({ ...base, fault: rule.fault });
    switch (rule.fault) {
      case Fault.TIMEOUT_AFTER_ACCEPTANCE:
        await this.inner.send(email);
        throw new TransportTimeoutError();
      case Fault.TIMEOUT_BEFORE_ACCEPTANCE:
        throw new TransportTimeoutError();
      case Fault.REFUSE:
        throw new PermanentSendError("RECIPIENT_REJECTED", "the transport refused the recipient");
    }
  }

  async lookup(email: OutgoingEmail): Promise<DeliveryResult | undefined> {
    this.record({ call: "lookup", key: email.deliveryKey, event_id: email.references.event_id });
    return this.inner.lookup(email);
  }
}
