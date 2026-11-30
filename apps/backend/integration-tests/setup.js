const { MetadataStorage } = require("@mikro-orm/core");
MetadataStorage.clear();

// The suites run publication reconciliation passes themselves. A scheduled
// pass would stage intents at times the assertions do not control.
process.env.PUBLICATION_RECONCILIATION_JOB ??= "off";

// The search suites run price list schedule passes themselves. A scheduled
// pass would refresh the index at times the assertions do not control.
process.env.PRICE_LIST_SCHEDULE_SEARCH_JOB ??= "off";

// The publisher suites run their own publishers against the emulator. The
// application's worker publisher stays off in every suite.
process.env.PUBLICATION_PUBLISHER ??= "off";

// The upload suite runs its upload reconciliation passes itself, for the
// same reason.
process.env.PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB ??= "off";
