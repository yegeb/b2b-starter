import { Migration } from "@medusajs/framework/mikro-orm/migrations";
import { REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL } from "../legacy-notification-intents";

/**
 * Re-queue the notification rows that a release before N1 staged without a
 * recipient (#151). `REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL` describes the
 * statement.
 */
export class Migration20261130140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL);
  }

  override async down(): Promise<void> {
    // The removed rows held no deliverable envelope. The rows that the next
    // pass stages are valid envelopes of the current release.
  }
}
