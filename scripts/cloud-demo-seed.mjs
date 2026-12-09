import createJiti from "jiti";
import process from "node:process";
import console from "node:console";

if (process.env.REEPROV_HOSTED_DEMO !== "1" || !process.env.REEPROV_HOME?.startsWith("/tmp/reeprov-demo-")) {
  throw new Error("Hosted demo seeding requires an isolated temporary store.");
}
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { DemoProjectManager } = await jiti.import("../lib/projects/demoProject.ts");
const result = await DemoProjectManager.setupDemoProject();
if (!result.project || !result.successRunId || !result.failureRunId) throw new Error("Demo seeding failed");
console.info("Synthetic Reeprov demo initialized.");
