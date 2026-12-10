# Browser testing

Playwright Chromium acceptance lives in `tests/browser/`.

```bash
npm run build
npx playwright install --with-deps chromium
npm run test:browser
```

CI job `browser` in `.github/workflows/ci.yml` uses `runs-on: ubuntu-24.04`. Playwright 1.57 cannot install Chromium on Ubuntu 26.04 (`ubuntu-latest` as of late 2026).

On failure CI uploads `playwright-report/`, `test-results/` (traces, screenshots, video), and `docs/sprints/s15.1-screenshots/`. Artifacts must not contain ingest keys.

`npm run ci` does not run Playwright (no network/browser dependency in the default suite).
