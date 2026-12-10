# Project-scoped ingest credentials

Create: `POST /api/projects` returns `rawIngestKey` once.

Rotate: `POST /api/projects/:projectId/ingest-key` (operator `DASHBOARD_WRITE`). Previous hash is replaced.

Revoke: `DELETE /api/projects/:projectId/ingest-key`.

Ingest keys (`ree_live_…`) authorize `INGEST` only, and only for the issuing project. They cannot:

- Open Studio (`DASHBOARD_READ` / `DASHBOARD_WRITE`)
- Administer the instance (`ADMIN`)
- Ingest into another project

A deployment-wide `REEPROV_INGEST_KEY` is a **legacy global** ingest credential. It is intentionally broader than a project-scoped key. Project-scoped keys do not inherit that breadth.

Public Cloud Run demo: the gateway returns 405 for all mutations, including project create and ingest-key rotation. Frontend `demoMode` is not the authorization mechanism.
