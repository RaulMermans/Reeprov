import packageJson from "@/package.json";
import type { AuthCapability } from "@/lib/auth/accessControl";
import { ROUTE_SECURITY_INVENTORY } from "@/lib/auth/routeInventory";
import { ARCHIVE_FORMAT, ARCHIVE_VERSION } from "@/lib/projects/portability/format";

/** Changes when something that a client relies on changes meaning or goes away. Additions leave it as it is. */
export const API_VERSION = "1";

/** Which keys open a route, in the words of docs/architecture/access-control.md. The owner's key opens every one of them. */
const KEYS: Partial<Record<AuthCapability, string[]>> = {
  HEALTH_PUBLIC: ["none"],
  INGEST: ["ingest"],
  PROJECT_READ: ["read", "runner", "gate"],
  PROJECT_CONTENT: ["read with content", "gate with content", "runner"],
  RESULT_SUBMIT: ["runner"],
  PROJECT_EVALUATE: ["gate"],
};

/** What an outside application can use with a key of its own project. Taken from the routes, so it cannot promise others. */
export function describeApi() {
  return {
    api: { version: API_VERSION, server_version: packageJson.version },
    archive: { format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION },
    endpoints: ROUTE_SECURITY_INVENTORY.flatMap(({ pathPattern, methods, capability, description }) => {
      const keys = KEYS[capability];
      return keys ? [{ path: pathPattern.replace(/\[(\w+)\]/g, "{$1}"), methods, keys, description }] : [];
    }),
  };
}
