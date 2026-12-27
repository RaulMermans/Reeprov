#!/usr/bin/env node
/**
 * Takes the project out of one Reeprov server and into another. For the owner.
 *
 *   node archive.mjs export project.json
 *   node archive.mjs import project.json
 *
 * Needs REEPROV_URL, REEPROV_PROJECT_ID and REEPROV_ACCESS_KEY of the server in
 * question. `reeprov project export` and `reeprov project import` do the same.
 * The file has everything that was recorded, so treat it like the recordings.
 */

import { readFile, writeFile } from "node:fs/promises";

const { REEPROV_URL, REEPROV_ACCESS_KEY, REEPROV_PROJECT_ID } = process.env;
const [action, file] = process.argv.slice(2);
const call = async (path, options = {}) => {
  const response = await fetch(`${REEPROV_URL}${path}`, { ...options, redirect: "error", headers: { "content-type": "application/json", "x-reeprov-key": REEPROV_ACCESS_KEY } });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${text.slice(0, 500)}`);
  return text;
};

if (action === "export") {
  await writeFile(file, await call(`/api/projects/${encodeURIComponent(REEPROV_PROJECT_ID)}/export`), { mode: 0o600 });
  console.log(`Wrote ${file}.`);
} else if (action === "import") {
  const { status, counts } = JSON.parse(await call("/api/project-imports", { method: "POST", body: await readFile(file) }));
  console.log(`${status}: ${Object.entries(counts).map(([kind, count]) => `${count} ${kind}`).join(", ")}.`);
} else {
  throw new Error("Usage: node archive.mjs export|import <file>");
}
