# Reeprov OS design tokens

Tokens live in `app/globals.css` (`--os-*`). Dark is the default `html` class; light is `reeprov.os.theme=light`.

| Token | Role |
| --- | --- |
| `--os-bg` / `--os-chrome` / `--os-surface` | Canvas, chrome, panels |
| `--os-border` | Thin separators |
| `--os-text` / `--os-muted` | Hierarchy |
| `--os-accent` | Teal identity |
| `--os-ok` / `--os-warning` / `--os-danger` | Semantic states |
| `--os-mono` | IDs, hashes, commands |

Primitives: `WorkspaceHeader`, `EmptyState`, `ErrorState`, `EvidenceBadge`, `MetaField`, `OsInspector`, command palette item.

Existing `components/ui/*` and proof-layer views remain. Dark mode maps common `slate-*` utilities on `.os-legacy-page` until those views are retokenized.
