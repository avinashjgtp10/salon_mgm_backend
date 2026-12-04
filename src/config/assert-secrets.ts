// Imported first by server.ts, so a misconfigured server stops before any worker,
// scheduler or connection starts.
import "./env"; // loads .env / .env.local
import { assertRequiredSecrets } from "./secrets";

assertRequiredSecrets();
