# Contributing to Reeprov

Thank you for your interest in contributing to Reeprov! Reeprov is local-first debugging and reproducibility infrastructure for external AI agents.

## Getting Started

### Prerequisites
- **Node.js**: `>=22` (required)
- **npm**: `>=10`
- **Git**
- Optional: Python `>=3.10` (if working on the Python client SDK)

### Development Setup
```bash
# Clone the repository
git clone https://github.com/RaulMermans/Reeprov.git
cd Reeprov

# Clean reproducible install
npm ci

# Start development studio
npm run dev
```

Studio will be available at `http://localhost:3000/dashboard` in `PERSONAL_LOCAL` mode.

---

## Continuous Integration & Quality Gates

Every pull request must pass the automated CI gate before merge:

```bash
npm run ci
```

`npm run ci` runs these in order:
1. `audit:rename` and `audit:paths` — no old product names, no private paths.
2. `lint` — ESLint. The number of warnings may only fall.
3. `typecheck` — `tsc --noEmit`.
4. `test` — Vitest. It must run offline. Tests for PostgreSQL run when `REEPROV_TEST_DATABASE_URL` names a disposable database.
5. `build` — the production build.

Hosted CI adds PostgreSQL, browsers, and the built packages on Linux, macOS and Windows.

> [!IMPORTANT]
> **No Network-Dependent Tests:** Default CI tests must run offline with zero live external network or LLM API calls. Use deterministic mocks and synthetic fixtures.
> **Never Bypass Failing Tests:** Do not disable or comment out failing assertions.

---

## Architecture Orientation

A high-level understanding of the Reeprov pipeline:

```
External Agent (TypeScript / Python SDK / REST)
       ↓  (HTTP Ingest API: /api/runs/*, /api/traces/*)
Proof Layer / Ingest Controller
       ↓  (Secret Redaction & Schema Validation)
Canonical Evidence Store (.reeprov/ or Postgres)
       ↓
Replay & Fork Engine ←→ Diagnostic Run Diff ←→ Eval & Regression Gates
       ↓
Reeprov Studio (Next.js Dashboard) / Local CLI (`reeprov`)
```

- Complete architectural specifications are indexed in [docs/README.md](docs/README.md).
- Key design document: [ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Public API & Stability Rules

What is public, and what a change to it needs: [API stability](docs/architecture/api-stability.md).

- `tests/contracts/freeze.test.ts` fails when a change would break a client. **Change the code, not the frozen file.**
- An addition (a new optional field, route or method) is recorded with `npm run contracts:freeze`. Commit the changed `docs/contracts/frozen.json`.
- A breaking change needs a new version of that contract and the agreement of the maintainer first. Open an issue.
- `lib/`, `components/` and the database tables are internal.
- **Evidence:** what the documentation claims must have a test or a recorded result. Change a capability's class only in `docs/capabilities.json`, with its evidence, then run `npm run docs:capabilities`.

---

## Security Boundaries & Rules

1. **Server-Side Credentials Only:** Never expose tokens or secrets to client components. Never use `NEXT_PUBLIC_` for sensitive environment variables.
2. **Scanned Code Untrusted:** Reeprov never executes or imports code from scanned repositories or external agent runtimes.
3. **Route Security Parity:** Any newly added API route under `/app/api/` must be registered in the route security matrix and audited against mode-specific auth controls.
4. **No Private Absolute Paths:** Never commit absolute paths like `/Users/...` or `/home/...`. Use repository-relative links.
5. **Synthetic Fixtures Only:** Test fixtures and demo data must be strictly synthetic, sanitized, and free of real personal or operational secrets.

---

## How to Add Features

### Adding an Evaluator Adapter
Implement the evaluator interface defined in `lib/core/evals/` and register it in the eval registry. Add test coverage in `tests/` with synthetic datasets.

### Adding a Framework Adapter
Framework-specific adapters belong in community packages or `examples/integrations/`. Ensure they comply with the [Contributor Adapter Contract](docs/integrations/frameworks.md).

### Modifying Schema or Migrations
If updating database or trace schemas:
- Provide backward-compatible serialization where possible.
- Update migration scripts in `scripts/db-migrate.ts`.
- Document schema changes in `CHANGELOG.md`.

---

## Pull Request Guidelines

1. Create a feature branch from `main`: `git checkout -b feature/my-improvement`.
2. Follow the `.github/PULL_REQUEST_TEMPLATE.md` checklist.
3. Ensure `npm run ci` passes cleanly.
4. Update `CHANGELOG.md` under `[Unreleased]` or current beta section.

## Code of Conduct

All contributors and participants agree to abide by our [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
