// Preload module of the API containers, loaded with
// NODE_OPTIONS=--require=/app/src/preload/http-keep-alive.js before
// `medusa start` creates its HTTP server. It keeps idle connections open
// longer than the load balancer does (#196).
import { installKeepAliveTimeouts } from "../utils/http-keep-alive"

installKeepAliveTimeouts()
