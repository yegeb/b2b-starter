import {
  companyAdminRecipients,
  orderPlacedStageInputs,
  OrderRoutingDetail,
} from "../notification-recipients";

describe("company admin recipients (N1)", () => {
  it("keeps each customer and each address once, ordered by customer ID", () => {
    expect(
      companyAdminRecipients([
        { customer: { id: "cus_c", email: "c@example.test" } },
        { customer: { id: "cus_a", email: "Shared@Example.test" } },
        // A second employee record of one customer.
        { customer: { id: "cus_a", email: "Shared@Example.test" } },
        // Another customer with the same address, in another case.
        { customer: { id: "cus_b", email: "shared@EXAMPLE.test" } },
      ])
    ).toEqual([
      { id: "cus_a", email: "Shared@Example.test" },
      { id: "cus_c", email: "c@example.test" },
    ]);
  });

  it("skips an admin without a customer or a deliverable address", () => {
    expect(
      companyAdminRecipients([
        { customer: null },
        {},
        { customer: { id: "cus_a", email: null } },
        { customer: { id: "cus_b", email: "" } },
        { customer: { id: "cus_c", email: "not an address" } },
        { customer: { id: "cus_d", email: "admin@localhost" } },
        { customer: { id: null, email: "admin@example.test" } },
      ])
    ).toEqual([]);
  });
});

describe("order buyer recipient (N1)", () => {
  const order = {
    id: "order_1",
    cart_id: "cart_1",
    created_at: "2026-11-30T09:00:00.000Z",
    display_id: 7,
    currency_code: "eur",
    total: 118,
    items: [{ quantity: 1 }, { quantity: 2 }],
  };

  it("addresses the order's customer at the committed address", () => {
    const [intent] = orderPlacedStageInputs({
      ...order,
      customer_id: "cus_buyer",
      email: "buyer@example.test",
    });
    expect(intent).toEqual(
      expect.objectContaining({
        event_id: "order-order_1-placed-to-cus_buyer",
        envelope: expect.objectContaining({
          recipient: {
            id: "cus_buyer",
            role: "buyer",
            email: "buyer@example.test",
          },
          content: {
            order_display_id: 7,
            item_count: 3,
            total: "118",
            currency_code: "eur",
          },
        }),
      })
    );
  });

  it.each([
    [{ customer_id: null, email: "buyer@example.test" }, OrderRoutingDetail.NO_CUSTOMER],
    [{ customer_id: "cus_buyer", email: null }, OrderRoutingDetail.NO_EMAIL],
    [{ customer_id: "cus_buyer", email: "buyer" }, OrderRoutingDetail.NO_EMAIL],
  ])("records a routing failure for %j", (buyer, detail) => {
    expect(orderPlacedStageInputs({ ...order, ...buyer })).toEqual([
      expect.objectContaining({
        event_id: "order-order_1-placed",
        unrouted_reason: `NO_RECIPIENT: ${detail}`,
      }),
    ]);
  });

  it("keeps the decimal total of a fractional amount", () => {
    const [intent] = orderPlacedStageInputs({
      ...order,
      total: 59.5,
      customer_id: "cus_buyer",
      email: "buyer@example.test",
    });
    expect((intent.envelope as { content: { total: string } }).content.total).toBe(
      "59.5"
    );
  });
});
