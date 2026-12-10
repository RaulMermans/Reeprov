#!/usr/bin/env node
/** Automated onboarding stage timings. Human walkthrough time is unverified. */
import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";
import process from "node:process";
import console from "node:console";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const samples = Number(process.env.ONBOARDING_SAMPLES ?? 3);

function timeAsync(fn) {
  const t0 = performance.now();
  return Promise.resolve(fn()).then((value) => ({ value, ms: performance.now() - t0 }));
}

async function main() {
  const rows = [];
  for (let i = 0; i < samples; i += 1) {
    const timed = await timeAsync(() => new Promise((resolve, reject) => {
      const child = spawn("node", ["scripts/qualify-three-agents.mjs"], {
        cwd: root,
        env: { ...process.env, QUALIFY_PORT: String(3021 + i) },
        stdio: "inherit",
      });
      child.on("exit", (code) => (code === 0 ? resolve(code) : reject(new Error(`qualify exit ${code}`))));
    }));
    rows.push({ sample: i + 1, qualify_ms: Math.round(timed.ms) });
  }
  const report = {
    measured_at: new Date().toISOString(),
    environment: {
      platform: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      cpus: os.cpus()[0]?.model,
      cpu_count: os.cpus().length,
      total_memory_gb: Math.round(os.totalmem() / 1024 / 1024 / 1024),
      node: process.version,
    },
    methodology: "Automated: isolated Studio + clean SDK install + HTTP ingest for Python, TypeScript, and REST. Stages inside qualify-three-agents.mjs are wall-clock for the whole harness, not a human reading docs.",
    human_onboarding_time: "unverified",
    sample_size: samples,
    samples: rows,
    targets: {
      quickstart_with_prereqs: "under 2 minutes (human, unverified)",
      existing_agent_integration: "under 5 minutes (human, unverified)",
    },
  };
  await mkdir(join(root, "docs/sprints"), { recursive: true });
  await writeFile(join(root, "docs/testing/S15.1-onboarding-performance.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

await main();
