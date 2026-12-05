// Imported first by server.ts, so a server without its JWT secrets stops before any
// worker, scheduler or connection starts.
import "./env"; // loads .env / .env.local
import { assertRequiredSecrets } from "./secrets";

assertRequiredSecrets();
