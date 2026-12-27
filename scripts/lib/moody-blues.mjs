/** The real Moody Blues, at the revision that examples/moody-blues/producer.json pins. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { cleanEnv, root } from "./studio-server.mjs";

const exec = promisify(execFile);

/**
 * Fetches the pinned commit and installs it from its own lockfile. Throws if anything is missing
 * or differs: a qualification without the producer must fail, not skip.
 */
export async function installProducer(directory) {
  const pin = JSON.parse(await readFile(join(root, "examples/moody-blues/producer.json"), "utf8"));
  const [source, venv] = [join(directory, "source"), join(directory, "venv")];
  const run = async (file, args, env = {}) => (await exec(file, args, { cwd: source, env: cleanEnv(env), maxBuffer: 1 << 26 })).stdout.trim();
  await mkdir(source, { recursive: true });
  await run("git", ["init", "--quiet"]);
  await run("git", ["fetch", "--quiet", "--depth", "1", pin.repository, pin.commit]);
  await run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  assert.equal(await run("git", ["rev-parse", "HEAD"]), pin.commit, "The fetched revision is not the pinned one.");

  const version = /^version = "([^"]+)"$/m.exec(await readFile(join(source, "pyproject.toml"), "utf8"))?.[1];
  assert.equal(version, pin.version, "The producer's version is not the pinned one.");
  // A tag on this commit would make it a release. Then the pin has to say so.
  const tags = (await run("git", ["ls-remote", "--tags", pin.repository])).split("\n").filter((line) => line.startsWith(pin.commit));
  assert.equal(pin.status, tags.length > 0 ? "release" : "source_snapshot", "producer.json misstates whether this commit is a release.");

  await run("uv", ["sync", "--frozen", "--no-dev", "--quiet", "--python", pin.python], { UV_PROJECT_ENVIRONMENT: venv });
  assert.equal(await run("git", ["status", "--porcelain"]), "", "The producer's checkout was changed.");
  const bin = join(venv, "bin");
  const module = await run(join(bin, "python"), ["-c", "import moody_blues; print(moody_blues.__file__)"]);
  assert.equal(module, join(source, "backend/moody_blues/__init__.py"), "Another Moody Blues was imported.");
  return { pin, source, bin, server: `${join(bin, "python")} ${join(source, "examples/mcp-proxy/orders_server.py")}` };
}
