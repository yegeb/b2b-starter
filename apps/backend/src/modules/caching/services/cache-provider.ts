import { dirname, join } from "path";
import { discoveryPath } from "@medusajs/medusa/caching";

/**
 * Medusa's provider service of the Caching Module, unchanged.
 *
 * Medusa registers the services that it finds in the `services` folder of a
 * module. This module is a wrapper outside Medusa's package (see `../index.ts`),
 * so it exposes Medusa's service here. The package exports no path to it, so
 * the file is read from the folder of the package's entry point.
 */
const CacheProviderService = require(join(dirname(discoveryPath), "services", "cache-provider"))
  .default;

export default CacheProviderService;
