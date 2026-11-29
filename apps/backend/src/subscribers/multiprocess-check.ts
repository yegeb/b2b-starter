import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  isMultiprocessCheckEnabled,
  MULTIPROCESS_CHECK_MARKER,
  multiprocessCheckProcess,
} from "../utils/multiprocess-check";

/**
 * Test-only subscriber for the multi-process check (CMPE 48A task R2).
 *
 * It returns at once unless `MULTIPROCESS_CHECK_ENABLED=1`, so a normal
 * deployment does nothing here. When the check enables it, the subscriber
 * writes one tagged log line per event and changes no data. A repeat delivery,
 * for example an event bus retry, adds a line and nothing else, so the check
 * counts distinct customer IDs.
 */
export default async function multiprocessCheckSubscriber({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  if (!isMultiprocessCheckEnabled()) {
    return;
  }

  const config = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE);
  container
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(
      `${MULTIPROCESS_CHECK_MARKER} subscriber event=${event.name} id=${event.data.id} ` +
        `process=${multiprocessCheckProcess()} worker_mode=${config.projectConfig.workerMode} pid=${process.pid}`
    );
}

export const config: SubscriberConfig = {
  event: "customer.created",
  context: { subscriberId: "multiprocess-check" },
};
