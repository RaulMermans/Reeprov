#!/usr/bin/env node
/**
 * Reeprov Mode-Aware Launcher Entrypoint (bin).
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import createJiti from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: {
    // The package root, so the command also works from an agent's own directory.
    "@": dirname(dirname(fileURLToPath(import.meta.url))),
  },
});

const { runLauncher } = await jiti.import("../scripts/start-reeprov.ts");
await runLauncher();
