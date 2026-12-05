// Preload module of the API and worker containers, loaded with
// NODE_OPTIONS=--require=/app/src/preload/probes.js before `medusa start`.
// It answers the Kubernetes and load balancer probes from a worker thread on
// port 9001, so a busy pod stays in the load balancer (#248).
import { installProbes } from "../utils/probe-server"

installProbes()
