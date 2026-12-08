const { testDatabasePortProblem } = require("./integration-tests/database-port");

if (process.env.TEST_TYPE === "integration:http" || process.env.TEST_TYPE === "integration:redis") {
  // The Redis suite may run against a trust-auth disposable PostgreSQL with no password.
  const required = ["DB_HOST", "DB_PORT", "DB_USERNAME"];
  if (process.env.TEST_TYPE === "integration:http") required.push("DB_PASSWORD");
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) {
    // Jest configuration errors do not map to HTTP responses.
    // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
    throw new Error(`Integration tests require explicit disposable database settings: ${missing.join(", ")}`);
  }
  const portProblem = testDatabasePortProblem({ host: process.env.DB_HOST, port: process.env.DB_PORT });
  if (portProblem) {
    // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
    throw new Error(portProblem);
  }
}

if (process.env.TEST_TYPE === "integration:redis" && !process.env.REDIS_URL) {
  // The Redis suite proves the Redis providers, so it must not run without Redis.
  // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
  throw new Error("Redis integration tests require REDIS_URL to point at a disposable password-protected Redis instance");
}

if (process.env.TEST_TYPE === "integration:redis" && !process.env.CACHE_REDIS_URL) {
  // The caching suite proves the Caching Module on its own Redis server, as in the cluster.
  // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
  throw new Error("Redis integration tests require CACHE_REDIS_URL to point at a second disposable Redis server for the cache");
}

const { loadEnv } = require("@medusajs/framework/utils");
loadEnv("test", process.cwd());

module.exports = {
  transform: {
    "^.+\\.[jt]s$": [
      "@swc/jest",
      {
        module: { type: "commonjs", ignoreDynamic: true },
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          target: "es2022",
        },
      },
    ],
  },
  testEnvironment: "node",
  moduleFileExtensions: ["js", "ts", "json"],
  modulePathIgnorePatterns: ["dist/"],
  // The build output holds compiled copies of the specs.
  testPathIgnorePatterns: ["/node_modules/", "/.medusa/"],
  setupFiles: ["./integration-tests/setup.js"],
  setupFilesAfterEnv: ["./integration-tests/setup-cache.js"],
};

if (process.env.TEST_TYPE === "integration:http") {
  module.exports.testMatch = ["**/integration-tests/http/**/*.spec.[jt]s"];
} else if (process.env.TEST_TYPE === "integration:redis") {
  module.exports.testMatch = ["**/integration-tests/redis/**/*.spec.[jt]s"];
} else if (process.env.TEST_TYPE === "integration:modules") {
  module.exports.testMatch = ["**/src/modules/*/__tests__/**/*.[jt]s"];
} else if (process.env.TEST_TYPE === "unit") {
  module.exports.testMatch = ["**/src/**/__tests__/**/*.unit.spec.[jt]s"];
}
