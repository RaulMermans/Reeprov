/** Process exit codes. 3 is the caller's: it got no decision (credentials, network, server error). */
import type { RegressionGateStatus } from "./regression";

// A file of its own, without imports at run time, because Studio shows it in the browser.
export const GATE_EXIT_CODE: Record<RegressionGateStatus, 0 | 1 | 2> = { PASS: 0, WARN: 0, FAIL: 1, INCONCLUSIVE: 2, NOT_COMPARABLE: 2 };
