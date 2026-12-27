#!/usr/bin/env node
/**
 * Builds what a user installs, exactly as it would be published, and publishes nothing:
 *
 *   dist/release/reeprov-<version>.tgz            server, Studio and CLI (npm)
 *   dist/release/reeprov-client-<version>.tgz     TypeScript SDK (npm)
 *   dist/release/reeprov_client-<version>*.whl    Python SDK (PyPI), and its source archive
 *   dist/release/reeprov-release-gate-sample.tgz  the reference project, ready to be a repository of its own
 *   dist/release/manifest.json, SHA256SUMS        what was built, and from which commit
 *
 * `--out <directory>` writes them somewhere else.
 * Needs `npm run build` and `uv` (or `python3 -m build`).
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { packTypescriptSdk, root } from "./lib/studio-server.mjs";

const { values: options } = parseArgs({ options: { out: { type: "string", default: join(root, "dist/release") } } });
const out = resolve(options.out);
const stage = mkdtempSync(join(tmpdir(), "reeprov-dist-"));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1e8, ...options });

if (!existsSync(join(root, ".next/BUILD_ID"))) throw new Error('There is no production build. Run "npm run build" first.');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ── Server, Studio and CLI ──────────────────────────────────────────────────

/** Files that the running server and the CLI read. Everything else of the repository stays out. */
const SERVER = ["bin/reeprov.mjs", "bin/pulse.mjs", "bin/start-reeprov.mjs", "lib", "examples", "prompts", "public", ".next", "integrations/ci", "packages/client-typescript/src", "next.config.mjs", "LICENSE", "README.md", "CHANGELOG.md"];
const SCRIPTS = ["pulse-cli.ts", "access-cli.ts", "gate-cli.ts", "host-runner-cli.ts", "start-reeprov.ts", "migrate-brand.ts", "lib/flags.ts"];
const LEFT_OUT = /(^|\/)(__tests__|__fixtures__|node_modules|__pycache__|\.venv|\.output)(\/|$)|^\.next\/(cache|standalone|types|diagnostics|trace.*|dev)(\/|$)|\.nft\.json$|\.tgz$|\.map$|(^|\/)\.env/;

function stageServer() {
  const directory = join(stage, "reeprov");
  mkdirSync(join(directory, "scripts"), { recursive: true });
  const filter = (path) => !LEFT_OUT.test(relative(root, path).split(sep).join("/"));
  for (const path of [...SERVER, ...SCRIPTS.map((name) => `scripts/${name}`)]) {
    if (existsSync(join(root, path))) cpSync(join(root, path), join(directory, path), { recursive: true, filter });
  }
  const { name, version, description, author, license, repository, engines, bin, keywords, type, dependencies } = manifest;
  const published = { name, version, description, author, license, repository, engines, bin: { reeprov: bin.reeprov }, keywords, type, dependencies };
  writeFileSync(join(directory, "package.json"), `${JSON.stringify(published, null, 2)}\n`);
  return directory;
}

const pack = (directory) => run("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", out], { cwd: directory }).trim();

pack(stageServer());

// ── SDKs ────────────────────────────────────────────────────────────────────

const typescript = await packTypescriptSdk(join(stage, "client-typescript"));
cpSync(typescript, join(out, typescript.split(sep).pop()));

const python = join(stage, "client-python");
cpSync(join(root, "packages/client-python"), python, { recursive: true, filter: (path) => !/__pycache__|\.egg-info|[\\/](dist|build|\.venv)([\\/]|$)/.test(relative(root, path)) });
// One date for every file, so the same commit gives the same bytes.
const epoch = run("git", ["log", "-1", "--format=%ct"], { cwd: root }).trim();
const env = { ...process.env, SOURCE_DATE_EPOCH: epoch };
function archive(from, directory, file) {
  const tar = run("tar", ["--sort=name", "--format=gnu", "--mode=u=rwX,go=rX", `--mtime=@${epoch}`, "--owner=0", "--group=0", "--numeric-owner", "-cf", "-", "-C", from, directory], { encoding: "buffer" });
  writeFileSync(file, gzipSync(tar));
}
const hasUv = (() => { try { run("uv", ["--version"]); return true; } catch { return false; } })();
if (hasUv) run("uv", ["build", "--quiet", "--out-dir", out], { cwd: python, env });
else run("python3", ["-m", "build", "--outdir", out], { cwd: python, env });
rmSync(join(out, ".gitignore"), { force: true });
// setuptools writes the time of the build into the source archive.
const sdist = readdirSync(out).find((file) => file.endsWith(".tar.gz"));
run("tar", ["-xzf", join(out, sdist), "-C", stage]);
archive(stage, sdist.replace(/\.tar\.gz$/, ""), join(out, sdist));

// ── The reference project ───────────────────────────────────────────────────

const sample = join(root, "examples/release-gate");
if (existsSync(join(sample, "package.json"))) {
  const directory = join(stage, "reeprov-release-gate-sample");
  cpSync(sample, directory, { recursive: true, filter: (path) => !/node_modules|\.venv|__pycache__/.test(relative(sample, path)) });
  archive(stage, "reeprov-release-gate-sample", join(out, "reeprov-release-gate-sample.tgz"));
}

// ── What was built ──────────────────────────────────────────────────────────

const artifacts = readdirSync(out).sort().map((file) => {
  const bytes = readFileSync(join(out, file));
  return { file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
});
const commit = run("git", ["rev-parse", "HEAD"], { cwd: root }).trim();
const dirty = run("git", ["status", "--porcelain"], { cwd: root }).trim() !== "";
writeFileSync(join(out, "manifest.json"), `${JSON.stringify({ version: manifest.version, commit, uncommitted_changes: dirty, node: process.version, artifacts }, null, 2)}\n`);
writeFileSync(join(out, "SHA256SUMS"), artifacts.map((a) => `${a.sha256}  ${a.file}\n`).join(""));
rmSync(stage, { recursive: true, force: true });
for (const a of artifacts) console.log(`${a.sha256.slice(0, 12)}  ${(a.bytes / 1e6).toFixed(2)} MB  ${a.file}`);
