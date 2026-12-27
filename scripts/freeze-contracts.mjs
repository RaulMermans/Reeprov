#!/usr/bin/env node
/**
 * Records additions to the public contracts in docs/contracts/frozen.json.
 * Refuses a change that breaks a client, unless --breaking says that the contract
 * gets a new version for it: docs/architecture/api-stability.md
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import process from "node:process";

const mode = !existsSync("docs/contracts/frozen.json") ? "first" : process.argv.includes("--breaking") ? "breaking" : "additions";
const { status } = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "tests/contracts/freeze.test.ts"], {
  stdio: "inherit", env: { ...process.env, REEPROV_FREEZE_CONTRACTS: mode },
});
process.exit(status ?? 1);
