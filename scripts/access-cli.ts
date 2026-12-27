/**
 * Runner keys, project credentials, project archives and storage maintenance.
 *
 *   reeprov runner-key create --out <private.pem>
 *   reeprov runner-key import --from <file.pem> --out <private.pem>
 *   reeprov runner-key show --key <private.pem>
 *   reeprov runner-key register --project <id> --name <name> --public-key <file> [--replaces <key id>]
 *   reeprov runner-key list --project <id>
 *   reeprov runner-key revoke --project <id> --id <key id> [--reason retired|rotated|compromised]
 *
 *   reeprov credentials issue --project <id> --role read|runner|gate --label <text> [--content] [--expires-days <n>]
 *   reeprov credentials list --project <id>
 *   reeprov credentials revoke --project <id> --id <credential id>
 *
 *   reeprov project export --project <id> --out <file> [--allow-incomplete]
 *   reeprov project import --from <file> [--dry-run]
 *
 *   reeprov storage verify | gc [--apply] | quarantine --run <id>
 *
 * create, import and show work on this machine only: a private key is never
 * sent anywhere. project and the commands with --project talk to a running server
 * (--server, REEPROV_URL, or http://127.0.0.1:3000) as its owner, with
 * REEPROV_ACCESS_KEY. storage works on the store that this environment names.
 */

import { chmod, open, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getReeprovEnv } from "../lib/config/env";
import { generateRunnerKey, keyFingerprint, publicKeyPem, readPrivateKey } from "../lib/core/attestation/envelope";
import type { ProjectArchive } from "../lib/projects/portability/format";
import { parseFlags, type Flags } from "./lib/flags";

export const ACCESS_COMMANDS = ["runner-key", "credentials", "project", "storage"] as const;

const USAGE = `Usage:
  reeprov runner-key create --out <private.pem>
  reeprov runner-key import --from <file.pem> --out <private.pem>
  reeprov runner-key show --key <private.pem>
  reeprov runner-key register --project <id> --name <name> --public-key <file> [--replaces <key id>]
  reeprov runner-key list --project <id>
  reeprov runner-key revoke --project <id> --id <key id> [--reason retired|rotated|compromised]
  reeprov credentials issue --project <id> --role read|runner|gate --label <text> [--content] [--expires-days <n>]
  reeprov credentials list --project <id>
  reeprov credentials revoke --project <id> --id <credential id>
  reeprov project export --project <id> --out <file> [--allow-incomplete]
  reeprov project import --from <file> [--dry-run]
  reeprov storage verify | gc [--apply] | quarantine --run <id>`;

class UsageError extends Error {}

function need(flags: Flags, name: string): string {
  const value = flags[name];
  if (typeof value !== "string") throw new UsageError(`--${name} is required.`);
  return value;
}

/** Never overwrites: a lost private key cannot be recovered. */
async function writePrivateKey(path: string, pem: string): Promise<void> {
  const file = await open(resolve(path), "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error(`${path} already exists. Choose another file.`);
    throw error;
  });
  await file.writeFile(pem);
  await file.close();
  await chmod(resolve(path), 0o600);
}

const asOwner = async (flags: Flags, method: string, path: string, body?: unknown): Promise<unknown> =>
  JSON.parse(await textAsOwner(flags, method, path, body === undefined ? undefined : JSON.stringify(body)));

async function textAsOwner(flags: Flags, method: string, path: string, body?: string): Promise<string> {
  const server = typeof flags["server"] === "string" ? flags["server"] : getReeprovEnv("REEPROV_URL") ?? "http://127.0.0.1:3000";
  const key = getReeprovEnv("REEPROV_ACCESS_KEY");
  const response = await fetch(`${server.replace(/\/+$/, "")}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(key ? { "x-reeprov-key": key } : {}) },
    body,
  });
  const text = await response.text();
  if (response.ok) return text;
  let answer: { message?: string; error?: string } = {};
  try {
    answer = JSON.parse(text);
  } catch {
    // a proxy's page
  }
  throw new Error(`HTTP ${response.status}: ${answer.message ?? answer.error ?? "refused"}`);
}

async function runnerKey(action: string | undefined, flags: Flags): Promise<unknown> {
  if (action === "create" || action === "import") {
    const out = need(flags, "out");
    const privateKey = action === "create"
      ? generateRunnerKey().privateKeyPem
      : readPrivateKey(await readFile(resolve(need(flags, "from")), "utf8")).export({ type: "pkcs8", format: "pem" }).toString();
    await writePrivateKey(out, privateKey);
    return describeKey(privateKey);
  }
  if (action === "show") return describeKey(await readFile(resolve(need(flags, "key")), "utf8"));
  const path = `/api/projects/${encodeURIComponent(need(flags, "project"))}/runner-keys`;
  if (action === "list") return asOwner(flags, "GET", path);
  if (action === "register") {
    return asOwner(flags, "POST", path, {
      name: need(flags, "name"),
      public_key: await readFile(resolve(need(flags, "public-key")), "utf8"),
      ...(typeof flags["replaces"] === "string" ? { replaces: flags["replaces"] } : {}),
    });
  }
  if (action === "revoke") {
    const reason = typeof flags["reason"] === "string" ? flags["reason"] : "retired";
    return asOwner(flags, "DELETE", `${path}/${encodeURIComponent(need(flags, "id"))}?reason=${encodeURIComponent(reason)}`);
  }
  throw new UsageError("Unknown runner-key command.");
}

function describeKey(privateKeyPem: string) {
  const key = readPrivateKey(privateKeyPem);
  return { key_id: keyFingerprint(key), public_key: publicKeyPem(key) };
}

async function credentials(action: string | undefined, flags: Flags): Promise<unknown> {
  const path = `/api/projects/${encodeURIComponent(need(flags, "project"))}/credentials`;
  if (action === "list") return asOwner(flags, "GET", path);
  if (action === "revoke") return asOwner(flags, "DELETE", `${path}/${encodeURIComponent(need(flags, "id"))}`);
  if (action === "issue") {
    return asOwner(flags, "POST", path, {
      role: need(flags, "role"), label: need(flags, "label"), include_content: flags["content"] === true,
      ...(flags["expires-days"] !== undefined ? { expires_in_days: Number(need(flags, "expires-days")) } : {}),
    });
  }
  throw new UsageError("Unknown credentials command.");
}

async function project(action: string | undefined, flags: Flags): Promise<unknown> {
  if (action === "export") {
    const out = resolve(need(flags, "out"));
    const path = `/api/projects/${encodeURIComponent(need(flags, "project"))}/export${flags["allow-incomplete"] === true ? "?allow_incomplete=true" : ""}`;
    const text = await textAsOwner(flags, "GET", path);
    const { digest, counts, missing_references, omitted } = JSON.parse(text) as ProjectArchive;
    // Complete or absent: a file that a full disk cut short must not look like an archive.
    const partial = `${out}.partial`;
    await writeFile(partial, text, { mode: 0o600 });
    await rename(partial, out);
    return { written: out, digest, counts, missing_references: missing_references.length, omitted };
  }
  if (action === "import") {
    const text = await readFile(resolve(need(flags, "from")), "utf8");
    return JSON.parse(await textAsOwner(flags, "POST", `/api/project-imports${flags["dry-run"] === true ? "?dry_run=true" : ""}`, text));
  }
  throw new UsageError("Unknown project command.");
}

/** Prints JSON, so that scripts and people read the same. */
export async function runAccessCli(argv: string[]): Promise<number> {
  const [command, action] = argv;
  const flags = parseFlags(argv.slice(2));
  try {
    if (command === "runner-key") console.log(JSON.stringify(await runnerKey(action, flags), null, 2));
    else if (command === "credentials") console.log(JSON.stringify(await credentials(action, flags), null, 2));
    else if (command === "project") console.log(JSON.stringify(await project(action, flags), null, 2));
    else return await storage(action, flags);
    return 0;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
}

async function storage(action: string | undefined, flags: Flags): Promise<number> {
  const { collectGarbage, quarantineRun, verifyStore } = await import("../lib/storage/maintenance");
  const { closeDb } = await import("../lib/db/client");
  try {
    if (action === "verify") {
      const report = await verifyStore();
      console.log(JSON.stringify(report, null, 2));
      return report.problems.length === 0 ? 0 : 1;
    }
    if (action === "gc") {
      console.log(JSON.stringify(await collectGarbage({ apply: flags["apply"] === true }), null, 2));
      if (flags["apply"] !== true) console.error("Nothing was deleted. Run again with --apply to delete the listed files and payloads.");
      return 0;
    }
    if (action === "quarantine") {
      console.log(JSON.stringify(await quarantineRun(need(flags, "run")), null, 2));
      return 0;
    }
    throw new UsageError("Unknown storage command.");
  } finally {
    await closeDb();
  }
}
