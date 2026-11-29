import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { APPROVAL_MODULE } from "../../../src/modules/approval";
import { ApprovalStatusType, IApprovalModuleService } from "../../../src/types";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";

jest.setTimeout(120_000);

const passwords = generateDemoPasswords();

const describeResponse = (response: { status: number; data: any }) =>
  `${response.status} ${response.data.message ?? ""}`.trim();

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let store: DemoStore;

    beforeAll(async () => {
      store = await seedDemoStore(api, getContainer(), passwords);
    });

    const pendingApprovals = async (cartId: string) =>
      (
        await getContainer()
          .resolve<IApprovalModuleService>(APPROVAL_MODULE)
          .listApprovals({ cart_id: cartId })
      ).filter((approval) => approval.status === ApprovalStatusType.PENDING);

    it("keeps every approval when a repeated request for a pending cart is refused", async () => {
      const buyer = await store.token("buyer_a");
      const other = await store.createCart("buyer_a", buyer);
      const cart = await store.createCart("buyer_a", buyer);
      await api.post(
        `/store/carts/${other.id}/approvals`,
        {},
        store.headers(buyer)
      );
      await api.post(
        `/store/carts/${cart.id}/approvals`,
        {},
        store.headers(buyer)
      );

      const repeated = await api
        .post(`/store/carts/${cart.id}/approvals`, {}, store.headers(buyer))
        .catch((error) => error.response);

      expect(describeResponse(repeated)).toBe(
        "400 Cart already has a pending approval"
      );
      expect(await pendingApprovals(cart.id)).toHaveLength(1);
      expect(await pendingApprovals(other.id)).toHaveLength(1);
    });

    it("creates one pending approval when a buyer sends concurrent requests for one cart", async () => {
      const buyer = await store.token("buyer_a");
      const cart = await store.createCart("buyer_a", buyer);

      const responses = await Promise.all(
        [1, 2, 3].map(() =>
          api
            .post(`/store/carts/${cart.id}/approvals`, {}, store.headers(buyer))
            .catch((error) => error.response)
        )
      );

      expect(responses.map(describeResponse).sort()).toEqual([
        "200",
        "400 Cart already has a pending approval",
        "400 Cart already has a pending approval",
      ]);
      expect(await pendingApprovals(cart.id)).toHaveLength(1);
    });
  },
});
