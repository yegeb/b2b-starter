// Preload module of the API containers, loaded with
// NODE_OPTIONS=--require=/app/src/preload/store-admission.js before
// `medusa start` creates its HTTP server. It limits the Store API requests
// that run at once and drops waiting requests that their client abandoned
// or that waited too long, so an overloaded pod recovers quickly (#275).
import { installStoreAdmission } from "../utils/store-admission"

installStoreAdmission()
