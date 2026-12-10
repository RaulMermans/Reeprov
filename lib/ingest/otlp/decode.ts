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

function decompress(body: Uint8Array, encoding: string | null): Uint8Array {
  const enc = (encoding ?? "").toLowerCase();
  if (!enc || enc === "identity") return body;
  let out: Uint8Array;
  if (enc === "gzip") out = gunzipSync(body);
  else if (enc === "deflate") out = inflateSync(body);
  else throw new Error(`unsupported_content_encoding:${enc}`);
  if (out.byteLength > INGEST_LIMITS.maxUncompressedBytes) {
    throw new Error("uncompressed_payload_too_large");
  }
  return out;
}

export function decodeOtlpRequest(input: {
  body: Uint8Array;
  contentType: string | null;
  contentEncoding: string | null;
}): { batch: DecodedTraceBatch; encoding: OtlpEncoding } {
  if (input.body.byteLength > INGEST_LIMITS.maxCompressedBytes) {
    throw new Error("payload_too_large");
  }
  const raw = decompress(input.body, input.contentEncoding);
  const encoding = detectOtlpEncoding(input.contentType);
  if (encoding === "unsupported") throw new Error("unsupported_encoding");
  if (encoding === "json") {
    const text = new TextDecoder().decode(raw);
    return { batch: decodeOtlpJson(JSON.parse(text) as unknown), encoding };
  }
  return { batch: decodeOtlpProtobuf(raw), encoding };
}
