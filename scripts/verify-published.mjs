#!/usr/bin/env node
/**
 * Fetches the published packages from npm and PyPI, compares them with the files
 * that were tested (dist/release), and takes the fetched ones through the lifecycle.
 *
 * SERVER=true also expects the server on npm. Without it the server comes from
 * the tested files, and the output says so. The registries can need some
 * minutes to serve a new version, so it waits up to ten.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { root } from "./lib/studio-server.mjs";
import { semverToPep440 } from "./validate-release-version.mjs";

const tested = join(root, "dist/release");
const manifest = JSON.parse(readFileSync(join(tested, "manifest.json"), "utf8"));
const python = semverToPep440(manifest.version);

async function answer(url) {
  for (let i = 0; ; i++) {
    const response = await globalThis.fetch(url);
    if (response.ok) return response.json();
    if (i === 20) throw new Error(`${url}: HTTP ${response.status}`);
    await sleep(30_000);
  }
}
const npm = async (name) => (await answer(`https://registry.npmjs.org/${name}/${manifest.version}`)).dist.tarball;
const urls = {
  [`reeprov-client-${manifest.version}.tgz`]: await npm("@reeprov/client"),
  ...(process.env.SERVER === "true" ? { [`reeprov-${manifest.version}.tgz`]: await npm("reeprov") } : {}),
  ...Object.fromEntries((await answer(`https://pypi.org/pypi/reeprov-client/${python}/json`)).urls.map((file) => [file.filename, file.url])),
};
const fetched = mkdtempSync(join(tmpdir(), "reeprov-published-"));
cpSync(tested, fetched, { recursive: true });
for (const { file, sha256 } of manifest.artifacts) {
  if (!urls[file]) {
    console.log(`not published: ${file}`);
    continue;
  }
  const bytes = new Uint8Array(await (await globalThis.fetch(urls[file])).arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, `${file} on the registry is not the tested file`);
  writeFileSync(join(fetched, file), bytes);
  console.log(`same bytes: ${file} (${urls[file]})`);
}
assert.ok(Object.keys(urls).length >= 3, "The npm SDK, the wheel and the source archive have to be there.");
execFileSync(process.execPath, [join(root, "scripts/qualify-lifecycle.mjs"), "--packages", fetched], { stdio: "inherit" });
