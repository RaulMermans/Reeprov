import { join } from "node:path";

/** Checked-in screenshots change only on request: `REEPROV_WRITE_FIXTURES=1 npm run test:browser`. */
export const screenshotDirectory = (name: string) =>
  join(process.cwd(), process.env.REEPROV_WRITE_FIXTURES === "1" ? "docs/sprints" : "test-results", name);
