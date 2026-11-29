import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { ICompanyModuleService, ModuleUpdateCompany } from "../../../types";
import { COMPANY_MODULE } from "../../../modules/company";

export const updateCompaniesStep = createStep(
  "update-companies",
  async (input: ModuleUpdateCompany, { container }) => {
    const companyModule =
      container.resolve<ICompanyModuleService>(COMPANY_MODULE);

    const [previousData] = await companyModule.listCompanies({
      id: input.id,
    });

    const updatedCompanies = await companyModule.updateCompanies(input);

    return new StepResponse(updatedCompanies, previousData);
  },
  async (previousData: ModuleUpdateCompany | undefined, { container }) => {
    // The engine also runs this compensation after the step's own invoke
    // fails, and passes no input then.
    if (!previousData) {
      return;
    }

    const companyModule =
      container.resolve<ICompanyModuleService>(COMPANY_MODULE);

    await companyModule.updateCompanies(previousData);
  }
);
