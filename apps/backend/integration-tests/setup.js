const { MetadataStorage } = require("@mikro-orm/core");
MetadataStorage.clear();

// The suites run publication reconciliation passes themselves. A scheduled
// pass would stage intents at times the assertions do not control.
process.env.PUBLICATION_RECONCILIATION_JOB ??= "off";
