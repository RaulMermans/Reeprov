# Reeprov Cloud Run portfolio demonstration

Both Dockerfile and Dockerfile.cloud-demo support the portfolio demonstration. The default Dockerfile automatically selects the isolated demo when Cloud Run supplies K_SERVICE and no access/ingest credentials or database are configured. Ordinary Docker and Compose deployments stay private. Set REEPROV_DEPLOYMENT=private to explicitly retain private authentication, or REEPROV_DEPLOYMENT=demo to explicitly select synthetic read-only evidence. The demo starts an isolated Next.js backend on loopback with a fresh temporary synthetic evidence store, then exposes only an explicit allowlist of reviewed read routes through a separate HTTP gateway. No public mutations, ingestion, scans, arbitrary run IDs, admin, credentials or provider calls are intended. Existing local/private modes are unchanged.

The visitor can explore the OS Overview, Agents (Projects), Investigations, Executions, Replay Lab, Connect Agent (educational, no credentials), saved comparisons, evaluation definitions/suites and regression baselines. This is inspection of generated evidence; live replay, fork, evaluation execution and other write controls are not available. Some optional panels are deliberately unavailable. Temporary data is regenerated after a restart. No database or live API keys are needed. Do not mount real data or attach privileged service credentials. New public paths must be added to `scripts/cloud-demo-gateway.mjs` before they work on Cloud Run.

## Verify locally

```sh
npm ci
npx vitest run scripts/cloud-demo-gateway.test.mjs
docker build -f Dockerfile.cloud-demo -t reeprov-cloud-demo .
docker run --rm -p 127.0.0.1:8080:8080 reeprov-cloud-demo
```

Open http://127.0.0.1:8080. The GitHub Actions hosted demo workflow checks seeded evidence, non-default PORT and blocked mutations. Browser navigation and resource usage still require staging verification.

## Google Cloud Run

Create a separate project and service for Reeprov, connect the GitHub main branch through Cloud Build, select Dockerfile build type and enter /Dockerfile (automatic Cloud Run demo) or /Dockerfile.cloud-demo (explicit demo image). Use root build context, Madrid region (europe-southwest1), port 8080, request-based billing, minimum instances 0, maximum 1, 1 vCPU and 1 GiB memory initially. Do not set database, provider, access or ingest keys. Keep authentication required until the container checks and authenticated browser walkthrough pass. Then explicitly choose public access for the fixture demo. Cloud Run and build/storage costs are not capped by these settings.
