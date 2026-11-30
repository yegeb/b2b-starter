import { MedusaRequest, MedusaResponse } from "@medusajs/framework";
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils";
import {
  deleteEmployeesWorkflow,
  updateEmployeesWorkflow,
} from "../../../../../../workflows/employee/workflows";
import {
  StoreGetEmployeeParamsType,
  StoreUpdateEmployeeType,
} from "../../../validators";

/*
  The middleware lets only employees of the company in `:id` reach these
  handlers, and requires the employee in `:employeeId` to belong to that
  company. The handlers also read the employee only inside that company, so
  an employee of another company is not found here either.
*/
const retrieveCompanyEmployee = async (
  req: MedusaRequest,
  fields: string[]
) => {
  const { id, employeeId } = req.params;
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  const {
    data: [employee],
  } = await query.graph({
    entity: "employee",
    fields,
    filters: { id: employeeId, company_id: id },
  });

  if (!employee) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Employee id not found: ${employeeId}`
    );
  }

  return employee;
};

export const GET = async (
  req: MedusaRequest<StoreGetEmployeeParamsType>,
  res: MedusaResponse
) => {
  const employee = await retrieveCompanyEmployee(req, req.queryConfig.fields);

  res.json({ employee });
};

export const POST = async (
  req: MedusaRequest<StoreUpdateEmployeeType>,
  res: MedusaResponse
) => {
  const { employeeId } = req.params;
  const { spending_limit, is_admin } = req.validatedBody;

  await retrieveCompanyEmployee(req, ["id"]);

  // The update does not set `company_id`, so it never moves an employee to
  // another company.
  await updateEmployeesWorkflow.run({
    input: {
      id: employeeId,
      spending_limit,
      is_admin,
    },
    container: req.scope,
  });

  const employee = await retrieveCompanyEmployee(req, req.queryConfig.fields);

  res.json({ employee });
};

export const DELETE = async (req: MedusaRequest, res: MedusaResponse) => {
  const { employeeId } = req.params;

  await deleteEmployeesWorkflow.run({
    input: [employeeId],
    container: req.scope,
  });

  res.json({
    id: employeeId,
    object: "employee",
    deleted: true,
  });
};
