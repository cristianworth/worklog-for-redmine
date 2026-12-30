# Contributing

Thanks for helping improve Worklog for Redmine. Start with the [README](README.md), [architecture](docs/architecture.md) and [roadmap](ROADMAP.md). The product interface is in Brazilian Portuguese; new identifiers and technical comments use English. Follow existing conventions and keep changes focused.

## Set up and verify

Use Node.js 24.20 or newer within 24.x and `npm ci`. No API key or private database is required to run the tests or demo. For UI work, prefer `npm run build:demo` and `npm run preview:demo` with the fictional examples.

Run `npm run verify` before a pull request; it runs the tests, local build, root demo build/audit and Pages build/audit with its different base path. Manually verify changed interactions, including keyboard use and a narrow viewport. The test suite uses Vitest; BDD/Cucumber and tests that only mirror implementation are not required.

For presentation changes, follow the [interface guide](docs/interface.md): shared color tokens, coordinated weekday colors, passive SVG brand, local font fallbacks and fictional screenshot data. Keep day grouping separate from receipt status and verify both root and Pages asset paths.

## Issues and pull requests

For a bug, include the application version, browser/Node version, mode (demo/local), reproduction steps, expected and observed behavior. Use fictional task IDs, observations and screenshots. For a feature, describe the workflow problem before proposing a new dependency or layer.

Keep each pull request cohesive. Explain the resulting behavior, relevant trade-offs, checks actually run and known limitations. Preserve public contracts and avoid unrelated renames or formatting churn. Update current guides when behavior changes; record delivered changes in the changelog after the release/version decision. Historical release entries and tags must not be rewritten.

Reuse or open an issue when work needs tracking; do not duplicate completed milestones. Use a short work branch from the current remote `master`, preserving unrelated local changes and commits. Target `master` and relate the issue when applicable; keep the PR in draft while review or validation is pending.

Review the diff and checks for the current SHA before integration. Merge requires Cristian's approval of the diff and authorization to integrate; later content changes require renewed review and approval. Green CI does not authorize merge, and direct pushes to `master` require explicit authorization. This process does not grant operational permissions beyond the current request. After an authorized merge, check CI, deployment and the published demo before reporting publication.

## Invariants worth preserving

- Saving drafts never submits hours. Submission requires saved data, review and explicit confirmation.
- Activities come from one catalog per configured Redmine instance; project context does not duplicate catalog rows.
- Confirmed/existing/started/uncertain receipts stay protected. Reconciliation reads; it never repeats creation. Explicit time-entry deletion uses the verified remote ID and preserves an audit receipt; only acknowledged remote deletion allows local removal. See [deletion and recovery](docs/time-entry-deletion.md).
- Batch preflight covers the whole selection before the first write. Later failure preserves partial results. No automatic resume.
- A template never overwrites an existing day, including a saved empty day. Issue status changes are outside scope.
- Demo code cannot call the local API or include server modules, credentials, databases or private references.

Never create/delete real Redmine entries or modify issue statuses for routine tests. Do not open or rewrite another person's usage database. Use temporary SQLite stores and simulated services. Never commit `.env`, keys, databases, backups, spreadsheet/VBA material or real task descriptions. See [SECURITY.md](SECURITY.md) before reporting a sensitive issue.

## Publishing

For Windows launcher changes, run `npm run launcher:build` and `npm run launcher:check` on Windows. The smoke test uses a new temporary project and fictional SQLite, never usage data or credentials. The generated root `Worklog.exe` is ignored; commit its source, not machine-generated binaries. CI verifies the launcher before demo deployment.

Pull requests only verify. The established `master` workflow publishes the audited demo after all checks pass; no npm package or local backend is published. Forks must configure their own destination before enabling deployment. [Deployment instructions](docs/deployment.md) cover paths, permissions and rollback.
