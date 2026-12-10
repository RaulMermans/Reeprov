import type { AttrMap } from "./attributes";
import { flattenKeyValues } from "./attributes";
import type { DecodedSpan, DecodedTraceBatch } from "./json";

/**
 * Minimal proto3 decoder for ExportTraceServiceRequest (OTLP 1.5.0).
 * Unknown fields are skipped. Not a general protobuf library.
 */

function readVarint(buf: Uint8Array, offset: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  while (offset < buf.length) {
    const byte = buf[offset++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 35) throw new Error("varint too long");
  }
  return { value, offset };
}

function readLen(buf: Uint8Array, offset: number): { slice: Uint8Array; offset: number } {
  const len = readVarint(buf, offset);
  const end = len.offset + len.value;
  if (end > buf.length) throw new Error("truncated length-delimited field");
  return { slice: buf.subarray(len.offset, end), offset: end };
}

function readFixed64(buf: Uint8Array, offset: number): { value: bigint; offset: number } {
  if (offset + 8 > buf.length) throw new Error("truncated fixed64");
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 8);
  const value = view.getBigUint64(0, true);
  return { value, offset: offset + 8 };
}

function readFixed32(buf: Uint8Array, offset: number): { value: number; offset: number } {
  if (offset + 4 > buf.length) throw new Error("truncated fixed32");
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 4);
  return { value: view.getUint32(0, true), offset: offset + 4 };
}

function utf8(buf: Uint8Array): string {
  return new TextDecoder().decode(buf);
}

function hex(buf: Uint8Array): string {
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function skip(buf: Uint8Array, offset: number, wire: number): number {
  if (wire === 0) return readVarint(buf, offset).offset;
  if (wire === 1) return offset + 8;
  if (wire === 5) return offset + 4;
  if (wire === 2) return readLen(buf, offset).offset;
  throw new Error(`unsupported wire type ${wire}`);
}

function forEachField(buf: Uint8Array, visit: (field: number, wire: number, start: number) => number): void {
  let offset = 0;
  while (offset < buf.length) {
    const tag = readVarint(buf, offset);
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    offset = visit(field, wire, tag.offset);
  }
}

function decodeAnyValue(buf: Uint8Array): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      value.stringValue = utf8(slice);
      return offset;
    }
    if (field === 2 && wire === 0) {
      const v = readVarint(buf, start);
      value.boolValue = v.value !== 0;
      return v.offset;
    }
    if (field === 3 && wire === 0) {
      const v = readVarint(buf, start);
      value.intValue = String(v.value);
      return v.offset;
    }
    if (field === 4 && wire === 1) {
      const { offset } = readFixed64(buf, start);
      const view = new DataView(buf.buffer, buf.byteOffset + start, 8);
      value.doubleValue = view.getFloat64(0, true);
      return offset;
    }
    if (field === 7 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      value.bytesValue = hex(slice);
      return offset;
    }
    return skip(buf, start, wire);
  });
  return value;
}

function decodeKeyValue(buf: Uint8Array): { key?: string; value?: Record<string, unknown> } {
  const kv: { key?: string; value?: Record<string, unknown> } = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      kv.key = utf8(slice);
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      kv.value = decodeAnyValue(slice);
      return offset;
    }
    return skip(buf, start, wire);
  });
  return kv;
}

function decodeAttributes(buf: Uint8Array, fieldNo: number): AttrMap {
  const list: Array<{ key?: string; value?: Record<string, unknown> }> = [];
  forEachField(buf, (field, wire, start) => {
    if (field === fieldNo && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      list.push(decodeKeyValue(slice));
      return offset;
    }
    return skip(buf, start, wire);
  });
  return flattenKeyValues(list as never);
}

function decodeStatus(buf: Uint8Array): { code?: number; message?: string } {
  const status: { code?: number; message?: string } = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      status.message = utf8(slice);
      return offset;
    }
    if (field === 3 && wire === 0) {
      const v = readVarint(buf, start);
      status.code = v.value;
      return v.offset;
    }
    return skip(buf, start, wire);
  });
  return status;
}

function decodeEvent(buf: Uint8Array): { name: string; timeUnixNano?: string; attributes: AttrMap } {
  let name = "";
  let timeUnixNano: string | undefined;
  const attrs: Array<{ key?: string; value?: Record<string, unknown> }> = [];
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 1) {
      const { value, offset } = readFixed64(buf, start);
      timeUnixNano = value.toString();
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      name = utf8(slice);
      return offset;
    }
    if (field === 3 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      attrs.push(decodeKeyValue(slice));
      return offset;
    }
    return skip(buf, start, wire);
  });
  return { name, timeUnixNano, attributes: flattenKeyValues(attrs as never) };
}

function decodeLink(buf: Uint8Array): { traceId?: string; spanId?: string } {
  const link: { traceId?: string; spanId?: string } = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      link.traceId = hex(slice);
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      link.spanId = hex(slice);
      return offset;
    }
    return skip(buf, start, wire);
  });
  return link;
}

function decodeSpan(buf: Uint8Array, resource: AttrMap, scope: { name?: string; version?: string }): DecodedSpan {
  const span: DecodedSpan = {
    traceId: "",
    spanId: "",
    name: "",
    kind: 0,
    attributes: {},
    resource,
    scope,
    events: [],
    links: [],
  };
  const attrs: Array<{ key?: string; value?: Record<string, unknown> }> = [];
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.traceId = hex(slice);
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.spanId = hex(slice);
      return offset;
    }
    if (field === 4 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.parentSpanId = hex(slice);
      return offset;
    }
    if (field === 5 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.name = utf8(slice);
      return offset;
    }
    if (field === 6 && wire === 0) {
      const v = readVarint(buf, start);
      span.kind = v.value;
      return v.offset;
    }
    if (field === 7 && wire === 1) {
      const { value, offset } = readFixed64(buf, start);
      span.startTimeUnixNano = value.toString();
      return offset;
    }
    if (field === 8 && wire === 1) {
      const { value, offset } = readFixed64(buf, start);
      span.endTimeUnixNano = value.toString();
      return offset;
    }
    if (field === 9 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      attrs.push(decodeKeyValue(slice));
      return offset;
    }
    if (field === 11 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.events.push(decodeEvent(slice));
      return offset;
    }
    if (field === 13 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.links.push(decodeLink(slice));
      return offset;
    }
    if (field === 15 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      span.status = decodeStatus(slice);
      return offset;
    }
    if (field === 16 && wire === 5) {
      return readFixed32(buf, start).offset;
    }
    return skip(buf, start, wire);
  });
  span.attributes = flattenKeyValues(attrs as never);
  return span;
}

function decodeScope(buf: Uint8Array): { name?: string; version?: string } {
  const scope: { name?: string; version?: string } = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      scope.name = utf8(slice);
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      scope.version = utf8(slice);
      return offset;
    }
    return skip(buf, start, wire);
  });
  return scope;
}

function decodeScopeSpans(buf: Uint8Array, resource: AttrMap, spans: DecodedSpan[]): void {
  let scope: { name?: string; version?: string } = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      scope = decodeScope(slice);
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      spans.push(decodeSpan(slice, resource, scope));
      return offset;
    }
    return skip(buf, start, wire);
  });
}

function decodeResource(buf: Uint8Array): AttrMap {
  return decodeAttributes(buf, 1);
}

function decodeResourceSpans(buf: Uint8Array, spans: DecodedSpan[]): void {
  let resource: AttrMap = {};
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      resource = decodeResource(slice);
      return offset;
    }
    if (field === 2 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      decodeScopeSpans(slice, resource, spans);
      return offset;
    }
    return skip(buf, start, wire);
  });
}

export function decodeOtlpProtobuf(buf: Uint8Array): DecodedTraceBatch {
  const spans: DecodedSpan[] = [];
  forEachField(buf, (field, wire, start) => {
    if (field === 1 && wire === 2) {
      const { slice, offset } = readLen(buf, start);
      decodeResourceSpans(slice, spans);
      return offset;
    }
    return skip(buf, start, wire);
  });
  return { spans };
}

/** Test helper: encode a tiny ExportTraceServiceRequest with one span. */
export function encodeOtlpProtobuf(spans: DecodedSpan[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const span of spans) {
    chunks.push(encodeResourceSpans(span));
  }
  return joinFields(chunks.map((c) => tagLen(1, c)));
}

function tagVarint(field: number, value: number): Uint8Array {
  return joinBytes(encodeVarint((field << 3) | 0), encodeVarint(value));
}

function tagLen(field: number, payload: Uint8Array): Uint8Array {
  return joinBytes(encodeVarint((field << 3) | 2), encodeVarint(payload.length), payload);
}

function tagFixed64(field: number, value: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, value, true);
  return joinBytes(encodeVarint((field << 3) | 1), buf);
}

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = [];
  let n = value >>> 0;
  while (n > 0x7f) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Uint8Array.from(bytes);
}

function encodeString(field: number, value: string): Uint8Array {
  return tagLen(field, new TextEncoder().encode(value));
}

function encodeBytes(field: number, hexId: string): Uint8Array {
  const clean = hexId.replace(/[^0-9a-fA-F]/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return tagLen(field, out);
}

function encodeKeyValue(key: string, value: string): Uint8Array {
  return joinBytes(encodeString(1, key), tagLen(2, encodeString(1, value)));
}

function encodeResourceSpans(span: DecodedSpan): Uint8Array {
  const resourceAttrs = Object.entries(span.resource).map(([k, v]) => tagLen(1, encodeKeyValue(k, String(v))));
  const resource = joinFields(resourceAttrs);
  const scope = joinBytes(
    span.scope.name ? encodeString(1, span.scope.name) : new Uint8Array(),
    span.scope.version ? encodeString(2, span.scope.version) : new Uint8Array(),
  );
  const spanMsg = encodeSpan(span);
  const scopeSpans = joinBytes(tagLen(1, scope), tagLen(2, spanMsg));
  return joinBytes(tagLen(1, resource), tagLen(2, scopeSpans));
}

function encodeSpan(span: DecodedSpan): Uint8Array {
  const parts = [
    encodeBytes(1, span.traceId),
    encodeBytes(2, span.spanId),
    span.parentSpanId ? encodeBytes(4, span.parentSpanId) : new Uint8Array(),
    encodeString(5, span.name),
    tagVarint(6, span.kind),
    span.startTimeUnixNano ? tagFixed64(7, BigInt(span.startTimeUnixNano)) : new Uint8Array(),
    span.endTimeUnixNano ? tagFixed64(8, BigInt(span.endTimeUnixNano)) : new Uint8Array(),
    ...Object.entries(span.attributes).map((entry) => tagLen(9, encodeKeyValue(entry[0], String(entry[1])))),
    span.status ? tagLen(15, joinBytes(
      span.status.message ? encodeString(2, span.status.message) : new Uint8Array(),
      span.status.code !== undefined ? tagVarint(3, span.status.code) : new Uint8Array(),
    )) : new Uint8Array(),
  ];
  return joinFields(parts);
}

function joinBytes(...parts: Uint8Array[]): Uint8Array {
  return joinFields(parts);
}

function joinFields(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
