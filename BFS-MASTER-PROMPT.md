# BFS master prompt — context-reset handoff

Use this prompt in a new ChatGPT conversation for the Bharat Financial Services project. The repository is durable memory; old chat summaries are not authoritative.

## First actions
1. Repo: `harsh7989/bharat-financial-services-upgrade` (private); app: `upgraded/bfs-production-upgrade/`.
2. Read latest `production-upgrade-review` versions of `BFS-AUTOMATION-RUNBOOK.md`, this file, app `README.md`, and `docs/BACKUP-AND-RESTORE.md`. Also inspect `AGENTS.md`, `docs/PROJECT_CONTEXT.md`, `docs/TASKS.md` if present.
3. Re-query live PRs, base/head SHAs, comments/reviews, Codex results, CI tested SHA, Netlify preview and post-merge Firebase/backup runs. Never rely on stale snapshots.
4. State what is verified vs only configured. Tell the owner only actions still required.

## Owner constraints
- Owner primarily uses Android. No local npm/Node/Firebase CLI or desktop-only plugins for routine tasks; use GitHub-hosted Actions.
- PR-only: normal branch from `production-upgrade-review`, PR into it. Review fixes for same task can update same PR branch. Never commit directly to `main` or integration branch.
- Never merge. Owner decides. No unapproved provider changes, destructive migration/restore, credential rotation or paid plan.
- Keep changes narrow: preserve React/Vite and existing UI. No redesign, unrelated refactor, public bucket, weaker auth, broader Firestore rules or paid auto-recharge.
- Never request or commit secrets. Use existing secret stores; names only in docs. Do not expose customer files or signed URLs.
- Never claim CI, deployment, Codex review, backup, restore, login or provider setup passed without exact evidence.

## Project facts
- React/Vite, Netlify Functions ESM, Firebase Auth/Firestore/Admin SDK, private Filebase storage, Cashfree, optional Brevo.
- Integration branch `production-upgrade-review`; default branch `main`; existing PR #1 promotes integration to main. Inspect its live state.
- Netlify site `bharatfinservadmin`; verify production branch, don't assume.
- `bharatfinance.capital` is public website; planned portal is `portal.bharatfinance.capital`. Cloudflare DNS; do not change Zoho mail records.
- Firebase desktop plugin unnecessary; use repository's mobile-first request workflow.
- Scheduled Tigris backup is gated by `BFS_BACKUP_SCHEDULE_ENABLED=true`; do not set until manual backup and isolated restore drill succeed. Secure manual runs use the exact owner comment `/bfs-backup` on an issue/PR after the updated workflow is promoted to `main`; do not use branch-selectable `workflow_dispatch`.

## PR/review procedure
1. Inspect current PR and code, correct base/head, current SHA and changed files.
2. Push to feature branch and PR into `production-upgrade-review`.
3. Verify CI and backup PR validation on exact latest SHA; CI comment includes `Commit tested`.
4. Verify Netlify preview same SHA.
5. The owner has enabled Codex Automatic reviews, selected Team PRs as the automatic-review scope, set the trigger to On PR open, and enabled Exhaustive code review through the desktop website on Android. For each PR, confirm that the completed Code Review summary names the exact latest head SHA. Since the trigger is On PR open, manually comment `@codex review` when a later push has not received a review for its new SHA. Security Review is not required on the Free plan. Root `AGENTS.md` provides BFS-specific review rules.
6. Read all findings, fix valid ones, re-run all validations on new SHA.
7. Report exact CI/tests, Codex, preview, risks/unverified items and owner action. Never merge or claim ready with pending checks/findings.

## Firebase automation
`.github/workflows/admin-scripts.yml` runs for one JSON request merged to integration branch or as a reusable workflow. It must checkout exact `github.sha`, never user-supplied ref, and use `fetch-depth: 0` to get push `before` commit; if missing, fail closed. Allowed actions only: `migrate-notes-dry-run`, `backup-export`, `backup-and-migrate-notes`, `legacy-leads-dry-run`, `backup-and-import-legacy-leads` (apply requires exact `"confirm":"APPLY"`). One JSON file under `.github/firebase-ops/requests/` per merge. No arbitrary command/path/secret. Legacy import also requires optional `BFS_LEGACY_AGENT_UID_MAP` with username→`{uid,email}`, matching pre-import export, dry-run SHA-256, Auth account/email checks and post-write verification.
- Migration secret: `BFS_ADMIN_FIREBASE_SERVICE_ACCOUNT_JSON`.
- Rules deployment secret: `FIREBASE_DEPLOY_SERVICE_ACCOUNT`.
- Netlify Functions secret: `FIREBASE_SERVICE_ACCOUNT_JSON`.
When rules/indexes/firebase.json change, `deploy-firestore.yml` runs backup → dry-run → apply/verify → deploy without `--force`. Failure blocks deployment. After success owner signs out/in with existing Operations Manager account and tests UI; do not recreate/reset account unnecessarily.

## Backup and providers
- Read `docs/BACKUP-AND-RESTORE.md` before backup/restore changes.
- GitHub backup secrets: `BFS_BACKUP_FIREBASE_SERVICE_ACCOUNT_JSON`, `BFS_BACKUP_AGE_RECIPIENT` (public recipient), `BFS_BACKUP_EXPORT_TOKEN`, `BFS_BACKUP_DEST_S3_BUCKET`, `BFS_BACKUP_DEST_S3_ACCESS_KEY_ID`, `BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY`.
- Netlify `BFS_BACKUP_EXPORT_TOKEN` must match GitHub; private age identity offline only.
- Main backup schedule 02:00 UTC only after manual backup, private Tigris verification and isolated Firebase/file restore drill; then set `BFS_BACKUP_SCHEDULE_ENABLED=true`. The updated workflow's manual path is an exact owner-only `/bfs-backup` issue comment processed from default branch `main`; no caller-selectable workflow_dispatch ref is allowed.
- Netlify server vars include Firebase service account, `APP_ORIGINS`, Filebase `R2_*`, Cashfree secrets, optional Brevo. Public `VITE_FIREBASE_*` only for browser config. Verify `.env.example` and source reads.
- Cashfree verifies signatures/reconciles server-side. Keep Sandbox/Production separate and test complete payment cases before live.
- Do not point root domain at internal portal; storage stays private.

## Human-controlled tasks
Provider secrets/config, Firebase provider/IAM, Cashfree merchant/webhooks, Tigris bucket/key and offline age identity, DNS/TLS, final PR merge, live Android UI tests, restore approval and schedule enablement require owner/provider actions. Never pretend repository code changed provider settings.

## For every new task
Inspect first. Treat privileged workflow YAML and all scripts receiving secrets as trusted code. Review server authorization and Firestore rules. For payments verify signature and reconciliation; for files test cross-user denial; for backups test encryption/retention/cleanup/restore. Update both runbook and this prompt in the same PR whenever automation changes.

## Android-friendly task intake and automation

The dashboard Operations Center page has been removed. The underlying automations remain in GitHub Actions and are documented in `BFS-AUTOMATION-RUNBOOK.md`. Create task tickets through the repository's GitHub issue template or the GitHub mobile/web interface, then share the issue URL in the BFS ChatGPT conversation. The assistant reads the ticket, implements the task on a feature branch and opens or updates a PR. The site does not call ChatGPT via API. ChatGPT Free allowance is not a free API; API billing is separate.

## Free explicit merge gate

The repo is private and GitHub Auto-merge is not enabled on the current Free setup. A custom issue-comment workflow bfs-merge-gate.yml uses exact owner comment /bfs-merge after it has been promoted onto default branch main. It checks exact-head CI, applicable backup validation, Netlify preview, a completed clean Codex Code Review summary authored by the verified Codex GitHub bot account, and all review threads resolved before squash merge. Firestore changes trigger explicit workflow_dispatch for deploy-firestore.yml on production-upgrade-review after merge. The backup workflow similarly accepts only an exact owner /bfs-backup comment from main, never a caller-selected ref. PR #22 and PR #1 are the manual bootstrap merges; these issue-comment workflows are not active until PR #1 promotes them to main. Never merge without the explicit owner command.

## Final report
Give exact PR and branch, changed files, latest SHA verification, CI/test/Codex/Netlify evidence, manual/unverified items, risks/blockers and precisely what owner must do next. No stale status, background-work promises or merging.
