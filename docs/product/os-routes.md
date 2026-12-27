# OS navigation and route compatibility

Canonical nav: `lib/studio/navigation.ts`.

| Domain | Canonical route | Compatible aliases |
| --- | --- | --- |
| Overview | `/dashboard` | — |
| Agents | `/dashboard/agents` | `/dashboard/projects` |
| Investigations | `/dashboard/investigations` | `/dashboard/investigations/:id` |
| Executions | `/dashboard/runs` | `/dashboard/runs/:id` |
| Replay Lab | `/dashboard/replay` | `/dashboard/runs/compare` |
| Evaluations | `/dashboard/evals` | — |
| Regression Center | `/dashboard/regressions` | — |
| Connect Agent | `/dashboard/connect` | project wizard (private) |
| Settings | `/dashboard/settings` | private only |

Developer tools remain at `/dashboard/integrations`, `/dashboard/workflows`, `/dashboard/scanner`, `/dashboard/reports`, `/dashboard/campaigns` (`/dashboard/experiments` redirects).

Public Cloud Run allowlist: `scripts/cloud-demo-gateway.mjs`. New pages are listed there; settings, scanner, and mutations are not.
