import { resolveRuntimeRole, WORKER_MODES } from "../runtime-role";

describe("resolveRuntimeRole", () => {
  it.each([{}, { MEDUSA_WORKER_MODE: "" }, { MEDUSA_WORKER_MODE: "  " }])(
    "keeps the shared default when the role is unset (%j)",
    (env) => {
      expect(resolveRuntimeRole(env)).toEqual({
        workerMode: "shared",
        admin: { disable: false },
      });
    }
  );

  it("serves the API and the Admin in server mode", () => {
    expect(resolveRuntimeRole({ MEDUSA_WORKER_MODE: "server" })).toEqual({
      workerMode: "server",
      admin: { disable: false },
    });
  });

  it("disables the Admin in worker mode", () => {
    expect(resolveRuntimeRole({ MEDUSA_WORKER_MODE: "worker" })).toEqual({
      workerMode: "worker",
      admin: { disable: true },
    });
  });

  it("trims whitespace around the value", () => {
    expect(resolveRuntimeRole({ MEDUSA_WORKER_MODE: " worker\n" }).workerMode).toBe("worker");
  });

  it.each(["wroker", "Server", "api", "SHARED"])(
    "rejects the unknown role %j instead of starting a process with no role",
    (value) => {
      expect(() => resolveRuntimeRole({ MEDUSA_WORKER_MODE: value })).toThrow(
        `MEDUSA_WORKER_MODE must be one of ${WORKER_MODES.join(", ")} or unset. Received "${value}".`
      );
    }
  );
});
