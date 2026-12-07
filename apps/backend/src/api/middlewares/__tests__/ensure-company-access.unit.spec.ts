import type { AuthenticatedMedusaRequest } from "@medusajs/framework";
import { ensureCompanyApprover, getActorEmployee } from "../ensure-company-access";

const employee = { id: "emp_1", is_admin: true, company_id: "comp_1" };

const request = (graph: jest.Mock) =>
  ({
    auth_context: { actor_id: "cus_1" },
    params: {},
    scope: { resolve: () => ({ graph }) },
  }) as unknown as AuthenticatedMedusaRequest;

describe("getActorEmployee", () => {
  it("reads the actor's employee once for a guard and the route behind it", async () => {
    const graph = jest.fn().mockResolvedValue({ data: [{ employee }] });
    const req = request(graph);
    const next = jest.fn();

    await ensureCompanyApprover(req, {} as any, next);
    const routeEmployee = await getActorEmployee(req);

    expect(next).toHaveBeenCalledTimes(1);
    expect(routeEmployee).toEqual(employee);
    expect(graph).toHaveBeenCalledTimes(1);
    expect(graph).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "customer", filters: { id: "cus_1" } })
    );
  });

  it("reads again for every request, so an employee change applies at once", async () => {
    const graph = jest
      .fn()
      .mockResolvedValueOnce({ data: [{ employee }] })
      .mockResolvedValueOnce({ data: [{ employee: { ...employee, is_admin: false } }] });

    await expect(getActorEmployee(request(graph))).resolves.toEqual(employee);
    await expect(getActorEmployee(request(graph))).resolves.toMatchObject({ is_admin: false });
    expect(graph).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed read", async () => {
    const graph = jest
      .fn()
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce({ data: [{ employee }] });
    const req = request(graph);

    await expect(getActorEmployee(req)).rejects.toThrow("connection lost");
    await expect(getActorEmployee(req)).resolves.toEqual(employee);
    expect(graph).toHaveBeenCalledTimes(2);
  });
});
