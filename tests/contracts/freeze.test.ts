/**
 * The public contracts of API version 1 are what docs/contracts/frozen.json says.
 * Additions: `npm run contracts:freeze` records them. A change that breaks a client
 * is refused there too; docs/architecture/api-stability.md says what it takes.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { describeApi } from "@/lib/api/publicApi";
import { ROUTE_SECURITY_INVENTORY } from "@/lib/auth/routeInventory";
import { issueCredential } from "@/lib/auth/projectCredentials";
import { resultEnvelopeSchema, signedEnvelopeSchema } from "@/lib/core/attestation/envelope";
import { BOUNDARY_CONTRACT_VERSION, BOUNDARY_FIELD_ALIASES } from "@/lib/core/capture/boundaryContract";
import { evalDatasetSchema, evalSuiteSchema, evaluationRunSchema } from "@/lib/core/contracts/evalDefinitions";
import { GATE_EXIT_CODE, gateReasonSchema, regressionBaselineSchema, regressionGateArtifactSchema, regressionGatePolicySchema, regressionGateResultSchema } from "@/lib/core/contracts/regression";
import { runArtifactSchema } from "@/lib/core/contracts/runArtifact";
import { replayResultSchema } from "@/lib/core/replay/contracts";
import { archiveSchema } from "@/lib/projects/portability/format";
import { traceEventSchema } from "@/lib/proof-layer/schemas";
import { EXIT, NO_DECISION } from "@/integrations/ci/reeprov-gate.mjs";
import { newProject, OWNER, recordRun, replayOf, signReplay, startBackend, stopBackend, uploadReplay, unique } from "../s29/helpers";
import { datasetProject } from "../s32/helpers";
import { breaking, surfaceOfSchema, surfaceOfValue, type Direction, type Surface } from "./compatibility";

const FROZEN = join(process.cwd(), "docs/contracts/frozen.json");
const SCHEMAS: Record<string, { schema: Parameters<typeof surfaceOfSchema>[0]; direction: Direction }> = {
  trace_event: { schema: traceEventSchema, direction: "both" },
  run_artifact: { schema: runArtifactSchema, direction: "both" },
  replay_result: { schema: replayResultSchema, direction: "both" },
  result_envelope: { schema: resultEnvelopeSchema, direction: "both" },
  signed_result: { schema: signedEnvelopeSchema, direction: "both" },
  project_archive: { schema: archiveSchema, direction: "both" },
  evaluation_suite: { schema: evalSuiteSchema, direction: "both" },
  evaluation_dataset: { schema: evalDatasetSchema, direction: "both" },
  evaluation_run: { schema: evaluationRunSchema, direction: "both" },
  gate_policy: { schema: regressionGatePolicySchema, direction: "both" },
  baseline: { schema: regressionBaselineSchema, direction: "both" },
  gate_result: { schema: regressionGateResultSchema, direction: "both" },
  gate_artifact: { schema: regressionGateArtifactSchema, direction: "read" },
};

interface Frozen {
  about: string;
  versions: Record<string, unknown>;
  endpoints: string[];
  credentials: Record<string, string[]>;
  gate: { exit_codes: Record<string, number>; no_decision: number; reason_codes: string[] };
  boundary_fields: Record<string, readonly string[]>;
  answers: Record<string, Surface>;
  schemas: Record<string, Surface>;
  typescript: Record<string, string>;
  python: Record<string, string>;
  cli: string[];
}

/** Explanations inside answers that people read. They can change, so they are not promised. */
const EXPLANATIONS = /^\$\.(report|(gateResult|gate_result)\.comparability\.dimensions)\b/;
/** One line for each list of words, so that a change is easy to review. */
const print = (value: unknown) => `${JSON.stringify(value, null, 1).replace(/\[\s+("(?:[^"\\]|\\.)*"(?:,\s+"(?:[^"\\]|\\.)*")*)\s+\]/g, (_, items: string) => `[${items.replace(/,\s+/g, ", ")}]`)}\n`;

/** Commands that the developer guide names. Others may change. */
const COMMANDS = ["--version", "start", "host-replay", "host-fork", "host-describe", "runner-key create", "runner-key register", "credentials issue", "credentials list", "credentials revoke", "storage verify", "project export", "project import", "dataset show", "dataset release", "gate"];

async function answers(): Promise<Record<string, Surface>> {
  const { requests } = JSON.parse(readFileSync(join(process.cwd(), "docs/contracts/http-requests.json"), "utf8")) as {
    requests: Array<{ name: string; method: string; path: string; key?: string; status: number; body?: unknown }>;
  };
  const server = await startBackend(false);
  try {
    const project = await newProject("frozen");
    const run = await recordRun(project);
    const replay = await replayOf(run);
    await uploadReplay(run.identity.run_id, replay, await signReplay(project, run, replay));
    const graded = await datasetProject(project.id);
    const [good, bad] = [await graded.candidate({ a: "high", b: "low" }), await graded.candidate({ a: "low" })];
    const key = async (role: "read" | "runner" | "gate", includeContent = false) => (await issueCredential({ projectId: project.id, role, label: "t", includeContent })).key;
    const keys: Record<string, string> = { owner: OWNER, ingest: project.ingestKey, read: await key("read"), content: await key("read", true), runner: await key("runner"), gate: await key("gate") };
    const names: Record<string, string> = {
      project: project.id, run: run.identity.run_id, newRun: unique("run_new"), failedRun: unique("run_failed"), suite: graded.suiteId, dataset: graded.datasetId, baseline: graded.baselineId,
      caseRunA: good[0]!.run_id, caseRunB: good[1]!.run_id, badRunA: bad[0]!.run_id,
    };
    const fill = (text: string) => text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => names[name] ?? expect.fail(`no value for ${name}`));
    const found: Record<string, Surface> = {};
    for (const { name, method, path, key: role, status, body } of requests) {
      const url = new URL(fill(path), "http://127.0.0.1:3000");
      const route = ROUTE_SECURITY_INVENTORY.map((r) => r.pathPattern).sort((a, b) => a.split("[").length - b.split("[").length)
        .find((p) => new RegExp(`^${p.replace(/\[\w+\]/g, "[^/]+")}$`).test(url.pathname))!;
      const params = Object.fromEntries(route.split("/").flatMap((part, i) => (part.startsWith("[") ? [[part.slice(1, -1), url.pathname.split("/")[i]!]] : [])));
      const handlers = await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), "app", route, "route.ts")).href) as Record<string, (r: Request, c: unknown) => Promise<Response>>;
      const response = await handlers[method]!(new Request(url, {
        method, headers: { host: url.host, "content-type": "application/json", ...(role ? { "x-reeprov-key": keys[role]! } : {}) },
        ...(body === undefined ? {} : { body: fill(JSON.stringify(body)) }),
      }), { params: Promise.resolve(params) });
      const text = await response.text();
      expect(response.status, `${name}: ${text.slice(0, 400)}`).toBe(status);
      const value = JSON.parse(text) as { gate_id?: string };
      if (value.gate_id) names["gate"] = value.gate_id;
      // An archive's records are contracts of their own.
      found[name] = Object.fromEntries(Object.entries(surfaceOfValue(name === "export a project" ? { ...value, entries: [] } : value)).filter(([path]) => !EXPLANATIONS.test(path)));
    }
    return found;
  } finally {
    await stopBackend(server, false);
  }
}

/** Every exported name and member of the TypeScript SDK, as declared. */
function typescriptSurface(): Record<string, string> {
  const entry = join(process.cwd(), "packages/client-typescript/src/index.ts");
  const program = ts.createProgram([entry], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, types: ["node"] });
  const checker = program.getTypeChecker();
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
  const surface: Record<string, string> = {};
  const typeText = (type: ts.Type, extra = 0) => checker.typeToString(type, undefined, flags | extra).replace(/import\("[^"]*"\)\./g, "");
  for (const exported of checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(entry)!)!)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const isType = !(symbol.flags & ts.SymbolFlags.Value);
    const instance = symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias) ? checker.getDeclaredTypeOfSymbol(symbol) : undefined;
    const isObject = instance && !instance.isUnion() && checker.getPropertiesOfType(instance).length > 0 && !(instance.flags & ts.TypeFlags.StringLike);
    surface[exported.name] = isObject ? (isType ? "type" : "class") : typeText(instance ?? checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration!), ts.TypeFormatFlags.InTypeAlias);
    if (/^"\d/.test(surface[exported.name]!) && exported.name === "SDK_VERSION") surface[exported.name] = "string";
    if (!isObject) continue;
    for (const member of checker.getPropertiesOfType(instance)) {
      const declaration = member.valueDeclaration ?? member.declarations?.[0];
      if (!declaration || declaration.getSourceFile().fileName.includes("/node_modules/")) continue;
      if (ts.getCombinedModifierFlags(declaration as ts.Declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
      surface[`${exported.name}.${member.name}${member.flags & ts.SymbolFlags.Optional ? "?" : ""}`] = typeText(checker.getTypeOfSymbolAtLocation(member, declaration));
    }
    const constructor = !isType && checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration!).getConstructSignatures()[0];
    if (constructor) surface[`new ${exported.name}`] = checker.signatureToString(constructor, undefined, flags);
  }
  return surface;
}

const PYTHON = `
import inspect, json, reeprov_client as m
out = {}
for name in m.__all__:
    value = getattr(m, name)
    if inspect.isclass(value):
        out[name] = "class(" + ", ".join(b.__name__ for b in value.__mro__[1:-1]) + ")"
        for member, item in inspect.getmembers(value):
            if (member.startswith("_") and member != "__init__") or getattr(Exception, member, None) is item: continue
            if callable(item):
                parameters = inspect.signature(item).parameters.values()
                out[name + "." + member] = "(" + ", ".join(("*" if p.kind is p.VAR_POSITIONAL else "**" if p.kind is p.VAR_KEYWORD else "") + p.name + (" (keyword)" if p.kind is p.KEYWORD_ONLY else "") + ("" if p.default is p.empty else "=" + repr(p.default)) for p in parameters) + ")"
            else: out[name + "." + member] = "attribute"
    elif callable(value): out[name] = "(" + ", ".join(inspect.signature(value).parameters) + ")"
    else: out[name] = type(value).__name__
print(json.dumps(out))
`;

const pythonSurface = () => JSON.parse(execFileSync("python3", ["-c", PYTHON], {
  encoding: "utf8", env: { ...process.env, PYTHONPATH: join(process.cwd(), "packages/client-python/src"), PYTHONDONTWRITEBYTECODE: "1" },
})) as Record<string, string>;

const SCOPES = { read: ["runs:read"], "read with content": ["runs:read", "content:read"] };

async function current(): Promise<Frozen> {
  const { api, archive, endpoints } = describeApi();
  const shapes = await answers();
  const credentials: Record<string, string[]> = { ...SCOPES };
  const server = await startBackend(false);
  try {
    for (const [name, role, includeContent] of [["read", "read", false], ["read with content", "read", true], ["runner", "runner", false], ["gate", "gate", false], ["gate with content", "gate", true]] as const) {
      credentials[name] = (await issueCredential({ projectId: "p", role, label: "t", includeContent })).credential.scopes;
    }
  } finally { await stopBackend(server, false); }
  return {
    about: "Generated by `npm run contracts:freeze`. What clients of API version 1 can rely on: docs/architecture/api-stability.md. In a surface, `?` means that it may be absent and `=X` is a known word.",
    versions: { api: api.version, archive: archive.version, archive_format: archive.format, boundary: BOUNDARY_CONTRACT_VERSION, host: (await import("@/packages/client-typescript/src/index")).HOST_CONTRACT_VERSION, envelope: "reeprov.runner-result.v1" },
    endpoints: endpoints.flatMap((e) => e.methods.flatMap((m) => e.keys.map((k) => `${m} ${e.path} (${k})`))).sort(),
    credentials,
    gate: { exit_codes: GATE_EXIT_CODE, no_decision: NO_DECISION, reason_codes: gateReasonSchema.options },
    boundary_fields: BOUNDARY_FIELD_ALIASES,
    answers: shapes,
    schemas: Object.fromEntries(Object.entries(SCHEMAS).map(([name, { schema, direction }]) => [name, surfaceOfSchema(schema, direction === "read" ? "output" : "input")])),
    typescript: typescriptSurface(),
    python: pythonSurface(),
    cli: COMMANDS,
  };
}

/** What `now` takes away from somebody who built on `was`. */
function broken(was: Frozen, now: Frozen): string[] {
  const missing = (what: string, before: readonly string[], after: readonly string[]) => before.filter((x) => !after.includes(x)).map((x) => `${what}: ${x} is gone`);
  const changed = (what: string, before: Record<string, unknown>, after: Record<string, unknown>) =>
    Object.entries(before).filter(([k, v]) => JSON.stringify(after[k]) !== JSON.stringify(v)).map(([k, v]) => `${what}: ${k} was ${JSON.stringify(v)}, is ${JSON.stringify(after[k])}`);
  return [
    ...changed("version", was.versions, now.versions),
    ...missing("endpoint", was.endpoints, now.endpoints),
    ...changed("credential", was.credentials, now.credentials),
    ...changed("exit code", { ...was.gate.exit_codes, none: was.gate.no_decision }, { ...now.gate.exit_codes, none: now.gate.no_decision }),
    ...missing("reason code", was.gate.reason_codes, now.gate.reason_codes),
    ...Object.entries(was.boundary_fields).flatMap(([field, names]) => missing(`boundary field ${field}`, names, now.boundary_fields[field] ?? [])),
    ...Object.entries(was.answers).flatMap(([name, s]) => (now.answers[name] ? breaking(s, now.answers[name], "read").map((b) => `answer to "${name}": ${b}`) : [`request "${name}" is gone`])),
    ...Object.entries(was.schemas).flatMap(([name, s]) => (now.schemas[name] ? breaking(s, now.schemas[name], SCHEMAS[name]!.direction).map((b) => `schema ${name}: ${b}`) : [`schema ${name} is gone`])),
    ...changed("TypeScript", was.typescript, now.typescript),
    ...changed("Python", was.python, now.python),
    ...missing("command", was.cli, now.cli),
  ];
}

describe("the frozen contracts", () => {
  it("still hold, and additions to them are recorded", async () => {
    const now = await current();
    // Set by scripts/freeze-contracts.mjs only.
    const freeze = process.env["REEPROV_FREEZE_CONTRACTS"];
    if (freeze === "first") writeFileSync(FROZEN, print(now));
    const was = JSON.parse(readFileSync(FROZEN, "utf8")) as Frozen;
    if (freeze !== "breaking") expect(broken(was, now), "This breaks clients. See docs/architecture/api-stability.md.").toEqual([]);
    if (freeze) writeFileSync(FROZEN, print(now));
    else expect(JSON.parse(JSON.stringify(now)), "Something was added. Run `npm run contracts:freeze` and commit the result.").toEqual(was);
  }, 60_000);

  it("give every gate answer one exit code, and only a decision in favour gives 0", () => {
    expect(EXIT).toEqual(GATE_EXIT_CODE); // The CI script runs without the server's code.
    expect(Object.entries(EXIT).filter(([, code]) => code === 0).map(([status]) => status).sort()).toEqual(["PASS", "WARN"]);
    expect(Object.values(EXIT)).not.toContain(NO_DECISION);
  });

  it("are all in the HTTP reference", () => {
    const text = readFileSync(join(process.cwd(), "docs/api-reference.md"), "utf8");
    const { endpoints } = JSON.parse(readFileSync(FROZEN, "utf8")) as Frozen;
    const routes = [...new Set(endpoints.map((e) => e.replace(/ \(.*$/, "")))];
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.filter((route) => !text.includes(`\`${route}`))).toEqual([]);
  });

  it("name commands that the command line knows", () => {
    const help = execFileSync(process.execPath, ["bin/reeprov.mjs", "--help"], { encoding: "utf8" });
    for (const command of COMMANDS) for (const word of command.split(" ")) expect(help, command).toContain(word);
  });
});

describe("the rule for what breaks a client", () => {
  const was: Surface = { $: ["object"], "$.status": ["string", "=PASS", "=FAIL"], "$.note": ["string", "?"], "$.runs": ["array"], "$.runs[]": ["object"], "$.runs[].id": ["string"] };
  const change = (over: Record<string, string[] | undefined>) => Object.fromEntries(Object.entries({ ...was, ...over }).filter(([, v]) => v)) as Surface;
  it.each<[string, Record<string, string[] | undefined>, Direction, boolean]>([
    ["nothing", {}, "both", false],
    ["a new optional field", { "$.more": ["string", "?"] }, "both", false],
    ["a new field in an answer", { "$.more": ["string"] }, "read", false],
    ["a new required field in a request", { "$.more": ["string"] }, "write", true],
    ["a new required field deeper down", { "$.runs[].more": ["string"] }, "both", true],
    ["a new word", { "$.status": ["string", "=PASS", "=FAIL", "=WARN"] }, "both", false],
    ["a lost word", { "$.status": ["string", "=PASS"] }, "both", true],
    ["a lost field", { "$.runs[].id": undefined }, "read", true],
    ["a changed type", { "$.runs[].id": ["number"] }, "read", true],
    ["an answer that may now be null", { "$.runs[].id": ["string", "null"] }, "read", true],
    ["a request that may now be null", { "$.runs[].id": ["string", "null"] }, "write", false],
    ["an answer that may now be left out", { "$.runs[].id": ["string", "?"] }, "read", true],
    ["a request field that is now required", { "$.note": ["string"] }, "write", true],
  ])("%s", (_name, over, direction, breaks) => {
    expect(breaking(was, change(over), direction).length > 0).toBe(breaks);
  });
});
