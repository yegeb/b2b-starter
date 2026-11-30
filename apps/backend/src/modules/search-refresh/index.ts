import { Module } from "@medusajs/framework/utils";
import SearchRefreshModuleService from "./service";

export const SEARCH_REFRESH_MODULE = "search_refresh";

export default Module(SEARCH_REFRESH_MODULE, {
  service: SearchRefreshModuleService,
});

export type { SearchRefreshModuleService };
