import { IAuthModuleService } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";

/** The identity that the step changed and its metadata before the change. */
type SetAdminRoleCompensation = {
  providerIdentityId: string;
  previousUserMetadata: Record<string, unknown> | null;
};

export const setAdminRoleStep = createStep(
  "set-admin-role",
  async (input: { employeeId: string; customerId: string }, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY);

    const {
      data: [employee],
    } = await query.graph(
      {
        entity: "employee",
        fields: ["id", "is_admin", "customer.has_account"],
        filters: {
          id: input.employeeId,
        },
      },
      { throwIfKeyNotFound: true }
    );

    if (employee.customer?.has_account === false) {
      return new StepResponse<undefined, SetAdminRoleCompensation | null>(
        undefined,
        null
      );
    }

    const {
      data: [customer],
    } = await query.graph(
      {
        entity: "customer",
        fields: ["email"],
        filters: {
          id: input.customerId,
        },
      },
      { throwIfKeyNotFound: true }
    );

    if (!customer.email) {
      return new StepResponse<undefined, SetAdminRoleCompensation | null>(
        undefined,
        null
      );
    }

    const {
      data: [providerIdentity],
    } = await query.graph({
      entity: "provider_identity",
      fields: ["*"],
      filters: {
        provider: "emailpass",
        entity_id: customer.email,
      },
    });

    const authModuleService = container.resolve<IAuthModuleService>(
      Modules.AUTH
    );

    if (!providerIdentity) {
      return new StepResponse<undefined, SetAdminRoleCompensation | null>(
        undefined,
        null
      );
    }

    await authModuleService.updateProviderIdentities([
      {
        id: providerIdentity.id,
        user_metadata: {
          role: "company_admin",
        },
      },
    ]);

    return new StepResponse<undefined, SetAdminRoleCompensation | null>(
      undefined,
      {
        providerIdentityId: providerIdentity.id,
        previousUserMetadata:
          (providerIdentity.user_metadata as Record<string, unknown> | null) ??
          null,
      }
    );
  },
  async (
    compensation: SetAdminRoleCompensation | null | undefined,
    { container }
  ) => {
    // The engine also runs this compensation after the step's own invoke
    // fails, and passes no input then. A run that changed no identity passes
    // null.
    if (!compensation) {
      return;
    }

    const authModuleService = container.resolve<IAuthModuleService>(
      Modules.AUTH
    );

    await authModuleService.updateProviderIdentities([
      {
        id: compensation.providerIdentityId,
        // The DTO type omits null, but null clears metadata that was empty.
        user_metadata: compensation.previousUserMetadata as Record<
          string,
          unknown
        >,
      },
    ]);
  }
);
