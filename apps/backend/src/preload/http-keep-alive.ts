// Preload module of the API containers, loaded with
// NODE_OPTIONS=--require=/app/src/preload/http-keep-alive.js before
// `medusa start` creates its HTTP server. It keeps idle connections open
// longer than the load balancer does (#196) and closes a connection after
// a bounded number of requests, so clients spread over new pods (#69).
import { installKeepAliveTimeouts } from "../utils/http-keep-alive"

installKeepAliveTimeouts()
