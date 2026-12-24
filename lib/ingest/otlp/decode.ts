import { gunzipSync, inflateSync } from "node:zlib";
import { INGEST_LIMITS } from "../limits";
import { decodeOtlpJson, type DecodedTraceBatch } from "./json";
import { decodeOtlpProtobuf } from "./protobuf";

export type OtlpEncoding = "json" | "protobuf";

export function detectOtlpEncoding(contentType: string | null): OtlpEncoding | "unsupported" {
  const type = (contentType ?? "").toLowerCase();
  if (type.includes("json")) return "json";
  if (type.includes("protobuf") || type.includes("application/x-protobuf")) return "protobuf";
  if (!type || type === "application/octet-stream") return "protobuf";
  return "unsupported";
}

function boundedDecompress(body: Uint8Array, encoding: string | null): Uint8Array {
  const enc = (encoding ?? "").toLowerCase();
  if (!enc || enc === "identity") return body;
  const opts = { maxOutputLength: INGEST_LIMITS.maxUncompressedBytes };
  try {
    let out: Uint8Array;
    if (enc === "gzip") out = gunzipSync(body, opts);
    else if (enc === "deflate") out = inflateSync(body, opts);
    else throw new Error(`unsupported_content_encoding:${enc}`);
    if (out.byteLength > INGEST_LIMITS.maxUncompressedBytes) {
      throw new Error("uncompressed_payload_too_large");
    }
    return out;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("unsupported_content_encoding:")) throw error;
    if (message === "uncompressed_payload_too_large") throw error;
    if (/maxOutputLength|Z_BUF_ERROR|unexpected end of file/i.test(message) || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("uncompressed_payload_too_large");
    }
    throw new Error("malformed_compressed_payload");
  }
}

/** The JSON value of a body in a supported encoding, or undefined. Never throws. */
export function peekJsonBody(input: {
  body: Uint8Array;
  contentType: string | null;
  contentEncoding: string | null;
}): unknown {
  if (detectOtlpEncoding(input.contentType) !== "json") return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(boundedDecompress(input.body, input.contentEncoding))) as unknown;
  } catch {
    return undefined; // the OTLP decoder reports it
  }
}

export function decodeOtlpRequest(input: {
  body: Uint8Array;
  contentType: string | null;
  contentEncoding: string | null;
}): { batch: DecodedTraceBatch; encoding: OtlpEncoding } {
  if (input.body.byteLength > INGEST_LIMITS.maxCompressedBytes) {
    throw new Error("payload_too_large");
  }
  const raw = boundedDecompress(input.body, input.contentEncoding);
  const encoding = detectOtlpEncoding(input.contentType);
  if (encoding === "unsupported") throw new Error("unsupported_encoding");
  if (encoding === "json") {
    const text = new TextDecoder().decode(raw);
    return { batch: decodeOtlpJson(JSON.parse(text) as unknown), encoding };
  }
  return { batch: decodeOtlpProtobuf(raw), encoding };
}
