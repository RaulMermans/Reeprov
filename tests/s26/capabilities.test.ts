import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import registry from "@/docs/capabilities.json";
import { INGESTION_ADAPTERS } from "@/lib/ingest/registry";
import { CONNECT_METHODS } from "@/lib/studio/connectMethods";
import { render } from "@/scripts/render-capabilities.mjs";

const { capabilities, classes, runs } = registry;
const isTest = (path: string) => /\.(test|spec)\.ts$|__tests__|\/test_\w+\.py$|\/qualify-/.test(path);

/** What onboarding may say about a method, by the class of its capability. */
const AVAILABILITY: Record<string, string[]> = {
  QUALIFIED: ["verified_generic_sdk", "verified_manual_rest", "verified_native_adapter"],
  PARTIALLY_QUALIFIED: ["verified_manual_rest", "experimental"],
  EXPERIMENTAL: ["experimental"],
  UNSUPPORTED: ["compatible_unverified", "unsupported"],
};

describe("capability registry", () => {
  it("has unique ids, known classes and evidence that exists", () => {
    expect(new Set(capabilities.map((c) => c.id)).size).toBe(capabilities.length);
    for (const c of capabilities) {
      expect(Object.keys(classes), c.id).toContain(c.class);
      expect(c.runs.every((run) => run in runs), c.id).toBe(true);
      expect(c.limits, c.id).not.toBe("");
      expect(c.evidence.filter((path) => !existsSync(path)), c.id).toEqual([]);
    }
  });

  it("calls nothing qualified without tests in hosted CI", () => {
    const unproven = capabilities.filter((c) => c.class === "QUALIFIED" && !(c.runs.includes("ci") && c.evidence.every(isTest)));
    expect(unproven.map((c) => c.id)).toEqual([]);
  });

  it("agrees with what onboarding and the adapters say", () => {
    for (const method of CONNECT_METHODS) {
      const owner = capabilities.filter((c) => "connect" in c && c.connect?.includes(method.id));
      expect(owner, method.id).toHaveLength(1);
      expect(AVAILABILITY[owner[0]!.class], method.id).toContain(method.availability);
    }
    for (const id of ["langgraph", "openai-agents"]) {
      expect(INGESTION_ADAPTERS.find((a) => a.id === id)?.verification).toBe("experimental");
    }
  });

  it("is what docs/CAPABILITIES.md shows", () => {
    expect(readFileSync("docs/CAPABILITIES.md", "utf8")).toBe(render(registry));
  });
});
