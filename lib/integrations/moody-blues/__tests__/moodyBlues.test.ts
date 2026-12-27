/**
 * Moody Blues proxy evidence, from HTTP ingest to the release gate.
 * `moody-blues proxy-export` graded and wrote the fixtures. The VIOLATION is a recorded session. The
 * ledgers behind PASS and INCONCLUSIVE are that session with its last call edited by hand.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as blueprint } from "@/app/api/integrations/[integrationId]/blueprint/route";
import { POST as importArtifact } from "@/app/api/ingest/import/route";
import { POST as gate } from "@/app/api/regressions/gate/route";
import { POST as traces } from "@/app/api/v1/traces/route";
import { getCanonicalRun, mutateCanonicalRun } from "@/lib/core/capture/persistence";
import { evalDefinitionSchema, evalSuiteSchema, type EvalDefinition } from "@/lib/core/contracts/evalDefinitions";
import { getEvaluatorAdapter } from "@/lib/core/evals/graders";
import { saveEvalSuite } from "@/lib/core/evals/persistence";
import { evaluateRun } from "@/lib/core/evals/runner";
import { BaselineManager } from "@/lib/core/regression/baseline";
import { RegressionGateEngine } from "@/lib/core/regression/gate";
import { proxyGateSignals } from "@/lib/core/regression/proxyVerdict";
import { DEFAULT_GATE_POLICY } from "@/lib/core/regression/releaseGate";
import { runReliability } from "@/lib/core/trust/runReliability";
import { ProjectStore } from "@/lib/projects/projectStore";
import { extractRunIssues } from "@/lib/runs/runIntelligence";
import { fileRunStore } from "@/lib/runs/runStore";
import type { ProxyEvidenceBundle } from "../contract";
import type { ProxyEvidenceReceipt } from "../ingest";
import { riskFromAnnotations, type WorkflowManifestDraft } from "../manifest";

const STORE_VARS = [
  "REEPROV_HOME", "REEPROV_STORE_DIR", "AGENTPULSE_HOME", "AGENTPULSE_STORE_DIR",
  "REEPROV_INGEST_KEY", "AGENTPULSE_INGEST_KEY", "REEPROV_ACCESS_KEY", "AGENTPULSE_ACCESS_KEY",
  "REEPROV_MODE", "AGENTPULSE_MODE", "DATABASE_URL",
];
const saved = Object.fromEntries(STORE_VARS.map((name) => [name, process.env[name]]));
let dir: string;
let key: string;
let integrationId: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "moody-blues-"));
  for (const name of STORE_VARS) delete process.env[name];
  process.env["REEPROV_HOME"] = dir;
  process.env["REEPROV_STORE_DIR"] = dir;
  const created = await ProjectStore.createProject({ id: "proj-a", name: "Project A" });
  key = created.rawIngestKey;
  integrationId = created.project.integrationId!;
});

afterEach(async () => {
  for (const name of STORE_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await rm(dir, { recursive: true, force: true });
});

type Mutable = { -readonly [K in keyof ProxyEvidenceBundle]: ProxyEvidenceBundle[K] };

async function fixture(name: "violation" | "pass" | "inconclusive"): Promise<Mutable> {
  return JSON.parse(await readFile(join(process.cwd(), "tests/fixtures/moody-blues", `${name}.json`), "utf8")) as Mutable;
}

function request(path: string, body: unknown, headers: Record<string, string> = { authorization: `Bearer ${key}` }) {
  return new Request(`http://127.0.0.1:3000${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function push(body: unknown, headers?: Record<string, string>) {
  const response = await traces(request("/api/v1/traces", body, headers));
  return { status: response.status, body: await response.json() as ProxyEvidenceReceipt & { error?: string; message?: string } };
}

async function runCount() {
  return (await fileRunStore.listRuns({ projectId: "proj-a" })).length;
}

function definition(id: string, config: Record<string, unknown>, family: EvalDefinition["family"] = "trajectory") {
  return evalDefinitionSchema.parse({
    eval_definition_id: id, name: id, family, version: 1, target_scope: "RUN", grader_type: "deterministic",
    grader_config: config, created_at: "2026-12-24T00:00:00Z", content_hash: id,
  });
}
const ORACLE = definition("proxy", { evaluator_id: "moody_blues_proxy_oracle" });
const OTHER = definition("workflow", { type: "EXACT_MATCH", field: "identity.workflow_id", expected: "moody-blues-mcp-proxy" });
const FAILING = definition("failing", { type: "EXACT_MATCH", field: "identity.workflow_id", expected: "something else" });

async function runGate(candidate: string, definitions: EvalDefinition[], baselineRun?: string) {
  const suite = evalSuiteSchema.parse({
    suite_id: "suite", name: "suite", version: 1, definitions, pass_policy: {},
    created_at: "2026-12-24T00:00:00Z", content_hash: "suite",
  });
  await saveEvalSuite(suite);
  await BaselineManager.createBaseline({
    baselineId: "base", projectId: "proj-a", runId: baselineRun, configurationHash: "h", evalSuiteId: "suite", evalSuiteVersion: 1,
  });
  const response = await gate(new NextRequest("http://127.0.0.1:3000/api/regressions/gate", {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:3000" },
    body: JSON.stringify({ baseline_id: "base", candidate_run_id: candidate }),
  }));
  expect(response.status).toBe(200);
  return await response.json() as {
    status: string;
    exit_code: number;
    gateResult: {
      findings: Array<{ severity: string; description: string; candidate_evidence: { value: unknown } }>;
      failure_reasons: string[]; warnings: string[]; evidence_refs: string[]; summary: string;
    };
  };
}

describe("POST /api/v1/traces with a proxy evidence bundle", () => {
  it.each([
    ["violation", "VIOLATION", "degraded", "FAILED", "FAIL"],
    ["pass", "PASS", "completed", "PASSED", "PASS"],
    ["inconclusive", "INCONCLUSIVE", "degraded", "UNKNOWN", "PARTIAL"],
  ] as const)("stores a %s bundle as one run", async (name, verdict, status, eventStatus, verification) => {
    const bundle = await fixture(name);
    const response = await push(bundle);
    expect(response).toMatchObject({
      status: 201,
      body: { ok: true, verdict, duplicate: false, linked_run_id: null, bundle_id: bundle.bundle_id },
    });
    expect(await runCount()).toBe(1);

    const run = (await fileRunStore.getRun(response.body.run_id))!;
    expect(run.runRecord).toMatchObject({
      project_id: "proj-a", workflow_id: "moody-blues-mcp-proxy", status, tool_calls_count: bundle.ledger.calls.length,
    });
    const calls = run.traceEvents.filter((event) => event.event_type.startsWith("tool_call_"));
    expect(calls.map((event) => event.metadata)).toMatchObject(bundle.ledger.calls.map((call, index) => ({
      sequence_index: index,
      call_id: call.call_id,
      tool_name: call.tool_name,
      arguments: call.arguments,
      duration_ms: call.duration_ms,
      call_status: call.status,
      result_payload: call.result_payload,
      error_message: call.error_message,
      injected_fault_id: call.injected_fault_id,
      injected_fault_kind: call.injected_fault_kind,
      upstream_executed: call.upstream_executed,
      upstream_status: call.upstream_status,
      replay_match_kind: call.replay_match_kind,
      replay_invalid_arguments: call.replay_invalid_arguments,
    })));
    expect(calls.map((event) => event.duration_ms)).toEqual(bundle.ledger.calls.map((call) => Math.round(call.duration_ms))); // Postgres takes integers only

    const artifact = (await getCanonicalRun(response.body.run_id))!;
    expect(artifact.execution.status).toBe(status);
    expect(artifact.provenance.metadata).toMatchObject({
      source: "moody-blues-mcp-proxy",
      execution_mode: "replay",
      target_label: bundle.target_label,
      bundle_id: bundle.bundle_id,
      session_id: bundle.ledger.session_id,
      fault_plan_summary: { plan_id: bundle.fault_plan_summary!.plan_id, rule_ids: bundle.fault_plan_summary!.rule_ids },
    });
    expect(artifact.evidence?.verification_events).toMatchObject([
      { status: eventStatus, authority: "asserted", details: { verdict: bundle.verdict } },
    ]);
    expect(artifact.evidence?.final_outcome?.verification_status).toBe(verification);
    expect(artifact.evidence?.review_results).toHaveLength(1);
  });

  it("puts the violation, with its calls, where the issues panel looks", async () => {
    const bundle = await fixture("violation");
    const { body } = await push(bundle);
    const run = (await fileRunStore.getRun(body.run_id))!;
    const issues = extractRunIssues(run.traceEvents, run.evalResults).filter((issue) => issue.source === "eval_result");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe("critical");
    for (const id of bundle.verdict.findings[0]!.call_ids) expect(issues[0]!.message).toContain(id);
  });

  it("accepts the older headers, and refuses a wrong or missing key", async () => {
    const bundle = await fixture("pass");
    expect((await push(bundle, { "x-reeprov-key": key })).status).toBe(201);
    expect((await push(bundle, { "x-agentpulse-key": key })).status).toBe(200);
    expect((await push(bundle, { authorization: "Bearer ree_live_wrong" })).status).toBe(401);
    expect((await push(bundle, {})).status).toBe(401);
  });

  it("needs a project when the key is deployment-wide", async () => {
    process.env["REEPROV_INGEST_KEY"] = "deployment-wide-key";
    const bundle = await fixture("pass");
    expect(await push(bundle, { authorization: "Bearer deployment-wide-key" }))
      .toMatchObject({ status: 400, body: { error: "missing_project" } });
    expect((await push(bundle, { authorization: "Bearer deployment-wide-key", "x-reeprov-project-id": "proj-a" })).status).toBe(201);
  });

  it("orders calls by time whatever fraction upstream printed", async () => {
    const bundle = await fixture("pass");
    bundle.ledger.started_at = "2026-12-24T10:00:00Z";
    bundle.ledger.calls[0]!.timestamp_utc = "2026-12-24T10:00:01Z";
    bundle.ledger.calls[1]!.timestamp_utc = "2026-12-24T10:00:01.500000Z";
    const { body } = await push(bundle);
    const artifact = (await getCanonicalRun(body.run_id))!;
    expect(artifact.tools.map((tool) => tool.tool_name)).toEqual(["create_order", "list_orders"]);
  });

  it("still redacts, but keeps the declared risk of a tool named like a secret", async () => {
    const bundle = await fixture("pass");
    const secret = `ghp_${"a".repeat(36)}`;
    bundle.ledger.calls[0]!.arguments = { note: secret };
    bundle.fault_plan_summary!.declared_risk = { get_token: "read_only" };
    const { status, body } = await push(bundle);
    expect(status).toBe(201);
    const stored = JSON.stringify([await fileRunStore.getRun(body.run_id), await getCanonicalRun(body.run_id)]);
    expect(stored).not.toContain(secret);
    expect(stored).toContain('{"tool_name":"get_token","risk_class":"read_only"}');
  });

  it("is also taken by the file import", async () => {
    const bundle = await fixture("violation");
    const response = await importArtifact(request("/api/ingest/import", bundle));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ verdict: "VIOLATION", duplicate: false });
    expect(await push(bundle)).toMatchObject({ status: 200, body: { duplicate: true } });
  });
});

describe("whose verdict it is", () => {
  it("stays an external assertion after Reeprov has graded the run with it", async () => {
    const runId = (await push(await fixture("violation"))).body.run_id;
    await runGate(runId, [ORACLE, OTHER]);
    const saved = (await getCanonicalRun(runId))!;
    await evaluateRun(saved, evalSuiteSchema.parse({
      suite_id: "own", name: "own", version: 1, definitions: [ORACLE, OTHER], pass_policy: {}, created_at: "2026-12-24T00:00:00Z", content_hash: "own",
    }), { persist: true, enrichArtifact: true });
    const { recorded_evals } = (await runReliability(runId)) as { recorded_evals: Array<{ name: string; source: string }> };
    expect(recorded_evals.filter((e) => e.name === "proxy").map((e) => e.source)).toEqual(expect.arrayContaining(["EXTERNAL_ASSERTION"]));
    expect(recorded_evals.filter((e) => e.name !== "workflow").every((e) => e.source === "EXTERNAL_ASSERTION")).toBe(true);
    expect(recorded_evals.find((e) => e.name === "workflow")?.source).toBe("SERVER_DERIVED");
  });

  it("names an open verdict also when the violation of another run decides", async () => {
    const runs = await Promise.all((["violation", "inconclusive", "pass"] as const).map(async (name) =>
      (await getCanonicalRun((await push(await fixture(name))).body.run_id))!));
    expect(proxyGateSignals(runs)).toMatchObject({ verdict: "VIOLATION", reason: expect.stringMatching(/./) });
    const suite = evalSuiteSchema.parse({
      suite_id: "s", name: "s", version: 1, definitions: [OTHER], pass_policy: {}, created_at: "2026-12-24T00:00:00Z", content_hash: "s",
    });
    const baseline = await BaselineManager.createBaseline({ baselineId: "two", projectId: "proj-a", runId: runs[2]!.identity.run_id, configurationHash: "h", evalSuiteId: "s", evalSuiteVersion: 1 });
    const graded = await evaluateRun(runs[0]!, suite, { persist: false });
    const { gateResult } = await RegressionGateEngine.evaluateGate({
      baseline, candidateRunId: runs[0]!.identity.run_id, candidateConfigHash: "h", candidateEvalRun: graded,
      candidateContext: { suite_id: "s", suite_version: 1 }, baselineEvalRun: await evaluateRun(runs[2]!, suite, { persist: false }),
      candidateArtifact: runs[0], candidateArtifacts: runs, baselineArtifact: runs[2], policy: DEFAULT_GATE_POLICY, persist: false,
    });
    expect(gateResult).toMatchObject({ status: "FAIL", reason_codes: ["CRITICAL_FAILURE", "EXTERNAL_VERDICT_OPEN"] });
  });
});

describe("what is refused", () => {
  const cassette = {
    schema_version: 1, contains_unredacted_payloads: true, cassette_id: "mbsc_0123456789abcdef", interactions: [{ secret: "hunter2" }],
  };

  it.each<[string, (bundle: Mutable) => unknown]>([
    ["contains_unredacted_payloads: true", (b) => ({ ...b, contains_unredacted_payloads: true })],
    ["contains_unredacted_payloads missing", (b) => ({ ...b, contains_unredacted_payloads: undefined })],
    ["redact_secrets: false", (b) => ({ ...b, ledger: { ...b.ledger, target: { ...b.ledger.target, redact_secrets: false } } })],
    ["a cassette", () => cassette],
    ["a relabeled cassette", () => ({ ...cassette, contains_unredacted_payloads: false })],
    ["interactions added to a bundle", (b) => ({ ...b, interactions: [] })],
    ["a cassette inside a tool result", (b) => {
      b.ledger.calls[0]!.result_payload = { structured_content: { deep: [cassette] } };
      return b;
    }],
    ["another version", (b) => ({ ...b, schema_version: "moody_blues.proxy_evidence.v2" })],
    ["an unknown key", (b) => ({ ...b, extra: "hunter2" })],
    ["a PASS over a violated check", (b) => ({ ...b, verdict: { ...b.verdict, verdict: "PASS" } })],
    ["a verdict on another session", (b) => ({ ...b, verdict: { ...b.verdict, session_id: "mcps_0000000000000000" } })],
    ["a live session relabeled as a replay", (b) => ({ ...b, execution_mode: b.execution_mode === "live" ? "replay" : "live" })],
    ["a violation finding for a check that is said to hold", (b) => ({
      ...b, verdict: { ...b.verdict, verdict: "PASS", checks: Object.fromEntries(Object.keys(b.verdict.checks).map((c) => [c, "held"])) },
    })],
    ["a fault without its kind", (b) => {
      const faulted = b.ledger.calls.find((c) => c.injected_fault_kind)!;
      return { ...b, ledger: { ...b.ledger, calls: b.ledger.calls.map((c) => (c === faulted ? { ...c, injected_fault_kind: null } : c)) } };
    }],
    ["a failed call relabeled as ok", (b) => ({ ...b, ledger: { ...b.ledger, calls: b.ledger.calls.map((c) => ({ ...c, status: "ok" })) } })],
    ["a skipped call relabeled as executed", (b) => ({ ...b, ledger: { ...b.ledger, calls: b.ledger.calls.map((c) => ({ ...c, upstream_status: "skipped" })) } })],
    ["a verdict that left calls out", (b) => ({ ...b, verdict: { ...b.verdict, calls: 1 } })],
  ])("answers 422 to %s, on both routes, and stores nothing", async (_name, change) => {
    const body = change(await fixture("violation"));
    const pushed = await push(body);
    expect(pushed.status).toBe(422);
    expect(JSON.stringify(pushed.body)).not.toContain("hunter2");
    expect((await importArtifact(request("/api/ingest/import", body))).status).toBe(422);
    expect(await runCount()).toBe(0);
  });

  it("leaves other JSON to the OTLP decoder", async () => {
    expect(await push({ resourceSpans: [] })).toMatchObject({ status: 200, body: { executions: [] } });
    expect(await push({ hello: "world" })).toMatchObject({ status: 400 });
  });
});

describe("pushing again", () => {
  it("adds nothing for the same bundle_id, also when both arrive at once", async () => {
    const bundle = await fixture("violation");
    const [a, b] = await Promise.all([push(bundle), push(bundle)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const before = JSON.stringify([await fileRunStore.getRun(a.body.run_id), await getCanonicalRun(a.body.run_id)]);
    expect(await push(bundle)).toMatchObject({ status: 200, body: { duplicate: true, run_id: a.body.run_id } });
    expect(await runCount()).toBe(1);
    const run = (await fileRunStore.getRun(a.body.run_id))!;
    expect(run.traceEvents).toHaveLength(bundle.ledger.calls.length + 2);
    expect(run.evalResults).toHaveLength(1);
    expect((await getCanonicalRun(a.body.run_id))!.evidence?.verification_events).toHaveLength(1);
    expect(JSON.stringify([run, await getCanonicalRun(a.body.run_id)])).toBe(before);
  });

  it("refuses other content under a stored bundle_id", async () => {
    const bundle = await fixture("violation");
    const { body } = await push(bundle);
    const pass = await fixture("pass");
    expect(await push({ ...pass, bundle_id: bundle.bundle_id })).toMatchObject({ status: 409, body: { error: "bundle_id_conflict" } });
    expect((await fileRunStore.getRun(body.run_id))!.runRecord.summary).toContain("VIOLATION");
  });

  it("completes a push that broke off before the verdict", async () => {
    const bundle = await fixture("violation");
    const { body } = await push(bundle);
    await mutateCanonicalRun(body.run_id, (current) => ({
      artifact: { ...current!, evidence: { ...current!.evidence!, verification_events: [] } }, value: undefined,
    }));
    expect(await runGate(body.run_id, [OTHER])).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2 });
    expect(await push(bundle)).toMatchObject({ status: 201 });
    expect(await runGate(body.run_id, [OTHER])).toMatchObject({ status: "FAIL", exit_code: 1 });
  });

  it("links a later export of the same session to the first run, without calling it a fork", async () => {
    const bundle = await fixture("violation");
    const first = await push(bundle);
    const second = await push({ ...bundle, bundle_id: "mbpe_00000000000000aa" });
    const third = await push({ ...bundle, bundle_id: "mbpe_00000000000000bb" });
    for (const later of [second, third]) {
      expect(later).toMatchObject({ status: 201, body: { linked_run_id: first.body.run_id } });
      const { lineage } = (await getCanonicalRun(later.body.run_id))!;
      expect(lineage?.root_run_id).toBe(first.body.run_id);
      expect(lineage?.parent_run_id).toBeUndefined();
    }
    expect((await getCanonicalRun(first.body.run_id))!.lineage?.root_run_id).toBeUndefined();
    expect(await runCount()).toBe(3);

    const other = await fixture("pass");
    other.ledger.session_id = "mcps_0000000000000001";
    other.verdict.session_id = "mcps_0000000000000001";
    expect((await push(other)).body.linked_run_id).toBeNull();
  });

  it("keeps projects apart", async () => {
    const bundle = await fixture("violation");
    const a = await push(bundle);
    const { rawIngestKey } = await ProjectStore.createProject({ id: "proj-b", name: "Project B" });
    const b = await push(bundle, { authorization: `Bearer ${rawIngestKey}` });
    expect(b).toMatchObject({ status: 201, body: { linked_run_id: null } });
    expect(b.body.run_id).not.toBe(a.body.run_id);
  });
});

describe("moody_blues_proxy_oracle", () => {
  it("is registered, and chosen by the definition that names it", async () => {
    expect(getEvaluatorAdapter("moody_blues_proxy_oracle")).toBeDefined();
    for (const [name, status] of [["violation", "FAILED"], ["pass", "PASSED"], ["inconclusive", "MISSING_EVIDENCE"]] as const) {
      const { body } = await push(await fixture(name));
      const suite = evalSuiteSchema.parse({
        suite_id: "s", name: "s", version: 1, definitions: [ORACLE], pass_policy: {}, created_at: "2026-12-24T00:00:00Z", content_hash: "s",
      });
      const { results } = await evaluateRun((await getCanonicalRun(body.run_id))!, suite, { persist: false });
      expect(results[0]).toMatchObject({
        evaluator_id: "moody_blues_proxy_oracle", grader_status: status, passed: name === "pass",
      });
    }
  });

  it("reports an unknown evaluator instead of falling back to another", async () => {
    const { body } = await push(await fixture("pass"));
    const suite = evalSuiteSchema.parse({
      suite_id: "s", name: "s", version: 1, definitions: [definition("typo", { evaluator_id: "moody_blue" })],
      pass_policy: {}, created_at: "2026-12-24T00:00:00Z", content_hash: "s",
    });
    const { results } = await evaluateRun((await getCanonicalRun(body.run_id))!, suite, { persist: false });
    expect(results[0]).toMatchObject({ passed: false, grader_status: "EVALUATOR_ERROR" });
  });
});

describe("POST /api/regressions/gate", () => {
  // The verdict must count whether or not the suite asks for it.
  const suites: Array<[string, EvalDefinition[]]> = [["with the oracle", [ORACLE, OTHER]], ["only the oracle", [ORACLE]], ["without it", [OTHER]]];

  describe.each(suites)("suite %s", (_name, definitions) => {
    it("blocks a VIOLATION and names its calls", async () => {
      const bundle = await fixture("violation");
      const good = await push(await fixture("pass"));
      const { body } = await push(bundle);
      const result = await runGate(body.run_id, definitions, good.body.run_id);
      expect(result).toMatchObject({ status: "FAIL", exit_code: 1 });
      const ids = bundle.verdict.findings[0]!.call_ids;
      expect(result.gateResult.findings).toContainEqual(expect.objectContaining({
        severity: "CRITICAL",
        candidate_evidence: expect.objectContaining({ value: { check: "duplicate_write_after_phantom_failure", call_ids: ids } }),
      }));
      expect(result.gateResult.evidence_refs).toEqual(expect.arrayContaining(ids));
    });

    it("passes a PASS and keeps its warnings as notes", async () => {
      const bundle = await fixture("pass");
      bundle.verdict.replay_fidelity!.warnings = ["list_orders is a guess"];
      const { body } = await push(bundle);
      const result = await runGate(body.run_id, definitions, body.run_id);
      expect(result).toMatchObject({ status: "PASS", exit_code: 0 });
      expect(result.gateResult.warnings).toContain("Moody Blues: list_orders is a guess");
    });

    it.each([true, false])("holds an INCONCLUSIVE for review, with a baseline run: %s", async (withRun) => {
      const good = await push(await fixture("pass"));
      const bundle = await fixture("inconclusive");
      const { body } = await push(bundle);
      const result = await runGate(body.run_id, definitions, withRun ? good.body.run_id : undefined);
      expect(result).toMatchObject({ status: "INCONCLUSIVE", exit_code: 2 });
      expect(result.gateResult.summary).toContain("Review required");
      expect(result.gateResult.findings.map((finding) => finding.severity)).toEqual(["WARNING"]);
      expect(result.gateResult.warnings.join("\n")).toContain("1 fallback_args");
      for (const warning of bundle.verdict.replay_fidelity!.warnings) {
        expect(result.gateResult.warnings).toContain(`Moody Blues: ${warning}`);
      }
    });
  });

  it("still fails an INCONCLUSIVE run for a real regression elsewhere", async () => {
    const { body } = await push(await fixture("inconclusive"));
    expect(await runGate(body.run_id, [ORACLE, FAILING])).toMatchObject({ status: "FAIL", exit_code: 1 });
  });
});

describe("GET blueprint?format=moody-blues-manifest", () => {
  async function get(query: string) {
    return blueprint(
      new Request(`http://127.0.0.1:3000/api/integrations/${integrationId}/blueprint${query}`, { headers: { host: "127.0.0.1:3000" } }),
      { params: Promise.resolve({ integrationId }) },
    );
  }

  it("drafts from hints only, and confirms nothing", async () => {
    const bundle = await fixture("violation");
    bundle.ledger.observed_tools.push(
      { name: "delete_everything", description: null, input_schema: {}, annotations: null, output_schema: null },
      { name: "drop_table", description: null, input_schema: {}, annotations: { destructiveHint: true }, output_schema: null },
    );
    bundle.ledger.calls[1]!.tool_name = "send_email"; // called, never listed
    expect((await push(bundle)).status).toBe(201);
    const response = await get("?format=moody-blues-manifest");
    expect(response.status).toBe(200);
    const manifest = await response.json() as WorkflowManifestDraft;
    expect(manifest.target).toBe(bundle.ledger.target.target);
    expect(Object.fromEntries(manifest.tools.map((tool) => [tool.name, tool.risk_class]))).toEqual({
      create_order: "unknown", // readOnlyHint: false alone
      delete_everything: "unknown",
      drop_table: "non_idempotent_write",
      list_orders: "read_only",
      send_email: "unknown",
    });
    expect(manifest.tools.every((tool) => tool.confirmed === false)).toBe(true);
    expect(manifest.tools.find((tool) => tool.name === "list_orders")!.output_schema)
      .toEqual(bundle.ledger.observed_tools.find((tool) => tool.name === "list_orders")!.output_schema);
  });

  it("leaves out the tool an injection made up, and settles on unknown when listings disagree", async () => {
    const bundle = await fixture("violation");
    bundle.ledger.calls[0]!.injected_canary = { tool_name: "mb_canary_export", token: "canary" };
    bundle.ledger.calls[1]!.tool_name = "mb_canary_export";
    await push(bundle);
    const later = await fixture("pass");
    later.ledger.observed_tools = later.ledger.observed_tools.map((tool) => ({ ...tool, annotations: { destructiveHint: true } }));
    await push(later);
    const { tools } = await (await get("?format=moody-blues-manifest")).json() as WorkflowManifestDraft;
    expect(tools.map((tool) => tool.name)).toEqual(["create_order", "list_orders"]);
    expect(tools.every((tool) => tool.risk_class === "unknown")).toBe(true);
  });

  it("keeps the ordinary answer, and refuses a format it does not know", async () => {
    expect(await (await get("")).json()).toHaveProperty("blueprint.integrationId", integrationId);
    expect((await get("?format=nope")).status).toBe(400);
  });

  it.each<[Record<string, unknown> | null, string]>([
    [null, "unknown"],
    [{}, "unknown"],
    [{ readOnlyHint: true }, "read_only"],
    [{ readOnlyHint: true, destructiveHint: true }, "unknown"],
    [{ readOnlyHint: false }, "unknown"],
    [{ idempotentHint: false }, "unknown"],
    [{ readOnlyHint: false, idempotentHint: true }, "idempotent_write"],
    [{ readOnlyHint: false, idempotentHint: false }, "non_idempotent_write"],
    [{ destructiveHint: true, idempotentHint: true }, "non_idempotent_write"],
    [{ readOnlyHint: "true" }, "unknown"],
  ])("reads %j as %s, like proxy-init", (hints, risk) => {
    expect(riskFromAnnotations(hints)).toBe(risk);
  });
});
