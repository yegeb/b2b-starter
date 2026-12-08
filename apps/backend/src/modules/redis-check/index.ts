import { Module } from "@medusajs/framework/utils";
import authenticateRedisLoader from "./loaders/authenticate";

import { REDIS_CHECK_MODULE } from "../../utils/redis-config";

export { REDIS_CHECK_MODULE };

/** The module only runs its startup check; the service has no methods. */
class RedisCheckModuleService {}

export default Module(REDIS_CHECK_MODULE, {
  service: RedisCheckModuleService,
  loaders: [authenticateRedisLoader],
});
