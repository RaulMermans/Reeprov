/**
 * Next.js Instrumentation Hook.
 *
 * Runs once on server boot. Starts recording where requests really come from,
 * which local access depends on, and logs the operating mode.
 */

import { getOperatingMode, validateHostBinding } from "./lib/auth/operatingMode";
import { getReeprovEnv } from "./lib/config/env";

export async function register(): Promise<void> {
  // Execute only during server runtime (nodejs)
  if (process.env.NEXT_RUNTIME === "nodejs" || !process.env.NEXT_RUNTIME) {
    const { watchSocketPeers } = await import("./lib/auth/watchSocketPeers");
    watchSocketPeers();

    const mode = getOperatingMode();
    const host = getReeprovEnv("REEPROV_HOST")?.trim();
    const port = getReeprovEnv("REEPROV_PORT") || process.env.PORT || "3000";

    if (!host && mode === "personal_local") {
      console.warn(
        "[Reeprov Instrumentation] WARNING: started without the Reeprov launcher, so the bound address is not known. Only connections from this machine are accepted. Use `npm start`."
      );
    }
    const bindingCheck = host ? validateHostBinding(host, mode) : { valid: true, reason: undefined };
    if (!bindingCheck.valid) {
      console.warn(
        `[Reeprov Instrumentation] WARNING: Host binding violation: ${bindingCheck.reason}. All local access is refused.`
      );
    }

    if (mode === "self_hosted") {
      const accessKey = getReeprovEnv("REEPROV_ACCESS_KEY")?.trim();
      if (!accessKey) {
        console.warn(
          "[Reeprov Instrumentation] WARNING: PRIVATE_SELF_HOSTED mode requires REEPROV_ACCESS_KEY, but none was detected."
        );
      }
    } else if (mode === "headless_ci") {
      console.log(
        "[Reeprov Instrumentation] HEADLESS_CI mode: Studio available but not required. CLI evals, comparisons, and regression gates can run via API."
      );
    }

    console.log(
      `[Reeprov Instrumentation] Operating mode: ${mode}, bound interface: ${host ?? "unknown"}:${port}`
    );
  }
}
