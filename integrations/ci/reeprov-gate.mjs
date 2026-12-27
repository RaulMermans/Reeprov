#!/usr/bin/env node
/**
 * Asks a Reeprov server whether a candidate may be released.
 *
 *   node reeprov-gate.mjs --baseline <id> --run <run id> [options]
 *   node reeprov-gate.mjs --baseline <id> --case <case id>=<run id> [--case ...] [options]
 *
 * One file without dependencies: copy it, or use action.yml next to it. It
 * holds no rules. The server decides, and this passes the answer on:
 *
 *   exit 0  PASS or WARN
 *   exit 1  FAIL: the candidate is worse than the baseline, or not good enough
 *   exit 2  INCONCLUSIVE or NOT_COMPARABLE: nobody knows, so do not release
 *   exit 3  no decision: wrong usage, credentials, network or server error
 *
 * REEPROV_URL names the server. REEPROV_GATE_KEY holds a gate credential
 * (`reeprov credentials issue --role gate`). It is only read from the
 * environment, and never printed.
 */

import { realpathSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const EXIT = { PASS: 0, WARN: 0, FAIL: 1, INCONCLUSIVE: 2, NOT_COMPARABLE: 2 };
export const NO_DECISION = 3;
const USAGE = `Usage: reeprov-gate --baseline <id> (--run <run id> | --case <case id>=<run id> ... | --cases <file.json>)
  --url <server>            default: REEPROV_URL
  --policy <id>[@<version>] default: the built-in release policy
  --suite <id>@<version>    refuse a baseline that was approved with another suite
  --dataset <id>@<version>  refuse a baseline that was approved with another dataset
  --ref <text>              your name for the candidate, such as the commit
  --output <file>           write the whole answer as JSON
  --timeout <seconds>       for one request, default 120`;

class UsageError extends Error {}
const TEXT = ["url", "baseline", "run", "cases", "policy", "suite", "dataset", "ref", "output", "timeout"];

/** The options of a command line. Empty values count as absent, so that a workflow can pass optional inputs. */
export function parseOptions(argv) {
  const options = { case_runs: [] };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i]?.replace(/^--/, "");
    if (argv[i] === "--json") { options.json = true; continue; }
    const value = argv[++i];
    if (!argv[i - 1]?.startsWith("--") || value === undefined || !(name === "case" || TEXT.includes(name))) throw new UsageError(`Unexpected argument: ${argv[i - 1]}`);
    if (value === "") continue;
    if (name !== "case") { options[name] = value; continue; }
    const at = value.lastIndexOf("=");
    if (at < 1 || at === value.length - 1) throw new UsageError("--case needs <case id>=<run id>.");
    options.case_runs.push({ case_id: value.slice(0, at), run_id: value.slice(at + 1) });
  }
  return options;
}

function named(text, what, versionRequired) {
  if (!text) return {};
  const match = /^(.+?)(?:@v?(\d+))?$/.exec(text);
  if (versionRequired && !match[2]) throw new UsageError(`--${what} needs <id>@<version>.`);
  return { [`${what}_id`]: match[1], ...(match[2] ? { [`${what}_version`]: Number(match[2]) } : {}) };
}

export async function requestBody(options) {
  let cases = options.case_runs;
  if (options.cases) {
    const text = await readFile(options.cases, "utf8").catch(() => { throw new UsageError(`Cannot read ${options.cases}.`); });
    let read;
    try { read = JSON.parse(text); } catch { throw new UsageError(`${options.cases} is not JSON.`); }
    // Either [{ case_id, run_id }] or { "<case id>": "<run id>" }.
    cases = [...cases, ...(Array.isArray(read) ? read : Object.entries(read).map(([case_id, run_id]) => ({ case_id, run_id })))];
  }
  if (!options.baseline) throw new UsageError("--baseline is required.");
  if (Boolean(options.run) === cases.length > 0) throw new UsageError("Give either --run, or --case / --cases.");
  return {
    baseline_id: options.baseline,
    ...(options.run ? { candidate_run_id: options.run } : { case_runs: cases }),
    ...named(options.policy, "policy", false), ...named(options.suite, "suite", true), ...named(options.dataset, "dataset", true),
    ...(options.ref ? { candidate_ref: options.ref } : {}),
  };
}

/** The server's decision, or `{ error }`. The same request is safe to repeat: the server finds its first decision. */
export async function requestDecision({ url, key, body, timeoutMs = 120_000, attempts = 3, waitMs = 2_000 }) {
  let error;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await sleep(waitMs * (attempt - 1));
    let response;
    try {
      response = await fetch(`${url.replace(/\/+$/, "")}/api/regressions/gate`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "x-reeprov-key": key } : {}) },
        body: JSON.stringify(body),
        redirect: "error", // The key must not follow a redirect to another host.
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      error = { code: "unreachable", message: `No answer from the server (${cause?.cause?.code ?? cause?.name ?? "network error"}).` };
      continue;
    }
    const answer = await response.json().catch(() => null);
    if (response.ok && answer && Object.hasOwn(EXIT, answer.status) && typeof answer.gate_id === "string") return { decision: answer };
    error = response.ok
      ? { code: "unexpected_answer", message: "The server's answer is not a gate decision." }
      : { code: String(answer?.error ?? "http_error"), http_status: response.status, message: String(answer?.message ?? answer?.error ?? `HTTP ${response.status}`) };
    if (response.status < 500 && response.status !== 429) break;
  }
  return { error };
}

/** One line of text that came from a server or an agent: it cannot start a workflow command or break a table. */
const line = (text) => String(text).replace(/\s+/g, " ").slice(0, 500);
const cell = (text) => line(text).replace(/[\\`|<>[\]*_]/g, "\\$&");
const versioned = (what, id) => (what ? `${what[id]}@${what.version}` : "none");

export function describe(decision) {
  const { gateResult: gate } = decision;
  const bound = gate.bindings;
  return [
    ["Decision", `${decision.status}${decision.repeated ? " (already decided for the same input)" : ""}`],
    ["Reasons", decision.reason_codes?.join(", ") || "none"],
    ["Gate", decision.gate_id],
    ["Baseline", gate.baseline_id],
    ["Candidate", bound?.candidate.runs.map((r) => r.run_id).join(", ") || gate.candidate_run_id],
    ["Suite", versioned(bound?.suite, "suite_id")],
    ["Dataset", versioned(bound?.dataset, "dataset_id")],
    ["Policy", versioned(bound?.policy, "policy_id")],
  ].map(([name, value]) => [name, line(value)]);
}

export async function main(argv, env = process.env, print = console) {
  let options;
  let body;
  try {
    options = parseOptions(argv);
    options.url ??= env.REEPROV_URL;
    if (!options.url || !URL.canParse(options.url)) throw new UsageError("Name the server with --url or REEPROV_URL.");
    if (options.timeout && !(Number(options.timeout) > 0)) throw new UsageError("--timeout needs a number of seconds.");
    body = await requestBody(options);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    print.error(`${error.message}\n${USAGE}`);
    return NO_DECISION;
  }
  const { decision, error } = await requestDecision({
    url: options.url, key: env.REEPROV_GATE_KEY, body,
    ...(options.timeout ? { timeoutMs: Number(options.timeout) * 1000 } : {}),
  });
  const code = decision ? EXIT[decision.status] : NO_DECISION;
  const record = decision ? { ...decision, exit_code: code } : { status: "NO_DECISION", exit_code: code, error };

  if (options.output) await writeFile(options.output, `${JSON.stringify(record, null, 2)}\n`);
  const rows = decision ? describe(decision) : [["Decision", "none"], ["Error", line(`${error.code}: ${error.message}`)]];
  const reasons = (decision?.gateResult.failure_reasons ?? []).slice(0, 20).map(line);
  if (options.json) print.log(JSON.stringify(record, null, 2));
  else {
    for (const [name, value] of rows) print.log(`${`Reeprov ${name.toLowerCase()}:`.padEnd(20)} ${value}`);
    for (const reason of reasons) print.log(`  - ${reason}`);
  }
  if (!decision && (error.http_status === 401 || error.http_status === 403)) print.error("Check REEPROV_GATE_KEY: it needs a gate credential of the baseline's project.");
  // GitHub Actions. Other systems read the exit code and --output.
  if (env.GITHUB_STEP_SUMMARY) {
    const table = rows.map(([name, value]) => `| ${name} | ${cell(value)} |`).join("\n");
    await appendFile(env.GITHUB_STEP_SUMMARY, `### Reeprov release gate\n\n| | |\n| --- | --- |\n${table}\n\n${reasons.map((r) => `- ${cell(r)}`).join("\n")}\n`);
  }
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `status=${record.status}\nexit-code=${code}\ngate-id=${decision ? line(decision.gate_id) : ""}\n`);
  return code;
}

/** Also when the path that started it has a symbolic link in it. Otherwise nothing would run, and exit code 0 would mean "release". */
function isStarted() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isStarted()) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(`reeprov-gate failed: ${error?.message ?? error}`);
    return NO_DECISION;
  });
}
