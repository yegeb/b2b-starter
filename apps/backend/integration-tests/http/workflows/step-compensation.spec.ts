import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import type { MedusaContainer } from "@medusajs/framework/types";
import { APPROVAL_MODULE } from "../../../src/modules/approval";
import { COMPANY_MODULE } from "../../../src/modules/company";
import { QUOTE_MODULE } from "../../../src/modules/quote";
import { ApprovalStatusType, IApprovalModuleService } from "../../../src/types";
import {
  createApprovalStep,
  deleteApprovalSettingsStep,
  deleteApprovalsStep,
  updateApprovalSettingsStep,
  updateApprovalStatusStep,
  updateApprovalStep,
} from "../../../src/workflows/approval/steps";
import { addCompanyToCustomerGroupWorkflow } from "../../../src/workflows/company/workflows/add-company-to-customer-group";
import {
  addCompanyEmployeesToCustomerGroupStep,
  deleteCompaniesStep,
  removeCompanyEmployeesFromCustomerGroupStep,
  updateCompaniesStep,
} from "../../../src/workflows/company/steps";
import { addEmployeeToCustomerGroupStep } from "../../../src/workflows/employee/steps/add-employee-to-customer-group";
import {
  createEmployeesStep,
  deleteEmployeesStep,
  linkEmployeeToCustomerStep,
  removeAdminRoleStep,
  setAdminRoleStep,
  updateEmployeesStep,
} from "../../../src/workflows/employee/steps";
import { createQuoteMessageStep } from "../../../src/workflows/quote/steps/create-quote-message";
import { createQuotesStep } from "../../../src/workflows/quote/steps/create-quotes";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";

jest.setTimeout(180_000);

/**
 * The workflow engine also compensates a step whose own invoke failed, and it
 * passes no compensation input then. Each case makes one custom step fail and
 * checks that the run ends reverted, so every compensation completed, and that
 * no stored record changed. A compensation that throws leaves the run
 * `failed` and reports no error. The set-admin-role case also fails a later
 * step, so the step's own compensation input is used.
 */

const passwords = generateDemoPasswords();
const INJECTED = "Injected step failure";

type Sentinels = {
  store: DemoStore;
  pendingApprovalId: string;
  pendingCartId: string;
  /** A company A cart without approvals. */
  freeCartId: string;
  quoteId: string;
};

type Case = {
  name: string;
  step: (input: any) => any;
  /** The service whose method fails once, and the method. */
  fail: (container: MedusaContainer) => [object, string];
  input: (sentinels: Sentinels) => unknown;
  /** Set when a later step fails instead of the step itself. */
  failLater?: boolean;
};

const approvalService = (container: MedusaContainer) =>
  container.resolve<IApprovalModuleService>(APPROVAL_MODULE);
const companyService = (container: MedusaContainer) =>
  container.resolve<any>(COMPANY_MODULE);
const quoteService = (container: MedusaContainer) =>
  container.resolve<any>(QUOTE_MODULE);
const customerService = (container: MedusaContainer) =>
  container.resolve<any>(Modules.CUSTOMER);
const authService = (container: MedusaContainer) =>
  container.resolve<any>(Modules.AUTH);

const CASES: Case[] = [
  {
    name: "create-approval",
    step: createApprovalStep,
    fail: (c) => [approvalService(c), "createApprovals"],
    input: (s) => ({
      cart_id: s.freeCartId,
      created_by: s.store.fixtures.employees.buyer_a.customer_id,
      status: ApprovalStatusType.PENDING,
    }),
  },
  {
    name: "delete-approvals",
    step: deleteApprovalsStep,
    fail: (c) => [approvalService(c), "softDeleteApprovals"],
    input: (s) => [s.pendingApprovalId],
  },
  {
    name: "delete-approval-settings",
    step: deleteApprovalSettingsStep,
    fail: (c) => [approvalService(c), "deleteApprovalSettings"],
    input: (s) => ({
      ids: [s.store.fixtures.companies.company_a.approval_settings_id],
    }),
  },
  {
    name: "update-approval-settings",
    step: updateApprovalSettingsStep,
    fail: (c) => [approvalService(c), "updateApprovalSettings"],
    input: (s) => ({
      id: s.store.fixtures.companies.company_a.approval_settings_id,
      requires_sales_manager_approval: true,
    }),
  },
  {
    name: "update-approval-status",
    step: updateApprovalStatusStep,
    fail: (c) => [approvalService(c), "updateApprovalStatuses"],
    input: (s) => ({
      id: s.pendingApprovalId,
      cart_id: s.pendingCartId,
      status: ApprovalStatusType.REJECTED,
    }),
  },
  {
    name: "update-approval",
    step: updateApprovalStep,
    fail: (c) => [approvalService(c), "updateApprovals"],
    input: (s) => ({
      id: s.pendingApprovalId,
      status: ApprovalStatusType.APPROVED,
      handled_by: s.store.fixtures.employees.approver_a.customer_id,
    }),
  },
  {
    name: "add-company-employees-to-customer-group",
    step: addCompanyEmployeesToCustomerGroupStep,
    fail: (c) => [customerService(c), "addCustomerToGroup"],
    input: (s) => ({ company_id: s.store.fixtures.companies.company_a.id }),
  },
  {
    name: "delete-companies",
    step: deleteCompaniesStep,
    fail: (c) => [companyService(c), "softDeleteCompanies"],
    input: (s) => [s.store.fixtures.companies.company_b.id],
  },
  {
    name: "remove-company-employees-from-customer-group",
    step: removeCompanyEmployeesFromCustomerGroupStep,
    fail: (c) => [customerService(c), "removeCustomerFromGroup"],
    input: (s) => ({ company_id: s.store.fixtures.companies.company_a.id }),
  },
  {
    name: "update-companies",
    step: updateCompaniesStep,
    fail: (c) => [companyService(c), "updateCompanies"],
    input: (s) => ({
      id: s.store.fixtures.companies.company_a.id,
      name: "Renamed by a failed step",
    }),
  },
  {
    name: "add-employee-to-customer-group",
    step: addEmployeeToCustomerGroupStep,
    fail: (c) => [customerService(c), "addCustomerToGroup"],
    input: (s) => ({
      employee_id: s.store.fixtures.employees.buyer_a.employee_id,
    }),
  },
  {
    name: "create-employees",
    step: createEmployeesStep,
    fail: (c) => [companyService(c), "createEmployees"],
    input: (s) => ({
      company_id: s.store.fixtures.companies.company_a.id,
      spending_limit: 0,
      is_admin: false,
    }),
  },
  {
    name: "delete-employees",
    step: deleteEmployeesStep,
    fail: (c) => [companyService(c), "softDeleteEmployees"],
    input: (s) => [s.store.fixtures.employees.buyer_b.employee_id],
  },
  {
    name: "link-employee-to-customer",
    step: linkEmployeeToCustomerStep,
    fail: (c) => [c.resolve(ContainerRegistrationKeys.LINK), "create"],
    input: (s) => ({
      employeeId: s.store.fixtures.employees.buyer_b.employee_id,
      customerId: s.store.fixtures.employees.buyer_b.customer_id,
    }),
  },
  {
    name: "remove-admin-role",
    step: removeAdminRoleStep,
    fail: (c) => [authService(c), "updateProviderIdentities"],
    input: (s) => ({ email: s.store.fixtures.employees.approver_a.email }),
  },
  {
    name: "set-admin-role",
    step: setAdminRoleStep,
    fail: (c) => [authService(c), "updateProviderIdentities"],
    input: (s) => ({
      employeeId: s.store.fixtures.employees.buyer_a.employee_id,
      customerId: s.store.fixtures.employees.buyer_a.customer_id,
    }),
  },
  {
    name: "set-admin-role-then-later-failure",
    step: setAdminRoleStep,
    fail: (c) => [authService(c), "updateProviderIdentities"],
    input: (s) => ({
      employeeId: s.store.fixtures.employees.buyer_a.employee_id,
      customerId: s.store.fixtures.employees.buyer_a.customer_id,
    }),
    failLater: true,
  },
  {
    name: "update-employees",
    step: updateEmployeesStep,
    fail: (c) => [companyService(c), "updateEmployees"],
    input: (s) => ({
      id: s.store.fixtures.employees.buyer_a.employee_id,
      spending_limit: 5,
    }),
  },
  {
    name: "create-quotes",
    step: createQuotesStep,
    fail: (c) => [quoteService(c), "createQuotes"],
    input: (s) => [
      {
        draft_order_id: "order_failed",
        order_change_id: "ordch_failed",
        cart_id: s.pendingCartId,
        customer_id: s.store.fixtures.employees.buyer_a.customer_id,
      },
    ],
  },
  {
    name: "create-quote-message",
    step: createQuoteMessageStep,
    fail: (c) => [quoteService(c), "createMessages"],
    input: (s) => ({ text: "Failed message", quote_id: s.quoteId }),
  },
];

const failLaterStep = createStep("compensation-check-fail-later", async () => {
  throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, INJECTED);
});

const workflows = Object.fromEntries(
  CASES.map((entry) => [
    entry.name,
    createWorkflow(`compensation-check-${entry.name}`, (input: any) => {
      const result = entry.step(input);
      if (entry.failLater) {
        failLaterStep();
      }
      return new WorkflowResponse(result);
    }),
  ])
);

const byId = <T extends { id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));

/** Every record that a custom step or its compensation can change. */
const snapshot = async (container: MedusaContainer) => {
  const withDeleted = { withDeleted: true } as any;
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const approvals = approvalService(container);
  const company = companyService(container);
  const quote = quoteService(container);
  const { data: customers } = await query.graph({
    entity: "customer",
    fields: ["id", "groups.id"],
  });
  const { data: employees } = await query.graph({
    entity: "employee",
    fields: ["id", "customer.id"],
  });
  return {
    approvals: byId(await approvals.listApprovals({}, withDeleted)).map(
      ({ id, status, handled_by, deleted_at }: any) => ({
        id,
        status,
        handled_by,
        deleted_at,
      })
    ),
    approval_statuses: byId(
      await (approvals as any).listApprovalStatuses({}, withDeleted)
    ).map(({ id, status, deleted_at }: any) => ({ id, status, deleted_at })),
    approval_settings: byId(
      await (approvals as any).listApprovalSettings({}, withDeleted)
    ).map((row: any) => ({
      id: row.id,
      company_id: row.company_id,
      requires_admin_approval: row.requires_admin_approval,
      requires_sales_manager_approval: row.requires_sales_manager_approval,
      deleted_at: row.deleted_at,
    })),
    companies: byId(await company.listCompanies({}, withDeleted)).map(
      ({ id, name, deleted_at }: any) => ({ id, name, deleted_at })
    ),
    employees: byId(await company.listEmployees({}, withDeleted)).map(
      ({ id, is_admin, spending_limit, deleted_at }: any) => ({
        id,
        is_admin,
        spending_limit: String(spending_limit),
        deleted_at,
      })
    ),
    employee_customers: byId(employees as any[]).map((row) => ({
      id: row.id,
      customer_id: row.customer?.id ?? null,
    })),
    customer_groups: byId(customers as any[]).map((row) => ({
      id: row.id,
      groups: (row.groups ?? []).map((group: any) => group.id).sort(),
    })),
    quotes: byId(await quote.listQuotes({}, withDeleted)).map(
      ({ id, status, deleted_at }: any) => ({ id, status, deleted_at })
    ),
    messages: byId(await quote.listMessages({}, withDeleted)).map(
      ({ id, text, deleted_at }: any) => ({ id, text, deleted_at })
    ),
    provider_identities: byId(
      await authService(container).listProviderIdentities({})
    ).map(({ id, user_metadata }: any) => ({ id, user_metadata })),
  };
};

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let sentinels: Sentinels;

    beforeAll(async () => {
      const container = getContainer();
      const store = await seedDemoStore(api, container, passwords);
      const buyer = await store.token("buyer_a");
      const approvals = approvalService(container);

      // A pending approval, and a soft-deleted approval that no restore may
      // bring back.
      const pendingCart = await store.createCart("buyer_a", buyer);
      const [pending] = (
        await api.post(
          `/store/carts/${pendingCart.id}/approvals`,
          {},
          store.headers(buyer)
        )
      ).data.approvals;
      const deletedCart = await store.createCart("buyer_a", buyer);
      const [deleted] = (
        await api.post(
          `/store/carts/${deletedCart.id}/approvals`,
          {},
          store.headers(buyer)
        )
      ).data.approvals;
      await approvals.softDeleteApprovals([deleted.id]);
      const freeCart = await store.createCart("buyer_a", buyer);

      // Company A gets a customer group, so the group steps reach their
      // customer module calls.
      const [group] = await customerService(container).createCustomerGroups([
        { name: "Company A buyers" },
      ]);
      await addCompanyToCustomerGroupWorkflow(container).run({
        input: {
          company_id: store.fixtures.companies.company_a.id,
          group_id: group.id,
        },
      });

      // A quote with one message.
      const quoteCart = await store.createCart(
        "buyer_b",
        await store.token("buyer_b")
      );
      const quote = (
        await api.post(
          "/store/quotes",
          { cart_id: quoteCart.id },
          store.headers(await store.token("buyer_b"))
        )
      ).data.quote;
      await quoteService(container).createMessages({
        text: "A kept message",
        quote_id: quote.id,
        customer_id: store.fixtures.employees.buyer_b.customer_id,
      });

      // A soft-deleted company and a soft-deleted employee.
      const company = companyService(container);
      const [removedCompany] = await company.createCompanies([
        { name: "Removed company", email: "removed@example.test" },
      ]);
      const removedEmployee = await company.createEmployees({
        company_id: removedCompany.id,
        spending_limit: 0,
        is_admin: false,
      });
      await company.softDeleteEmployees([removedEmployee.id]);
      await company.softDeleteCompanies([removedCompany.id]);

      sentinels = {
        store,
        pendingApprovalId: pending.id,
        pendingCartId: pendingCart.id,
        freeCartId: freeCart.id,
        quoteId: quote.id,
      };
    });

    it.each(CASES.map((entry) => [entry.name, entry] as const))(
      "%s compensates a failed run without changing other records",
      async (_name, entry) => {
        const container = getContainer();
        const before = await snapshot(container);
        const [service, method] = entry.fail(container);
        const failure = entry.failLater
          ? undefined
          : jest
              .spyOn(service as any, method)
              .mockRejectedValueOnce(
                new MedusaError(MedusaError.Types.UNEXPECTED_STATE, INJECTED)
              );
        try {
          const { errors, transaction } = await workflows[entry.name](
            container
          ).run({
            input: entry.input(sentinels),
            throwOnError: false,
          });
          expect(transaction.getFlow().state).toBe("reverted");
          expect(
            errors.map((error) => ({
              action: error.action,
              handlerType: error.handlerType,
              message: error.error?.message,
            }))
          ).toEqual([
            {
              action: entry.failLater
                ? "compensation-check-fail-later"
                : expect.any(String),
              handlerType: "invoke",
              message: INJECTED,
            },
          ]);
        } finally {
          failure?.mockRestore();
        }
        expect(await snapshot(container)).toEqual(before);
      }
    );
  },
});
