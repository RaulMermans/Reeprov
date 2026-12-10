# ADR: Reeprov OS shell

## Status

Accepted for Sprint 14.

## Context

Studio was a collection of dashboard pages behind a top nav. Engineering capabilities (capture, replay, compare, eval, regression) existed, but the UI still read as integration monitoring.

## Decision

Introduce a persistent OS shell around existing Studio routes:

- Application chrome (`components/os/*`) owns navigation, command palette, status bar, theme, and a metadata inspector.
- Domain pages keep using existing APIs and proof-layer components.
- Canonical execution evidence, replay, fork, and evaluation validity stay on the server.
- URLs remain the shareable source of domain identity (`/dashboard/runs/:id`, compare query params).
- localStorage is limited to theme, sidebar collapsed, and inspector width.

## Consequences

- Legacy routes stay live. `/dashboard/projects` is the Agents workspace; `/dashboard/agents` is an alias.
- Public demo allowlists new read routes explicitly. Mutations stay denied.
- Graph node inspection remains in the execution canvas. The OS inspector shows run metadata, not a second evidence engine.
