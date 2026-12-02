// Start command of the storefront release image.
//
// The standalone server does not load next.config.js, so this script first
// runs the same environment check as next.config.js, then starts the server
// in the same process, so the server receives SIGTERM directly.
require("./check-env-variables")()
require("./server.js")
