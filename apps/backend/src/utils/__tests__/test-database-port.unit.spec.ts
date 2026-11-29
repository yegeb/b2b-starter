import { testDatabasePortProblem } from "../../../integration-tests/database-port";

describe("testDatabasePortProblem", () => {
  it.each(["55432", "49152", "65535", "32768", "60999"])(
    "rejects localhost with the ephemeral port %s",
    (port) => {
      const problem = testDatabasePortProblem({ host: "localhost", port });
      expect(problem).toContain(`DB_PORT ${port}`);
      expect(problem).toContain("below 32768");
    }
  );

  it("rejects localhost in any letter case and with spaces", () => {
    expect(
      testDatabasePortProblem({ host: " LocalHost ", port: "55432" })
    ).toBeDefined();
  });

  it.each(["5432", "15432", "32767"])(
    "accepts localhost with the port %s",
    (port) => {
      expect(
        testDatabasePortProblem({ host: "localhost", port })
      ).toBeUndefined();
    }
  );

  it.each(["127.0.0.1", "::1", "db.internal"])(
    "accepts the explicit host %s on an ephemeral port",
    (host) => {
      expect(testDatabasePortProblem({ host, port: "55432" })).toBeUndefined();
    }
  );
});
