# BFS automation and operations runbook

**Purpose:** source-controlled operating guide for the Bharat Financial Services (BFS) project. This is context-reset-safe documentation, not proof that provider settings or jobs have succeeded.

**Inventory date:** 15 December 2026. Always re-check live GitHub/Netlify/Firebase state before acting.

## 1. Project map

- Private repository: `harsh7989/bharat-financial-services-upgrade`.
- App root: `upgraded/bfs-production-upgrade/`.
- Integration/review branch: `production-upgrade-review`; GitHub default branch: `main`.
- Existing promotion PR #1 promotes integration branch to `main`; inspect its current head/base before relying on it.
- Netlify site: `bharatfinservadmin`; PR preview pattern: `https://deploy-preview-<PR-number>--bharatfinservadmin.netlify.app`.
- Stack: React/Vite, Netlify Functions (ESM), Firebase Auth/Firestore/Admin SDK, private Filebase S3-compatible storage, Cashfree and optional Brevo.
- `bharatfinance.capital` and `www` are for the public customer website. Future internal portal: `portal.bharatfinance.capital`. Cloudflare manages DNS; do not alter Zoho MX/SPF/DKIM records.
- Before any task, read this runbook, `BFS-MASTER-PROMPT.md`, app `README.md`, and `docs/BACKUP-AND-RESTORE.md` where relevant. Check `AGENTS.md`, `docs/PROJECT_CONTEXT.md`, `docs/TASKS.md` only if they exist.

## 2. Non-negotiable rules

1. PR-only. Never commit directly to `main` or `production-upgrade-review`. Create a feature branch from the latest integration branch and open a PR into it. Fix findings on the existing task PR when appropriate.
2. Never merge for the owner. No provider-console changes, live deploys, destructive migrations/restores, credential rotations or paid-plan changes without approval.
3. Owner primarily uses Android. Do not require local npm/Node/Firebase CLI or desktop-only plugins for routine work; use GitHub-hosted Actions.
4. Keep changes narrow. Preserve current stack/UI/files. No redesign, unrelated refactor, public storage, weaker auth, broader Firestore rules or paid auto-recharge.
5. Never commit or request secrets in chat. Service-account JSON, Cashfree/Filebase/Tigris credentials, age private identity, backup token, signed URLs and customer files stay in secret stores.
6. Every status is SHA-specific. Compare CI tested SHA, preview SHA and review SHA with the current PR head. Old green checks/reviews are stale.
7. Do not merge with required checks/reviews pending or valid findings unresolved. No rules deployment/data migration without backup, dry-run and migration verification.
8. Distinguish code present, CI passed, preview ready, provider configured, deployed, UI tested, backup completed and restore tested. Never infer one from another.
9. Do not use the legacy `main` Admin Scripts manual-dispatch workflow while it accepts an operator-supplied `ref`; it must not receive Firebase credentials until the hardened version is promoted through the integration-to-main PR.

## 3. Automation catalogue

| Component | Trigger | Automated work | Still requires verification |
|---|---|---|---|
| Native Codex automatic review | PR opened (and selected review trigger) | Codex reviews the connected repository automatically; Security Review can run whenever Code Review runs | Owner must enable repository Code Review, Personal Automatic Review and Security Review preferences once; confirm Codex reply on each PR |
| `.github/workflows/ci.yml` | PR and push to integration branch | Node 22, `npm ci`, checks, tests, Vite build, `node --check`, actionlint; PR comment states tested SHA | Not a live Firebase/Cashfree or UI test |
| `.github/workflows/backup-pr-validation.yml` | PR touching app/backup paths | Checks, backup-script syntax and production build | Does not prove provider backup/restore |
| Netlify Git integration | PR updates | Isolated deploy preview | Preview is not production and does not prove production env values/backend |
| `.github/workflows/admin-scripts.yml` | Request JSON pushed to integration branch; reusable call | Strictly validates one allowlisted Firebase operation and runs it on GitHub runner | Check Actions result, exact SHA, logs and artifact |
| `.github/workflows/deploy-firestore.yml` | Integration push changing rules/indexes/firebase.json | Backup → migration dry-run → apply/verify → rules/index deploy | Owner must test staff login after deploy |
| `.github/workflows/backup.yml` | Manual dispatch; daily 02:00 UTC schedule | Encrypts Firestore/Auth metadata and incremental private Filebase objects to private Tigris | Schedule is gated; enable only after manual backup and restore drill pass |
| Netlify payment/file functions | Authenticated app activity or Cashfree webhook | Server-side orders/payment links, webhook verification, signed file access, metadata and PDF generation | Provider config and end-to-end website tests |

### Native Codex automatic review — one-time account/repository setup

Use Codex's built-in GitHub integration instead of a custom GitHub Actions comment bot. This avoids giving an Actions workflow permission to impersonate a human reviewer and uses the review service that already posts Codex findings.

One-time setup in Codex settings (not GitHub Actions):
1. Open https://chatgpt.com/codex/settings/code-review while signed in.
2. Select `harsh7989/bharat-financial-services-upgrade` and enable Code Review for the repository.
3. Enable **Automatic review** in Personal preferences and choose the PR review trigger that should apply. Use the open-for-review trigger for every new PR; use the most comprehensive update trigger available if the settings expose one.
4. In the repository's **Review security vulnerabilities** preferences, enable **Auto security review**, choose which PRs receive it, and set its trigger to **Whenever code review runs**.
5. Open a small test PR after saving settings. Confirm the Codex review summary appears and Code Review completes. Confirm Security Review also appears if the feature is enabled for the account.

Codex also supports manual comments: `@codex review` and `@codex security review`. If an automatic review does not start, check the repository connection, repository Code Review toggle, Personal Automatic review toggle and trigger configuration, then use the exact manual comment.

The root `AGENTS.md` contains BFS-specific review rules that Codex reads from the repository. These guide review coverage; they do not replace CI, human approval or live tests. Do not use a custom Actions bot to post @codex commands unless the native feature is unavailable and a real end-to-end trigger has been verified.

## 4. Mobile-first Firebase operations

No Firebase desktop plugin or phone-side CLI is needed. Privileged operations run on GitHub-hosted runners.

Supported actions in `scripts/validate-firebase-ops-request.mjs`:
- {"action":"migrate-notes-dry-run"}` — can scan only.
- {"action":"backup-export"}` — Firestore export artifact, private for three days.
- {"action":"backup-and-migrate-notes","confirm":"APPLY"}` — Backup, dry-run, then migration apply.

Process: create a branch from latest `production-upgrade-review`; add exactly one JSON file under `.github/firebase-ops/requests/`; open PR to `production-upgrade-review`; await CI and Codex; owner merges; push triggers Admin Scripts; inspect Actions and artifact. One request per merge. Do not submit duplicate note migration when Firestore deployment already runs it.

Validator rejects unknown actions, extra keys and wrong confirmation. No arbitrary shell/script path or secret. Privileged workflow must checkout exact `github.sha`, never a caller-supplied ref, and use `fetch-depth: 0` so github.event.before exists for diff. If the before commit is missing, fail closed.

Separate credentials: Admin migration `BFS_ADMIN_FIREBASE_SERVICE_ACCOUNT_JSON`; Firestore deploy ``FIREBASE_DEPLOY_SERVICE_ACCOUNT`; Netlify Functions `FIREBASE_SERVICE_ACCOUNT_JSON`.

## 5. Firestore deploy and staff login

When Firestore rules/indexes/firebase.json change on `production-upgrade-review`, deployment workflow:
1. Exports and verifies non-empty Firestore pre-migration backup.
2. Runs migration dry-run.
3. Applies migration and verifies no legacy `leads.internal` remains and leads have canonical `agentType` (`csc` or `sales`).
4. Only on success deploys rules/indexes with Firebase CLI `firebase-tools@14.24.0`, without `--force`.

Any failure blocks rules deployment. Do not manually modify `settings/leadInternalNotesMigration`.

After successful deploy, owner signs out of the existing Operations Manager account, signs back in using the same email/password (do not recreate/reset it), confirms dashboard and authorized leads/actions, and tests Verification Officer read/save plus read-only denial where applicable. Deploy success is not proof of login success.

## 6. Netlify, secrets and domains

Netlify site `bharatfinservadmin` builds app with `upgraded/bfs-production-upgrade/netlify.toml` (Vite, `dist`, `netlify/functions`). Preview and production are separate; verify Netlify's configured production branch instead of assuming. Changing env values requires a fresh deploy because Vite public config is embedded at build.

Variable names only; never print values:
- Browser Firebase: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`.
- Server Firebase/origins: `FIREBASE_SERVICE_ACCOUNT_JSON`, `APP_ORIGINS`.
- Private Filebase (legacy `R2_` prefix): `R2_ENDPOINT` (`https://s3.filebase.io`), `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; verify whether `R2_ACCOUNT_ID` is used before setting.
- Backup export: `BFS_BACKUP_EXPORT_TOKEN` (must match GitHub secret).
- Cashfree: `CASHFREE_ENV`, `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET`, `CASHFREE_API_VERSION`, optionally `CASHFREE_PAYMENT_LINK_API_VERSION`.
- Optional Brevo: `BREVO_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME`, `ADMIN_NOTIFICATION_EMAIL`.

Use app `.env.example` and actual source reads before changing variables. Never prefix private/server secrets with `VITE_`. Do not point root domain at internal portal; verify Netlify custom domains, Cloudflare DNS, TLS and `APP_ORIGINS`. Do not change Zoho mail records.

## 7. Cashfree

Expected webhook URLs:
- `https://bharatfinance.capital/.netlify/functions/cashfree-webhook` (website PG orders).
- `https://bharatfinance.capital/.netlify/functions/cashfree-payment-link-webhook` (dashboard Payment Links / `PAYMENT_LINK_EVENT`).

Configure correct Sandbox/Production merchant environment. Backend sets amount, validates raw-body signature and reconciles with Cashfree; browser redirect is not authoritative. Test success, failure, pending, duplicate delivery, underpayment, exact payment, overpayment, cancellation/expiry and replacement-link paths in Sandbox before live credentials. Merchant/provider settings and fees remain manual.

## 8. Filebase → Tigris backup and restore

Read `upgraded/bfs-production-upgrade/docs/BACKUP-AND-RESTORE.md` before changing backup/restore.

GitHub default branch is `main`. Its `backup.yml` is scheduled daily at 02:00 UTC (08:00 India time) but scheduled runs are intentionally blocked unless repo variable `BFS_BACKUP_SCHEDULE_ENABLED` is exactly `true`. It checks out `production-upgrade-review`.

Before enabling schedule:
1. Netlify `backup-export` is deployed and unauthenticated access fails closed.
2. Six GitHub Actions secrets are configured and matching Netlify token exists: `BFS_BACKUP_FIREBASE_SERVICE_ACCOUNT_JSON`, `BFS_BACKUP_AGE_RECIPIENT` (public recipient only), `BFS_BACKUP_EXPORT_TOKEN`, `BFS_BACKUP_DEST_S3_BUCKET`, `BFS_BACKUP_DEST_S3_ACCESS_KEY_ID`, `BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY`.
3. Manual `BFS encrypted off-site backup` workflow succeeds and encrypted objects are confirmed in private Tigris.
4. Restore drill succeeds against isolated Firebase test project, including decrypting a sample Filebase document.
5. Only then set `BFS_BACKUP_SCHEDULE_ENABLED=true` and verify next scheduled run.

Age private identity stays offline. Firestore/Auth export is logical and does not contain password hashes/salts or restore passwords. Dry-run first; never test restore against production. As of inventory date backup+restore success is not verified; keep schedule disabled.

## 9. Human/provider-controlled tasks

The repository cannot silently create/rotate GitHub or Netlify secrets, configure Firebase provider/IAM, Cashfree merchant/webhooks, Tigris bucket/key, offline age identity, Cloudflare DNS/Netlify domains/TLS or Zoho records. Owner must merge PRs, test live Android UI, approve restore drill, and only then enable schedule. Do not claim provider setup is complete without evidence.

## 10. Release checklist and change discipline

For every PR: inspect live base/head/files; verify CI and backup validation for exact latest SHA; confirm Netlify preview for same SHA; confirm native Codex Code Review and (when enabled) Security Review replies; read all findings and fix valid ones; re-run on new SHA; explain warnings/untested areas; owner merges; inspect post-merge Firebase/backup/Netlify workflow; owner performs live test.

Historical snapshot (15 Dec 2026): PR #22 open/unmerged at `49d65c026ebb040704360ab03835f0a1583748b8`; CI and backup validation passed that SHA (25 tests, non-blocking large-bundle warning); Netlify preview ready; Codex found P1 unsafe ref checkout and P2 missing push history on the prior SHA; PR #22 now contains fixes and the latest review is still pending; Firebase deployment/staff login not yet tested. `main` still had legacy Admin Scripts ref input; PR #1 promotion is how hardened workflow reaches main. Backup schedule gated pending successful backup and restore. Re-query live state; this snapshot is not current truth.

Whenever automation changes, update this runbook and `BFS-MASTER-PROMPT.md` in the same PR: workflow/triggers, trusted ref/SHA, permissions, secret names, automated/manual boundary, tests, failure behavior and owner actions. Never store secret values or customer data.
