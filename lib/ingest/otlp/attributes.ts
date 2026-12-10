import { INGEST_LIMITS } from "../limits";

export type AttrMap = Record<string, string | number | boolean>;

interface AnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  bytesValue?: string;
  arrayValue?: { values?: AnyValue[] };
  kvlistValue?: { values?: KeyValue[] };
}

interface KeyValue {
  key?: string;
  value?: AnyValue;
}

function clip(value: string): string {
  return value.length > INGEST_LIMITS.maxAttributeChars
    ? value.slice(0, INGEST_LIMITS.maxAttributeChars)
    : value;
}

function anyToPrimitive(value: AnyValue | undefined): string | number | boolean | undefined {
  if (!value) return undefined;
  if (value.stringValue !== undefined) return clip(value.stringValue);
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) {
    const n = typeof value.intValue === "number" ? value.intValue : Number(value.intValue);
    return Number.isFinite(n) ? n : clip(String(value.intValue));
  }
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.bytesValue) return clip(value.bytesValue);
  if (value.arrayValue?.values) return clip(JSON.stringify(value.arrayValue.values));
  if (value.kvlistValue?.values) return clip(JSON.stringify(flattenKeyValues(value.kvlistValue.values)));
  return undefined;
}

export function flattenKeyValues(list: KeyValue[] | undefined): AttrMap {
  const out: AttrMap = {};
  if (!list) return out;
  for (const item of list.slice(0, INGEST_LIMITS.maxAttributesPerSpan)) {
    if (!item.key) continue;
    const primitive = anyToPrimitive(item.value);
    if (primitive !== undefined) out[item.key] = primitive;
  }
  return out;
}

export function readString(attrs: AttrMap, key: string): string | undefined {
  const value = attrs[key];
  return typeof value === "string" ? value : value === undefined ? undefined : String(value);
}

export function readNumber(attrs: AttrMap, key: string): number | undefined {
  const value = attrs[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function readBool(attrs: AttrMap, key: string): boolean | undefined {
  const value = attrs[key];
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}
