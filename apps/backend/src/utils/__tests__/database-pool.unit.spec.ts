import { buildDatabasePoolOptions } from "../database-pool";

describe("buildDatabasePoolOptions", () => {
  it.each([{}, { DATABASE_POOL_MAX: "" }, { DATABASE_POOL_MAX: "  " }])(
    "keeps the knex default without DATABASE_POOL_MAX (%j)",
    (env) => {
      expect(buildDatabasePoolOptions(env)).toBeUndefined();
    }
  );

  it.each([
    ["1", 1],
    ["5", 5],
    [" 10 ", 10],
    ["100", 100],
  ])("sets the pool maximum from %j", (value, max) => {
    expect(buildDatabasePoolOptions({ DATABASE_POOL_MAX: value })).toEqual({ max });
  });

  it.each(["0", "-1", "5.5", "five", "05", "101", "1e2"])("refuses %j", (value) => {
    expect(() => buildDatabasePoolOptions({ DATABASE_POOL_MAX: value })).toThrow(
      "DATABASE_POOL_MAX must be a whole number from 1 to 100"
    );
  });
});
