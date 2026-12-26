# Architecture: Operating & Deployment Modes

Reeprov defines exactly three discrete operating modes governed by `lib/auth/operatingMode.ts`.

## Mode Specification

| Mode Name | Environment Variable | Host Binding | Auth Mechanism | Primary Target |
|:---|:---|:---|:---|:---|
| **PERSONAL_LOCAL** (default) | `REEPROV_MODE=personal_local` or unset | `127.0.0.1` / `::1` only | Implicit via loopback interface | Local developer workstation |
| **PRIVATE_SELF_HOSTED** | `REEPROV_MODE=self_hosted` | `0.0.0.0` or private IP | HttpOnly session or instance access key | Team server, VM, Docker |
| **HEADLESS_CI** | `REEPROV_MODE=headless_ci` | Any | Loopback or CI token / access key | GitHub Actions, GitLab CI |

## Mode Resolution

The active mode is resolved deterministically at runtime via `getOperatingMode()`:

```typescript
export function getOperatingMode(): OperatingMode {
  const raw = process.env.REEPROV_MODE?.toLowerCase().trim();
  if (raw === "self_hosted" || raw === "private_self_hosted") return "self_hosted";
  if (raw === "headless_ci" || raw === "ci" || raw === "headless") return "headless_ci";
  return "personal_local";
}
```

## Host Binding Validation

Before launching or serving requests, `validateHostBinding(host, mode)` enforces that `personal_local` mode never binds to public interfaces (`0.0.0.0`, `::`, or external network interfaces).

## What makes a request local

`personal_local`, and `headless_ci` without a key, let in requests from the same machine. The server decides that from the network connection, not from anything in the request:

- The peer address comes from Node's own socket (`lib/auth/watchSocketPeers.ts`). If it is not loopback, or not known, the request is refused. This also holds for a plain `next start` on a public address.
- Headers can only take trust away. A `Host` that is not a loopback name (DNS rebinding), a forwarded address that is not loopback, a `Forwarded` header, or a browser acting for another site: each is refused.

A proxy on the same machine that adds no forwarding header and rewrites `Host` to a loopback name looks like a local program. Use `self_hosted` behind any proxy.

`npm run test:local-trust` checks this against a production server that listens on every interface.
