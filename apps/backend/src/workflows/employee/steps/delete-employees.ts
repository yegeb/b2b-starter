import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { COMPANY_MODULE } from "../../../modules/company";
import { ICompanyModuleService } from "../../../types";

export const deleteEmployeesStep = createStep(
  "delete-employees",
  async (
    id: string | string[],
    { container }
  ): Promise<StepResponse<string[], string[]>> => {
    const ids = Array.isArray(id) ? id : [id];

    const companyModuleService =
      container.resolve<ICompanyModuleService>(COMPANY_MODULE);
    await companyModuleService.softDeleteEmployees(ids);

    return new StepResponse(ids);
  },
  async (ids: string[] | undefined, { container }) => {
    // The engine also runs this compensation after the step's own invoke
    // fails, and passes no input then.
    if (!ids?.length) {
      return;
    }

    const companyModuleService =
      container.resolve<ICompanyModuleService>(COMPANY_MODULE);
    await companyModuleService.restoreEmployees(ids);
  }
);
