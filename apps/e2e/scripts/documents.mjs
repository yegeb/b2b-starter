// The local quote document pipeline of the browser tests (CMPE 48A task Q4).
//
// When PUBSUB_EMULATOR_HOST and CLOUD_STORAGE_EMULATOR_HOST name local
// emulators, the run creates a private bucket, the two publication topics in
// a new emulator project, and a pull subscription on the quote-documents
// topic. The backend worker publishes each sent quote revision to that topic,
// and the quote document function of apps/functions writes the PDF and its
// status to the bucket.
//
// A push subscription would deliver each request at once. The tests must see
// the pending state first, so they pull the request of their quote from the
// subscription and post it to the function in the push format of Pub/Sub, as
// the push subscription does. See tests/documents.ts.

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

const loopbackHost = (env, name) => {
  const value = env[name]?.trim()
  if (!value) {
    return undefined
  }
  const { hostname } = new URL(`http://${value.replace(/^https?:\/\//, "")}`)
  if (!LOOPBACK.has(hostname)) {
    throw new Error(`${name} must name a loopback emulator, not ${hostname}`)
  }
  return value.replace(/^https?:\/\//, "")
}

// Playwright and most CI services set CI to "true" or "1".
const isCi = (env) => {
  const value = env.CI?.trim().toLowerCase()
  return Boolean(value) && value !== "false" && value !== "0"
}

/**
 * The emulator hosts, or undefined when a local run has no document pipeline.
 * A CI run must have both hosts, so that it cannot skip the quote document
 * tests without notice.
 */
export const documentEmulators = (env = process.env) => {
  const pubsub = loopbackHost(env, "PUBSUB_EMULATOR_HOST")
  const storage = loopbackHost(env, "CLOUD_STORAGE_EMULATOR_HOST")
  if (pubsub && storage) {
    return { pubsub, storage }
  }
  const missing = [
    !pubsub && "PUBSUB_EMULATOR_HOST",
    !storage && "CLOUD_STORAGE_EMULATOR_HOST",
  ].filter(Boolean)
  if (isCi(env)) {
    const one = missing.length === 1
    throw new Error(
      `CI is set, so the browser tests must run the quote document tests. Set ${missing.join(
        " and "
      )} to ${one ? "a local emulator" : "local emulators"}, and keep ${
        one ? "it" : "both"
      } in passThroughEnv of the test:e2e task in turbo.json.`
    )
  }
  if (missing.length === 1) {
    throw new Error(
      "Set both PUBSUB_EMULATOR_HOST and CLOUD_STORAGE_EMULATOR_HOST for the quote document tests, or neither"
    )
  }
  return undefined
}

const call = async (url, method, body) => {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(
      `${method} ${url} returned ${response.status}: ${await response.text()}`
    )
  }
}

/**
 * Creates the bucket, the topics and the pull subscription of one run.
 * Each run uses its own names, so runs that share the emulators do not see
 * each other's objects or messages.
 */
export const prepareDocumentPipeline = async ({ pubsub, storage }, runId) => {
  const projectId = `e2e-${runId}`
  const bucket = `e2e-quote-documents-${runId}`
  const topics = {
    notifications: "notifications",
    quoteDocuments: "quote-documents",
  }
  const subscription = `projects/${projectId}/subscriptions/quote-documents-e2e`

  await call(`http://${storage}/storage/v1/b?project=${projectId}`, "POST", {
    name: bucket,
  })
  for (const topic of Object.values(topics)) {
    await call(
      `http://${pubsub}/v1/projects/${projectId}/topics/${topic}`,
      "PUT"
    )
  }
  await call(`http://${pubsub}/v1/${subscription}`, "PUT", {
    topic: `projects/${projectId}/topics/${topics.quoteDocuments}`,
    ackDeadlineSeconds: 30,
  })

  return { projectId, bucket, topics, subscription }
}
