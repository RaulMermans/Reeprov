/**
 * Reeprov Operating Modes & Loopback Privacy Guarantee.
 *
 * Exactly three operating modes:
 *   1. PERSONAL_LOCAL (default)   — Single operator, local data, loopback bound (127.0.0.1 / ::1),
 *                                   no login screen, no user accounts.
 *   2. PRIVATE_SELF_HOSTED        — Private server (HALO, VM, Docker), mandatory instance authentication,
 *                                   single instance-owner model, bounded HttpOnly session.
 *   3. HEADLESS_CI                — CI/CD pipelines, no Studio dependency, CLI/API credentials.
 */

export type OperatingMode = "personal_local" | "self_hosted" | "headless_ci";

import { getReeprovEnv } from "@/lib/config/env";
import { socketPeer } from "./socketPeer";

/**
 * Resolves the active operating mode from the environment.
 * Defaults to PERSONAL_LOCAL.
 */
export function getOperatingMode(env: NodeJS.ProcessEnv = process.env): OperatingMode {
  const raw = getReeprovEnv("REEPROV_MODE", undefined, env)?.toLowerCase().trim();
  if (raw === "self_hosted" || raw === "private_self_hosted") {
    return "self_hosted";
  }
  if (raw === "headless_ci" || raw === "ci" || raw === "headless") {
    return "headless_ci";
  }
  return "personal_local";
}

/**
 * Checks whether an IP address is a local loopback address.
 * Covers IPv4 (127.0.0.0/8), IPv6 (::1), IPv4-mapped IPv6 (::ffff:127.x.x.x), and localhost.
 */
export function isLoopbackAddress(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const normalized = ip.trim().toLowerCase();

  // Direct IPv6 loopback
  if (normalized === "::1" || normalized === "[::1]") {
    return true;
  }

  // Bracketed IPv6 with port, e.g. [::1]:3000
  if (normalized.startsWith("[::1]:")) {
    return true;
  }

  // Strip port if IPv4 (e.g., 127.0.0.1:3000) or bracketed IPv6
  let host = normalized;
  if (normalized.startsWith("[") && normalized.includes("]")) {
    host = normalized.slice(1, normalized.indexOf("]"));
  } else if (!normalized.includes("::") && normalized.includes(":")) {
    // IPv4 with port: only 1 colon
    const colonCount = (normalized.match(/:/g) || []).length;
    if (colonCount === 1) {
      host = normalized.split(":")[0];
    }
  }

  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return true;
  }

  // IPv4 loopback range 127.0.0.0/8
  if (/^127(\.\d{1,3}){3}$/.test(host)) {
    return true;
  }

  // IPv4-mapped IPv6 loopback (e.g. ::ffff:127.0.0.1)
  if (/^::ffff:127(\.\d{1,3}){3}$/.test(host) || normalized === "::ffff:7f00:1") {
    return true;
  }

  return false;
}

/** True when a URL or an Origin names a loopback host. "null" is not a URL. */
function isLoopbackUrl(value: string): boolean {
  try {
    return isLoopbackAddress(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * Checks whether an incoming HTTP request is local.
 *
 * Only the socket can grant local access. Everything else can take it away:
 * - a server bound to a public interface trusts no request as local;
 * - the Host must be a loopback name, which stops DNS rebinding;
 * - every forwarded address must be loopback, for a proxy on this machine;
 * - a browser must not be acting for another site.
 *
 * A proxy on this machine that adds no forwarding header and rewrites Host to a
 * loopback name cannot be told from a local program. Use self_hosted behind a proxy.
 */
export function isLoopbackRequest(request: Request): boolean {
  if (!isLoopbackAddress(socketPeer(request))) return false;

  const boundHost = getReeprovEnv("REEPROV_HOST");
  if (boundHost && !isLoopbackAddress(boundHost)) return false;

  const { headers } = request;
  const host = headers.get("host");
  if (host ? !isLoopbackAddress(host) : !isLoopbackUrl(request.url)) return false;

  if (headers.has("forwarded")) return false;
  const forwarded = ["x-forwarded-for", "x-real-ip", "x-forwarded-host"]
    .flatMap((name) => headers.get(name)?.split(",") ?? []);
  if (!forwarded.every((address) => isLoopbackAddress(address))) return false;

  if (headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = headers.get("origin");
  return !origin || isLoopbackUrl(origin);
}

/**
 * True when a browser sends a change on behalf of a page that is not Studio.
 * The session cookie and local access both work without the page knowing a key,
 * and SameSite does not separate two ports or subdomains of one site.
 * Programs send neither header and are not affected.
 */
export function isCrossOriginWrite(request: Request): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return false;
  const { headers } = request;
  const site = headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = headers.get("origin");
  if (!origin) return false;
  const own = [headers.get("host"), headers.get("x-forwarded-host")].filter(Boolean);
  try {
    return !own.includes(new URL(origin).host);
  } catch {
    return true;
  }
}

/**
 * Enforces loopback binding for PERSONAL_LOCAL mode.
 * Throws or returns an error string if personal_local is bound to a public interface.
 */
export function validateHostBinding(host: string, mode: OperatingMode): { valid: boolean; reason?: string } {
  if (mode === "personal_local") {
    if (host === "0.0.0.0" || host === "::" || host === "") {
      return {
        valid: false,
        reason: "Loopback privacy guarantee: PERSONAL_LOCAL must bind only to loopback (127.0.0.1 or ::1). Exposing 0.0.0.0 requires REEPROV_MODE=self_hosted with authentication.",
      };
    }
    if (!isLoopbackAddress(host)) {
      return {
        valid: false,
        reason: `Loopback privacy guarantee: Host '${host}' is not a loopback interface. In PERSONAL_LOCAL mode, only 127.0.0.1 and ::1 are permitted.`,
      };
    }
  }
  return { valid: true };
}
