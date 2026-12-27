/** What a client can see of a contract, reduced to lines that can be compared, and the rule for what breaks one. */
import { z } from "zod";

/** A place in a value, such as `runs[].status`, and what stands there. `?` marks one that may be absent. */
export type Surface = Record<string, string[]>;
/** `read`: the server writes it and clients read it. `write`: the reverse. `both`: also stored, or sent back. */
export type Direction = "read" | "write" | "both";

/** What changed so that something written for `before` would no longer work. Additions are no such change. */
export function breaking(before: Surface, after: Surface, direction: Direction): string[] {
  const found: string[] = [];
  const reads = direction !== "write";
  const writes = direction !== "read";
  for (const [path, was] of Object.entries(before)) {
    const is = after[path];
    if (!is) { found.push(`${path} is gone`); continue; }
    const kinds = (list: string[]) => list.filter((k) => k !== "?" && !k.startsWith("="));
    const values = (list: string[]) => list.filter((k) => k.startsWith("="));
    const [gone, added] = [kinds(was).filter((k) => !is.includes(k)), kinds(is).filter((k) => !was.includes(k))];
    if (writes && gone.length > 0) found.push(`${path} no longer takes ${gone.join(", ")}`);
    if (reads && added.length > 0) found.push(`${path} can now be ${added.join(", ")}`);
    if (reads && !writes && gone.length > 0 && kinds(is).length === 0) found.push(`${path} is no longer ${gone.join(", ")}`);
    if (reads && !was.includes("?") && is.includes("?")) found.push(`${path} can now be absent`);
    if (writes && was.includes("?") && !is.includes("?")) found.push(`${path} is now required`);
    // Clients are told to treat an unknown word as "not decided", so new ones are fine.
    const lost = values(was).filter((v) => !is.includes(v));
    if (lost.length > 0 && values(is).length > 0) found.push(`${path} no longer knows ${lost.map((v) => v.slice(1)).join(", ")}`);
  }
  if (writes) for (const [path, is] of Object.entries(after)) {
    const parent = path.replace(/(\.[^.]+|\[\])$/, "");
    if (!before[path] && !is.includes("?") && (parent === path || before[parent])) found.push(`${path} is new and required`);
  }
  return found;
}

const add = (surface: Surface, path: string, kinds: string[]) => { surface[path] = [...new Set([...(surface[path] ?? []), ...kinds])].sort(); };
/** Names that are ids, not part of the contract. */
const property = (name: string) => (/^[A-Za-z_]\w*$/.test(name) && !/\d{4}/.test(name) ? name : "*");

/** The surface of real answers. */
export function surfaceOfValue(value: unknown, path = "$", surface: Surface = {}): Surface {
  if (Array.isArray(value)) {
    add(surface, path, ["array"]);
    const items = value.map((item) => surfaceOfValue(item, `${path}[]`));
    mergeAlternatives(surface, items);
  } else if (typeof value === "object" && value !== null) {
    add(surface, path, ["object"]);
    for (const [name, item] of Object.entries(value)) surfaceOfValue(item, `${path}.${property(name)}`, surface);
  } else add(surface, path, [value === null ? "null" : typeof value]);
  return surface;
}

function mergeAlternatives(into: Surface, alternatives: Surface[]): void {
  for (const path of new Set(alternatives.flatMap((a) => Object.keys(a)))) {
    const having = alternatives.filter((a) => a[path]);
    const parent = path.replace(/(\.[^.]+|\[\])$/, "");
    const optional = alternatives.some((a) => !a[path] && a[parent]?.includes("object") && path !== parent);
    add(into, path, [...having.flatMap((a) => a[path]!), ...(optional ? ["?"] : [])]);
  }
}

type Json = { type?: string | string[]; properties?: Record<string, Json>; required?: string[]; items?: Json; prefixItems?: Json[]; additionalProperties?: Json | boolean; anyOf?: Json[]; oneOf?: Json[]; allOf?: Json[]; enum?: unknown[]; const?: unknown; $ref?: string };

/** The surface of a schema, as input or as output. */
export function surfaceOfSchema(schema: z.ZodType, io: "input" | "output"): Surface {
  const surface: Surface = {};
  const walk = (node: Json, path: string, target: Surface): void => {
    const alternatives = node.anyOf ?? node.oneOf;
    if (alternatives) {
      mergeAlternatives(target, alternatives.map((option) => { const own: Surface = {}; walk(option, path, own); return own; }));
      return;
    }
    for (const part of node.allOf ?? []) walk(part, path, target);
    if (node.const !== undefined) add(target, path, [`=${String(node.const)}`]);
    for (const value of node.enum ?? []) add(target, path, [`=${String(value)}`]);
    const types = node.$ref ? ["recursive"] : node.type === undefined ? [] : [node.type].flat();
    add(target, path, types.length > 0 || node.enum || node.const !== undefined || node.allOf ? types : ["any"]);
    for (const [name, child] of Object.entries(node.properties ?? {})) {
      walk(child, `${path}.${name}`, target);
      if (!node.required?.includes(name)) add(target, `${path}.${name}`, ["?"]);
    }
    if (node.items) walk(node.items, `${path}[]`, target);
    for (const item of node.prefixItems ?? []) walk(item, `${path}[]`, target);
    if (typeof node.additionalProperties === "object" && Object.keys(node.additionalProperties).length > 0) {
      walk(node.additionalProperties, `${path}.*`, target);
      add(target, `${path}.*`, ["?"]);
    }
  };
  walk(z.toJSONSchema(schema, { io, unrepresentable: "any", reused: "inline", cycles: "ref" }) as Json, "$", surface);
  return surface;
}
