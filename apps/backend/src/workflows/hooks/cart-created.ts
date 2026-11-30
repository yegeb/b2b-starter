import { createCartWorkflow } from "@medusajs/core-flows";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils";
import { StepResponse } from "@medusajs/framework/workflows-sdk";
import { COMPANY_MODULE } from "../../modules/company";
import { CartDTO, MedusaContainer } from "@medusajs/framework/types";

const isEmployeeOf = async (
  container: MedusaContainer,
  customerId: string,
  companyId: string
) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const {
    data: [customer],
  } = await query.graph({
    entity: "customer",
    fields: ["id", "employee.company_id"],
    filters: { id: customerId },
  });
  return customer?.employee?.company_id === companyId;
};

/**
 * Link a new cart to the company that its metadata names.
 *
 * The client sets `metadata.company_id`, so the hook links the company only
 * when the cart's customer is an employee of that company. A guest cart or a
 * cart of another company's customer that names the company is refused, and
 * the cart creation rolls back. Approvals, spending limits and notifications
 * read the company through this link.
 */
createCartWorkflow.hooks.cartCreated(
  async (
    { cart },
    { container }
  ): Promise<
    | StepResponse<undefined, null>
    | StepResponse<undefined, { cart_id: string; company_id: string }>
  > => {
    const cartInputdata = cart as CartDTO;
    const companyId = cartInputdata.metadata?.company_id;

    if (!companyId) {
      return new StepResponse(undefined, null);
    }

    const customerId = cartInputdata.customer_id;
    if (
      typeof companyId !== "string" ||
      !customerId ||
      !(await isEmployeeOf(container, customerId, companyId))
    ) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only an employee of the company can create a cart for it"
      );
    }

    const remoteLink = container.resolve(ContainerRegistrationKeys.LINK);
    await remoteLink.create({
      [COMPANY_MODULE]: {
        company_id: companyId,
      },
      [Modules.CART]: {
        cart_id: cartInputdata.id,
      },
    });

    return new StepResponse(undefined, {
      cart_id: cartInputdata.id,
      company_id: companyId,
    });
  },
  async (
    input: { cart_id: string; company_id: string } | null,
    { container }
  ) => {
    if (!input) {
      return;
    }

    const remoteLink = container.resolve(ContainerRegistrationKeys.LINK);

    await remoteLink.dismiss({
      [COMPANY_MODULE]: {
        company_id: input.company_id,
      },
      [Modules.CART]: {
        cart_id: input.cart_id,
      },
    });
  }
);
