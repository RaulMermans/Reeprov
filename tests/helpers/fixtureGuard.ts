import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

function fingerprint(): Map<string, string> {
  const root = resolve(process.cwd(), "tests/fixtures");
  return new Map(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]),
  );
}

/** Vitest global setup: fails the whole run when a test changed a checked-in fixture. */
export default function guardFixtures() {
  const before = fingerprint();
  return () => {
    if (process.env.REEPROV_WRITE_FIXTURES === "1") return;
    const after = fingerprint();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file));
    if (changed.length === 0) return;
    // Vitest reports a teardown error but may still exit 0.
    process.exitCode = 1;
    throw new Error(`Tests changed checked-in fixtures: ${changed.join(", ")}. Regenerate them with "npm run fixtures:regenerate".`);
  };
}
