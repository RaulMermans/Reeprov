#!/usr/bin/env node
/**
 * Replay and checkpoint qualification: three external agents, one engine, no Studio UI.
 *
 * Every agent runs in its own process and directory with the packed SDK. Everything
 * else goes through the HTTP API and the shipped CLI, as it would for a headless
 * consumer. Needs `npm run build` first.
 *
 * Set REPLAY_DATABASE_URL to use Postgres. Without it the file store is used.
 * Set REPLAY_EVIDENCE to write the results to that file.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import console from "node:console";
import { promisify } from "node:util";
import { StudioServer, cleanEnv, packTypescriptSdk, root } from "./lib/studio-server.mjs";

const exec = promisify(execFile);
const databaseUrl = process.env.REPLAY_DATABASE_URL;
const stamp = Date.now().toString(36);
const ACCESS_KEY = `replay-access-${stamp}`;
const work = await mkdtemp(join(tmpdir(), "reeprov-replay-"));
const store = join(work, "store");
const studio = new StudioServer({ accessKey: ACCESS_KEY, store, databaseUrl, verbose: Boolean(process.env.REPLAY_VERBOSE) });
const api = studio.api.bind(studio);
const ok = studio.ok.bind(studio);
const results = [];

const patch = (pointer, mutated_value) => ({
  mutation_id: `set${pointer.replaceAll("/", "-")}`, mutation_type: "state_patch", target_identifier: pointer, description: `Set ${pointer}`, mutated_value,
});

const AGENTS = [
  {
    name: "incident-triage",
    policyVariable: "TRIAGE_POLICY",
    env: { TRIAGE_METRIC_SAMPLES: "400" },
    fixed: { consider_customer_impact: true, version: "v2" },
    fix: [patch("/config/triage_policy/consider_customer_impact", true), patch("/config/triage_policy/version", "v2")],
    checkpoint: "after_evidence",
    suite: "incident-triage-domain",
    calls: ["get_incident", "query_metrics", "get_runbook", "local/extractive-summarizer-v1", "create_ticket"],
    failures: 0,
    divergesAt: "create_ticket",
  },
  {
    name: "branching-recovery",
    policyVariable: "ORDER_POLICY",
    env: { ORDER_STOCK_OUTAGE: "2" }, // Both attempts fail, so the replica answers.
    fixed: { keep_safety_stock: true, version: "v2" },
    fix: [patch("/policy/keep_safety_stock", true), patch("/policy/version", "v2")],
    checkpoint: "after_stock",
    suite: "order-fulfilment-domain",
    calls: ["get_order", "check_stock", "check_stock", "check_stock_replica", "reserve_stock", "reserve_stock", "scripted/customer-writer-v1", "send_message"],
    failures: 3,
    divergesAt: "reserve_stock",
  },
  {
    name: "streaming-interrupted",
    policyVariable: "WRITER_CONFIG",
    env: {},
    fixed: { cite_sources: true, version: "v2" },
    fix: [patch("/config/cite_sources", true), patch("/config/version", "v2")],
    checkpoint: "after_draft",
    suite: "article-writer-domain",
    calls: ["get_facts", "scripted/writer-v1", "scripted/reviewer-v1", "scripted/reviewer-v1", "publish_article"],
    failures: 1,
    divergesAt: "scripted/reviewer-v1",
  },
];

/** One agent as an outside developer would have it: a directory, the SDK, a project and a key. */
class Agent {
  constructor(spec) {
    Object.assign(this, spec, { dir: join(work, spec.name), projectId: `${spec.name}-${stamp}`, matrix: {} });
    this.adapter = join(this.dir, "adapter.mjs");
  }

  async check(capability, run) {
    this.matrix[capability] = "fail";
    const detail = await run();
    this.matrix[capability] = { result: "pass", ...detail };
    console.log(`ok   ${this.name}: ${capability}`);
  }

  async live(env = {}) {
    const childEnv = cleanEnv({ REEPROV_ENABLED: "true", REEPROV_URL: studio.url, REEPROV_INGEST_KEY: this.key, REEPROV_PROJECT_ID: this.projectId, ...this.env, ...env });
    const { stdout, error } = await exec(process.execPath, ["run-live.mjs"], { cwd: this.dir, env: childEnv })
      .catch((error) => ({ stdout: error.stdout, error }));
    if (!stdout?.trim()) throw error;
    return { signal: error?.signal, ...JSON.parse(stdout.trim().split("\n").at(-1)) };
  }

  /** Runs the shipped CLI. Exit codes 0 and 1 are both answers. */
  async cli(command, runId, flags = [], env = {}) {
    const out = join(this.dir, `${command}-${results.length}-${Math.random().toString(36).slice(2)}.json`);
    const run = await exec(process.execPath, [join(root, "bin/reeprov.mjs"), command, "--run", runId, "--adapter", this.adapter, "--server", studio.url, "--out", out, ...flags], {
      cwd: this.dir,
      // The runner has no owner key: its credential and its signing key are all it needs.
      env: cleanEnv({ REEPROV_RUNNER_CREDENTIAL: this.runnerCredential, REEPROV_RUNNER_KEY_FILE: this.keyFile, REEPROV_STORE_DIR: join(this.dir, "cli-store"), ...env }),
    }).then(() => ({ code: 0 }), (error) => ({ code: error.code, stderr: error.stderr }));
    const result = JSON.parse(await readFile(out, "utf8").catch(() => { throw new Error(`${command} wrote no result: ${run.stderr}`); }));
    return { ...result, exit_code: run.code };
  }

  /** The project, its ingest key, a runner credential and a registered signing key, all through the shipped CLI and API. */
  async setUp() {
    this.key = (await ok("POST", "/api/projects", { id: this.projectId, name: this.name })).rawIngestKey;
    const owner = async (...args) => JSON.parse((await exec(process.execPath, [join(root, "bin/reeprov.mjs"), ...args, "--server", studio.url], {
      cwd: work, env: cleanEnv({ REEPROV_ACCESS_KEY: ACCESS_KEY }),
    })).stdout);
    this.runnerCredential = (await owner("credentials", "issue", "--project", this.projectId, "--role", "runner", "--label", "qualification")).key;
    this.readCredential = (await owner("credentials", "issue", "--project", this.projectId, "--role", "read", "--label", "application")).key;
    this.keyFile = join(work, `${this.projectId}.pem`);
    const { public_key } = await owner("runner-key", "create", "--out", this.keyFile);
    await writeFile(`${this.keyFile}.pub`, public_key);
    await owner("runner-key", "register", "--project", this.projectId, "--name", `${this.name}-runner`, "--public-key", `${this.keyFile}.pub`);
  }

  /** What an application sees with its read-only key. */
  async reliability(runId) {
    const res = await api("GET", `/api/runs/${runId}/reliability`, undefined, this.readCredential);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }

  async mutations(list) {
    const file = join(this.dir, "mutations.json");
    await writeFile(file, JSON.stringify(list));
    return ["--mutations", file];
  }

  /** Everything the agent's tools really did. */
  async writes() {
    const files = this.name === "incident-triage" ? ["pages.jsonl", "tickets.jsonl"] : ["writes.jsonl"];
    const text = await Promise.all(files.map((f) => readFile(join(this.dir, "outbox", f), "utf8").catch(() => "")));
    return text.join("").split("\n").filter(Boolean).length;
  }

  canonical = (runId) => ok("GET", `/api/runs/${runId}/canonical`);
  eligibility = (runId) => ok("GET", `/api/runs/${runId}/replay-eligibility`);
  evaluate = async (runId) => (await ok("POST", "/api/evals/runs", { run_id: runId, suite_id: this.suite, suite_version: 1 })).evaluation_run;
}

const evaluationPassed = (run) => {
  assert.equal(run.results.length > 0, true, "the suite evaluated nothing");
  return run.results.every((r) => r.passed);
};

async function qualify(agent) {
  let bad;
  let good;
  let replay;
  let fork;
  const { projectId } = agent;

  await agent.check("recorded capture", async () => {
    bad = await agent.live();
    good = await agent.live({ [agent.policyVariable]: JSON.stringify(agent.fixed) });
    assert.ok([...bad.acks, ...good.acks].every((ack) => ack.ok), JSON.stringify(bad.acks));
    const run = await agent.canonical(bad.run_id);
    assert.deepEqual(run.boundaries.map((b) => b.name), agent.calls);
    assert.deepEqual(run.boundaries.map((b) => b.sequence_index), agent.calls.map((_, i) => i));
    assert.equal(run.boundaries.filter((b) => b.error).length, agent.failures);
    const eligibility = await agent.eligibility(bad.run_id);
    assert.equal(eligibility.host_replay, "STRICT", JSON.stringify(eligibility.reasons));
    assert.deepEqual([...eligibility.replay_from].sort(), [agent.checkpoint, "start"].sort());
    assert.ok(eligibility.checkpoints.every((c) => c.status === "STATE_VALID_HOST_UNVERIFIED"), "restorable before any host resumed");
    return { run_id: bad.run_id, boundaries: run.boundaries.length, recorded_failures: agent.failures };
  });
  const before = await agent.writes();

  await agent.check("strict replay", async () => {
    replay = await agent.cli("host-replay", bad.run_id, ["--upload"]);
    assert.deepEqual([replay.status, replay.verification, replay.exit_code], ["MATCHED", "VERIFIED", 0], JSON.stringify(replay.divergences));
    assert.equal(replay.boundaries_substituted, agent.calls.length);
    assert.equal(replay.boundary_matches.filter((m) => m.failure_substituted).length, agent.name === "streaming-interrupted" ? 0 : agent.failures);
    const [seen] = (await agent.reliability(bad.run_id)).replays;
    assert.deepEqual([seen.replay_id, seen.trust.attribution.status, seen.trust.attribution.runner_name, seen.trust.outcome_check],
      [replay.replay_id, "SIGNED", `${agent.name}-runner`, "NOT_CHECKED"]);
    return { attribution: "SIGNED", substituted: replay.boundaries_substituted, host_steps: replay.steps_executed, state_checks: replay.state_checks.length, output: replay.output_check.status };
  });

  await agent.check("checkpoint restoration", async () => {
    const resumed = await agent.cli("host-replay", bad.run_id, ["--checkpoint", agent.checkpoint, "--upload"]);
    assert.deepEqual([resumed.status, resumed.verification], ["MATCHED", "VERIFIED"], JSON.stringify(resumed.divergences));
    assert.ok(resumed.boundaries_substituted < agent.calls.length && resumed.boundaries_substituted > 0);
    return { from: agent.checkpoint, substituted: resumed.boundaries_substituted, host_steps: resumed.steps_executed };
  });

  await agent.check("fork", async () => {
    fork = await agent.cli("host-fork", bad.run_id, ["--checkpoint", agent.checkpoint, "--upload", ...(await agent.mutations(agent.fix))]);
    assert.equal(fork.status, "COMPLETED", JSON.stringify(fork.errors));
    assert.equal(fork.resume_proof.prefix_steps_executed, 0);
    assert.ok(fork.blocked_side_effects > 0);
    const assessed = (await agent.eligibility(bad.run_id)).checkpoints.find((c) => c.checkpoint_id === agent.checkpoint);
    assert.equal(assessed.status, "RESTORABLE");
    assert.equal(assessed.verified_by.kind, "RESUMED_FORK");
    const { comparison } = await ok("POST", "/api/runs/compare", { baseline_run_id: bad.run_id, candidate_run_id: fork.child_artifact.identity.run_id });
    assert.ok(comparison, "no comparison");
    return { child_run_id: fork.child_artifact.identity.run_id, dispositions: fork.call_dispositions.map((d) => `${d.name}: ${d.disposition}`) };
  });

  await agent.check("divergence", async () => {
    const changed = await agent.cli("host-replay", bad.run_id, ["--checkpoint", agent.checkpoint, ...(await agent.mutations(agent.fix))]);
    assert.deepEqual([changed.status, changed.exit_code], ["DIVERGED", 1]);
    const [first] = changed.divergences;
    assert.equal(changed.divergences.length, 1);
    const recorded = (await agent.canonical(bad.run_id)).boundaries[first.boundary_sequence];
    assert.equal(recorded.name, agent.divergesAt);
    return { first: first.divergence_type, at_sequence: first.boundary_sequence, recorded_call: recorded.name, host_step: first.step_index };
  });

  await agent.check("side-effect safety", async () => {
    assert.equal(await agent.writes(), before, "a replay or fork repeated a write");
    assert.equal(fork.live_side_effects_executed, 0);
    return { live_writes_repeated: 0, blocked_in_fork: fork.blocked_side_effects };
  });

  await agent.check("independent evaluation", async () => {
    await ok("POST", "/api/evals/suites", JSON.parse(await readFile(join(agent.dir, "eval-suite.json"), "utf8")));
    assert.equal(evaluationPassed(await agent.evaluate(bad.run_id)), false);
    const candidate = await agent.evaluate(fork.child_artifact.identity.run_id);
    assert.equal(evaluationPassed(candidate), true, JSON.stringify(candidate.results));
    return { failing_run: "fails", forked_fix: "passes" };
  });

  await agent.check("regression gate", async () => {
    const { baseline } = await ok("POST", "/api/baselines", { project_id: projectId, run_id: good.run_id, eval_suite_id: agent.suite, approved_by: "qualification" });
    const gate = async (runId) => (await ok("POST", "/api/regressions/gate", { baseline_id: baseline.baseline_id, candidate_run_id: runId })).exit_code;
    const again = await agent.live({ [agent.policyVariable]: JSON.stringify(agent.fixed) });
    const regressed = await agent.live();
    assert.deepEqual([await gate(again.run_id), await gate(regressed.run_id)], [0, 1]);
    return { fixed: "passes", regressed: "blocked" };
  });

  await agent.check("upload validation", async () => {
    const upload = (change) => {
      const copy = globalThis.structuredClone(replay);
      delete copy.exit_code;
      copy.replay_id = "replay_tampered";
      change(copy);
      return api("POST", `/api/runs/${bad.run_id}/replays`, { replay: copy });
    };
    const attempts = {
      "a call that was never recorded": (r) => { r.boundary_matches[0].boundary_id = "bnd:invented"; },
      "a call left out": (r) => { r.boundary_matches.pop(); r.boundaries_substituted--; },
      "another output": (r) => { r.output_check.recorded_hash = r.output_check.replayed_hash = `sha256:${"0".repeat(64)}`; },
      "another adapter": (r) => { r.host_execution.adapter.adapter_id = "someone.else"; },
      "no state checks": (r) => { r.state_checks = []; },
    };
    for (const [what, change] of Object.entries(attempts)) {
      const res = await upload(change);
      assert.equal(res.status, 422, `${what}: HTTP ${res.status}`);
    }
    const reused = await upload((r) => { r.replay_id = replay.replay_id; r.limitations = ["changed"]; });
    assert.equal(reused.status, 409, "other content under a stored id");
    const unsigned = await api("POST", `/api/runs/${bad.run_id}/replays`, { replay: { ...replay, exit_code: undefined, replay_id: "replay_unsigned" } }, agent.runnerCredential);
    assert.deepEqual([unsigned.status, unsigned.body.errors[0].split(":")[0]], [422, "SIGNATURE_REQUIRED"]);
    return { refused: [...Object.keys(attempts), "other content under a stored id", "an unsigned result from a runner"] };
  });
  agent.failingRun = bad.run_id;
}

/** Cases that must be classified, not passed. */
async function limits(agents) {
  const [triage, , writer] = agents;
  const record = async (name, run) => {
    results.push({ case: name, ...(await run()) });
    console.log(`ok   ${name}`);
  };
  await Promise.all([
    record("a process killed inside a stream", async () => {
      const killed = await writer.live({ WRITER_SCENARIO: "killed" });
      assert.equal(killed.signal, "SIGKILL");
      const eligibility = await writer.eligibility(killed.run_id);
      assert.equal(eligibility.run_status, "running");
      assert.ok(eligibility.limitations.some((l) => l.includes("where the recording stops")));
      const replay = await writer.cli("host-replay", killed.run_id, ["--upload"]);
      assert.deepEqual([replay.status, replay.verification, replay.divergences[0].divergence_type], ["UNSUPPORTED", "UNVERIFIED", "RECORDING_INCOMPLETE"]);
      const recovered = await writer.cli("host-fork", killed.run_id, ["--checkpoint", "after_draft", "--upload", ...(await writer.mutations([]))]);
      assert.equal(recovered.status, "COMPLETED", JSON.stringify(recovered.errors));
      return { replay: "RECORDING_INCOMPLETE", reproduced_calls: replay.boundaries_substituted, recovered_from_checkpoint: "after_draft" };
    }),
    record("redacted input", async () => {
      const run = await triage.live({ TRIAGE_METRICS_CREDENTIAL: `sk-${"a1B2".repeat(8)}` });
      assert.equal((await triage.eligibility(run.run_id)).host_replay, "PARTIAL");
      const env = { REEPROV_HOST_ADAPTER_OPTIONS: JSON.stringify({ metricsCredential: `sk-${"a1B2".repeat(8)}` }) };
      const strict = await triage.cli("host-replay", run.run_id, [], env);
      const partial = await triage.cli("host-replay", run.run_id, ["--allow-partial", "--upload"], env);
      assert.deepEqual([strict.status, strict.divergences[0].divergence_type], ["UNSUPPORTED", "INPUT_UNVERIFIABLE"]);
      assert.deepEqual([partial.status, partial.verification], ["MATCHED", "PARTIALLY_VERIFIED"]);
      return { exact: "INPUT_UNVERIFIABLE", allow_partial: "PARTIALLY_VERIFIED" };
    }),
    record("structure-only capture", async () => {
      const run = await triage.live({ TRIAGE_CONTENT_MODE: "STRUCTURE_ONLY" });
      const eligibility = await triage.eligibility(run.run_id);
      assert.deepEqual([eligibility.host_replay, eligibility.replay_from], ["UNSUPPORTED", []]);
      return { eligibility: "UNSUPPORTED", first_reason: eligibility.reasons[0] };
    }),
    record("another project's key", async () => {
      const foreign = await globalThis.fetch(`${studio.url}/api/runs/${triage.failingRun}/checkpoints`, {
        method: "POST", headers: { "content-type": "application/json", "x-reeprov-key": writer.key },
        body: JSON.stringify({ kind: "register", checkpoint_id: "x", step_id: "s", resume_step_index: 0, boundary_cursor: 0, state: {}, adapter: { adapter_id: "a", adapter_version: "1" } }),
      });
      assert.equal(foreign.status, 404);
      for (const path of ["replay-eligibility", "checkpoints", "replays", "canonical"]) {
        assert.ok([401, 403].includes((await api("GET", `/api/runs/${triage.failingRun}/${path}`, undefined, writer.key)).status), path);
      }
      return { register: 404, read_with_ingest_key: "refused" };
    }),
  ]);
  // Shares the writer's mutation file and outbox with nobody: runs after the group.
  await record("a write without an answer", async () => {
    const run = await writer.live({ WRITER_SCENARIO: "uncertain-publish" });
    assert.equal(run.output.publication, "unknown");
    const writes = await writer.writes();
    const replay = await writer.cli("host-replay", run.run_id, ["--upload"]);
    assert.equal(replay.status, "MATCHED", JSON.stringify(replay.divergences));
    assert.ok(replay.limitations.some((l) => l.includes("'publish_article' took effect outside the agent is unknown")));
    assert.equal(await writer.writes(), writes);
    return { replay: replay.verification, limitation: "outcome unknown" };
  });
}

async function main() {
  const agents = AGENTS.map((spec) => new Agent(spec));
  const install = async () => {
    const tarball = await packTypescriptSdk(join(work, "sdk"));
    await Promise.all([...agents.map((a) => a.name), "minimal-host-adapter"].map(async (name) => {
      await cp(join(root, "examples/external-agents", name), join(work, name), { recursive: true });
      await exec("npm", ["install", "--silent", "--offline", "--no-audit", "--no-fund", tarball], { cwd: join(work, name) });
    }));
  };
  await Promise.all([install(), studio.start()]);

  const contracts = await ok("GET", "/api/contracts");
  assert.equal(contracts.host.contract_version, "1.0");

  const minimal = new Agent({ name: "minimal-host-adapter", env: {}, key: undefined });
  await Promise.all([...agents, minimal].map((agent) => agent.setUp()));
  await Promise.all([
    ...agents.map(qualify),
    (async () => {
      const { stdout } = await exec(process.execPath, [join(root, "bin/reeprov.mjs"), "host-describe", "--adapter", minimal.adapter, "--json"], { cwd: work, env: cleanEnv({}) });
      assert.equal(JSON.parse(stdout).compatible, true);
      const replay = await minimal.cli("host-replay", (await minimal.live()).run_id, ["--upload"]);
      assert.deepEqual([replay.status, replay.verification], ["MATCHED", "VERIFIED"]);
      results.push({ case: "the minimal adapter", replay: "VERIFIED" });
      console.log("ok   the minimal adapter");
    })(),
  ]);
  await limits(agents);

  await studio.kill();
  // With a database, the server's own disk may go with it.
  if (databaseUrl) await rm(store, { recursive: true, force: true });
  await studio.start();
  await Promise.all(agents.map((agent) => agent.check("replay after a server crash", async () => {
    const replay = await agent.cli("host-replay", agent.failingRun, ["--checkpoint", agent.checkpoint, "--upload"]);
    assert.deepEqual([replay.status, replay.verification], ["MATCHED", "VERIFIED"]);
    const { replays } = await ok("GET", `/api/runs/${agent.failingRun}/replays`);
    assert.equal(replays.length, 3);
    return { stored_replays: replays.length };
  })));
  const [gone, kept] = agents;
  await ok("DELETE", `/api/projects/${gone.projectId}?confirmation=${gone.projectId}`);
  assert.equal((await api("GET", `/api/runs/${gone.failingRun}/replay-eligibility`)).status, 404);
  assert.equal((await kept.eligibility(kept.failingRun)).host_replay, "STRICT");
  results.push({ case: "deleting one project", deleted: "its run is gone", other_project: "still replayable" });
  console.log("ok   deleting one project");
  return agents;
}

let failure;
let agents = [];
try {
  agents = await main();
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await studio.kill();
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const report = {
  result: failure ? "fail" : "pass",
  backend: databaseUrl ? "postgres" : "file",
  finished_at: new Date().toISOString(),
  node: process.version,
  agents: Object.fromEntries(agents.map((a) => [a.name, a.matrix])),
  cases: results,
  ...(failure ? { error: String(failure.message ?? failure).slice(0, 500) } : {}),
};
if (process.env.REPLAY_EVIDENCE) {
  await mkdir(dirname(process.env.REPLAY_EVIDENCE), { recursive: true });
  await writeFile(process.env.REPLAY_EVIDENCE, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(`replay qualification on ${report.backend}: ${report.result}`);
process.exitCode = failure ? 1 : 0;
