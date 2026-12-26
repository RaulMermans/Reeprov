#!/usr/bin/env node
/**
 * Renders docs/capabilities.json, the one capability registry, to
 * docs/CAPABILITIES.md. With --check it only reports a difference.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { dirname, join } from "node:path";

const docs = join(dirname(fileURLToPath(import.meta.url)), "../docs");
export const registry = JSON.parse(readFileSync(join(docs, "capabilities.json"), "utf8"));

const cell = (text) => String(text).replaceAll("|", "\\|");
const link = (path) => `[${path.split("/").pop()}](../${path})`;

export function render({ classes, runs, distinctions, capabilities }) {
  const out = [
    "# Capabilities",
    "",
    "<!-- Generated from capabilities.json by scripts/render-capabilities.mjs. Edit the JSON, not this file. -->",
    "",
    "This is the only place that states how mature a capability is. Its source is [capabilities.json](capabilities.json); `tests/s26/capabilities.test.ts` checks it against the repository.",
    "",
    "## Classes",
    "",
    "| Class | Meaning | Count |",
    "| --- | --- | --- |",
    ...Object.entries(classes).map(([name, text]) =>
      `| ${name} | ${cell(text)} | ${capabilities.filter((c) => c.class === name).length} |`),
    "",
    "Where the evidence runs:",
    "",
    ...Object.entries(runs).map(([name, text]) => `- \`${name}\`: ${text}`),
    "",
    "## What a class does not say",
    "",
    ...distinctions.map((d) => `- **${d.not}** ${d.because}`),
  ];
  for (const area of [...new Set(capabilities.map((c) => c.area))]) {
    out.push("", `## ${area}`, "", "| Capability | Class | Evidence | Runs in | Limits |", "| --- | --- | --- | --- | --- |");
    for (const c of capabilities.filter((x) => x.area === area)) {
      out.push(`| ${cell(c.name)} (\`${c.id}\`) | ${c.class} | ${c.evidence.map(link).join(", ") || "none"} | ${c.runs.join(", ") || "nothing"} | ${cell(c.limits)} |`);
    }
  }
  return `${out.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = join(docs, "CAPABILITIES.md");
  const text = render(registry);
  if (!process.argv.includes("--check")) writeFileSync(target, text);
  else if (readFileSync(target, "utf8") !== text) {
    console.error("docs/CAPABILITIES.md is out of date: run npm run docs:capabilities");
    process.exit(1);
  }
}
