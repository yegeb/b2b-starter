import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { ICompanyModuleService } from "../../../types";
import { COMPANY_MODULE } from "../../../modules/company";

export const deleteCompaniesStep = createStep(
  "delete-companies",
  async (ids: string[], { container }) => {
    const companyModule =
      container.resolve<ICompanyModuleService>(COMPANY_MODULE);

    await companyModule.softDeleteCompanies(ids);

    return new StepResponse(ids, ids);
  },
  async (companyIds: string[] | undefined, { container }) => {
    // The engine also runs this compensation after the step's own invoke
    // fails, and passes no input then.
    if (!companyIds?.length) {
      return;
    }

    const companyModule =
      container.resolve<ICompanyModuleService>(COMPANY_MODULE);

    await companyModule.restoreCompanies(companyIds);
  }
);
