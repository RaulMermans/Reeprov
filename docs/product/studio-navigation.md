# Studio Navigation & Workspace Structure

Reeprov OS is a desktop-first engineering workspace for inspecting, reproducing, comparing, and evaluating agent executions. It is not an agent framework.

Shell: `components/os/OsShell.tsx`. Route table: `docs/product/os-routes.md`.

## Primary domains

1. **Overview** (`/dashboard`): connected agents, investigation candidates, recent executions, evidence-backed comparisons.
2. **Agents** (`/dashboard/agents`, alias `/dashboard/projects`): project identity, integrations, capture capability profile.
3. **Investigations** (`/dashboard/investigations`): failed/degraded/eval-failing runs linked to existing execution views. Not a persistent case system.
4. **Executions** (`/dashboard/runs`): recorded runs and the visual execution canvas.
5. **Replay Lab** (`/dashboard/replay`): host-replay/fork prerequisites and saved comparisons (`/dashboard/runs/compare`).
6. **Evaluations** (`/dashboard/evals`): existing Eval Studio.
7. **Regression Center** (`/dashboard/regressions`): existing Regression Studio.
8. **Settings** (`/dashboard/settings`): private installs only.

Connect Agent (`/dashboard/connect`) is the onboarding entry. Command palette: ⌘K / Ctrl+K.
