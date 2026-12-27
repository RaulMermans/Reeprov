# Self-Hosted Operating Mode

Reeprov supports **Self-Hosted Mode** (`self_hosted`, alias `private_self_hosted`) for private team servers, dedicated VMs, Docker containers, or internal cloud instances.

## Core Characteristics

- **Mandatory Instance Authentication**: All dashboard and management endpoints require authentication.
- **Single Instance Owner Model**: Configured via a single shared instance secret (`REEPROV_ACCESS_KEY`).
- **Bounded HttpOnly Sessions**: The Studio UI provides an unlock screen where entering the access key issues a cryptographically signed, bounded HttpOnly session cookie (`reeprov_session`).
- **Remote Host Binding Allowed**: Binding to `0.0.0.0` or public network interfaces is permitted, provided authentication is enforced.

## Configuration

Enable self-hosted mode by configuring the environment:

```bash
export REEPROV_MODE=self_hosted
export REEPROV_ACCESS_KEY=$(openssl rand -hex 32)
npx reeprov start
```

From a checkout, `npm run build` once and then `npm start`. The whole way, with Docker, keys and PostgreSQL: [developer guide](../developer-guide.md#5-host-it-for-others).

## Authentication Options

1. **HttpOnly Session Cookie**: Issued via `POST /api/auth/unlock` upon supplying the correct instance access key. Cleared via `POST /api/auth/lock`.
2. **Access Key Header**: API clients can supply `x-reeprov-key: <key>` or `Authorization: Bearer <key>` (with legacy `x-reeprov-key` supported).

## Ingest Key Isolation

Even in self-hosted mode, ingest keys (`ree_live_...` or legacy `ap_live_...`) remain isolated to trace ingestion and cannot be used to unlock the dashboard or read reports.
