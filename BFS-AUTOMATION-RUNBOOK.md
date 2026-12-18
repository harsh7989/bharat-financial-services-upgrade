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
| Codex Code Review (Free) | Automatic review on PR open (owner has exhaustive review enabled); manual `@codex review` when a later head needs a fresh review | Codex reviews the PR diff and follows root `AGENTS.md` | Confirm the latest completed review names the exact head SHA; do not infer that a later push was reviewed. Security Review is not a Free-plan requirement |
| `.github/workflows/ci.yml` | PR and push to integration branch | Node 22, `npm ci`, checks, tests, Vite build, `node --check`, actionlint; PR comment states tested SHA | Not a live Firebase/Cashfree or UI test |
| `.github/workflows/backup-pr-validation.yml` | PR touching app/backup paths | Checks, backup-script syntax and production build | Does not prove provider backup/restore |
| Netlify Git integration | PR updates | Isolated deploy preview | Preview is not production and does not prove production env values/backend |
| `.github/workflows/admin-scripts.yml` | Request JSON pushed to integration branch; reusable call | Strictly validates one allowlisted Firebase operation and runs it on GitHub runner | Check Actions result, exact SHA, logs and artifact |
| `.github/workflows/deploy-firestore.yml` | Integration push changing rules/indexes/firebase.json | Backup → migration dry-run → apply/verify → rules/index deploy | Owner must test staff login after deploy |
| `.github/workflows/backup.yml` | Owner-only exact `/bfs-backup` issue comment from default branch; daily 02:00 UTC schedule gated by repo variable | Encrypts Firestore/Auth metadata and incremental private Filebase objects to private Tigris | Manual trigger works only after workflow is promoted to `main`; schedule stays off until backup and isolated restore drill pass |
| Netlify payment/file functions | Authenticated app activity or Cashfree webhook | Server-side orders/payment links, webhook verification, signed file access, metadata and PDF generation | Provider config and end-to-end website tests |

### Codex Code Review on the Free plan

The owner has confirmed these Codex settings through the desktop web interface opened on Android:
- Automatic reviews: enabled.
- Trigger: On PR open.
- Exhaustive code review: enabled.
- Automatic-review scope: Team PRs (the review-scope option selected in Codex settings).

For each PR, confirm the completed review summary names the exact current head SHA. Because the selected trigger is On PR open, do not assume every later push to an already-open PR has been reviewed automatically. After a new commit, check the Codex summary; if it does not name the new head SHA, post the exact comment `@codex review`. Fix valid findings and resolve each review thread only after verifying its fix.

Security Review is not required for the owner's Free plan. Code Review can identify some security-related issues, but it does not replace CI, permission tests, human review or live tests. Never claim a Security Review result when no result exists.

The root AGENTS.md contains project-specific review rules. Keep it current as architecture and workflows change.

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

### Staff document deletion permission

The `files.delete` permission (Documents group, **Delete documents**) together with `files.read` allows staff to delete ordinary customer document attachments only on leads/applications they can already access. The backend additionally requires the staff member's existing lead/application scope and active session. It does not permit staff to delete administrator visit photographs or generated final customer PDFs. In the lead tools UI, staff see document upload only with both `files.read` and `files.upload`, Delete only with both `files.read` and `files.delete`, and Replace only when both upload and delete permissions (plus readable access) are present. System Owner retains existing visit-image and generated-PDF controls. Verify both an authorized staff account and a read-only account; direct API denial is also covered by `file-delete-access.test.mjs`.

### Lead-to-employee assignment

The Operations Manager and Business Administrator built-in roles receive the dedicated `leads.assign_staff` permission through a shared, read-only effective-permission policy. Existing `staffRoles` documents are not mutated during login or role bootstrap, so this grant requires no authorization-data migration. New built-in role documents also include the permission explicitly. Custom staff roles do not inherit it and need the explicit permission in their role template.

In a lead's details drawer, authorised staff can assign or reassign up to 10 active, email-verified employees. The employee must have `leads.read_assigned` (company-wide readers already see the lead), and their programme scope must match the lead. Before an assignment write, missing or non-canonical lead programme values are normalized and persisted as `agentType: 'csc'`; Banking Sales remains `agentType: 'sales'`. The lead creator retains access through `ownerUid`; the assignment list controls additional staff access. Assignments can be cleared, and stale/inactive/out-of-scope assignments are shown and removed when saved.

The authenticated Netlify Function `manage-lead-assignment` provides the eligible employee list and performs the write. It validates the actor's assignment permission and existing lead access, validates each target's Firebase Auth role/email verification/disabled state, rechecks current `staffAccess` and `staffRoles` documents in the Firestore transaction, rejects stale concurrent edits, updates `assignedStaffUids`, writes an audit log and creates notifications for newly assigned employees. Firestore client write rules remain closed; no direct client-side lead update is introduced.

Automated coverage: `tests/lead-assignment-access.test.mjs` covers assignment route permission, actor lead scope, active/verified employee state, current role/access linkage, read permission, programme scope, legacy CSC normalization and the 10-employee input limit. `tests/staff-role-permissions.test.mjs` verifies the built-in effective grant without Firestore writes; `tests/firestore-rules.test.mjs` guards safe defaults for legacy owner/assignment fields. After deployment, test assigning a harmless test lead to a Verification Officer, confirming the officer can open it and save verification, then removing the assignment and confirming the officer loses access after the lead list refreshes/sign-in as applicable.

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

GitHub default branch is `main`. Its `backup.yml` is scheduled daily at 02:00 UTC (08:00 India time), but scheduled runs are blocked unless repo variable `BFS_BACKUP_SCHEDULE_ENABLED` is exactly `true`. Both scheduled and manual jobs execute the trusted workflow from `main` and check out the event SHA on `main`.

Manual backup does not use `workflow_dispatch`, because that trigger allows a caller to select an untrusted feature ref whose workflow code could expose repository secrets. Instead, after this workflow is promoted to `main`, the repository owner can post the exact comment `/bfs-backup` on an issue or PR. The workflow accepts it only when the comment author is the verified owner login and numeric GitHub account ID. Issue-comment workflows execute from the default branch; the job never checks out PR code.

Before enabling schedule:
1. Netlify `backup-export` is deployed and unauthenticated access fails closed.
2. Six GitHub Actions secrets are configured and matching Netlify token exists: `BFS_BACKUP_FIREBASE_SERVICE_ACCOUNT_JSON`, `BFS_BACKUP_AGE_RECIPIENT` (public recipient only), `BFS_BACKUP_EXPORT_TOKEN`, `BFS_BACKUP_DEST_S3_BUCKET`, `BFS_BACKUP_DEST_S3_ACCESS_KEY_ID`, `BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY`.
3. After the secure backup workflow is present on `main`, the owner posts the exact comment `/bfs-backup`; the job succeeds and encrypted objects are confirmed in private Tigris.
4. Restore drill succeeds against isolated Firebase test project, including decrypting a sample Filebase document.
5. Only then set `BFS_BACKUP_SCHEDULE_ENABLED=true` and verify next scheduled run.

Age private identity stays offline. Firestore/Auth export is logical and does not contain password hashes/salts or restore passwords. Dry-run first; never test restore against production. As of inventory date backup+restore success is not verified; keep schedule disabled.

## 9. Human/provider-controlled tasks

The repository cannot silently create/rotate GitHub or Netlify secrets, configure Firebase provider/IAM, Cashfree merchant/webhooks, Tigris bucket/key, offline age identity, Cloudflare DNS/Netlify domains/TLS or Zoho records. Owner must merge PRs, test live Android UI, approve restore drill, and only then enable schedule. Do not claim provider setup is complete without evidence.

## 10. Release checklist and change discipline

For every PR: inspect live base/head/files; verify CI and backup validation for exact latest SHA; confirm Netlify preview for same SHA; confirm Code Review for the exact SHA; do not require Security Review on Free; read all findings and fix valid ones; re-run on new SHA; explain warnings/untested areas; owner merges; inspect post-merge Firebase/backup/Netlify workflow; owner performs live test.

Inventory snapshot 15 December 2026: PR #22 remains open/unmerged. The current follow-up changes address the new Codex findings by removing branch-selectable backup dispatch, authenticating the Codex summary author in the merge gate, and correcting the backup checkout documentation. Recheck live SHA, CI, Netlify and Codex results after each update. Firestore deployment, manual backup, restore drill and staff login remain unverified. PR #1 is still the required promotion path to `main` before the owner-only `/bfs-backup` and `/bfs-merge` issue-comment triggers can run from the default branch. Keep the Tigris schedule gated pending a successful backup and isolated restore. This is a historical snapshot, not current truth.

Whenever automation changes, update this runbook and `BFS-MASTER-PROMPT.md` in the same PR: workflow/triggers, trusted ref/SHA, permissions, secret names, automated/manual boundary, tests, failure behavior and owner actions. Never store secret values or customer data.


## Legacy lead import safeguards

The optional legacy importer defaults to read-only dry-run. Applying requires a private pre-import Firestore export, an exact source-data match, an Auth UID/email mapping, an identical dry-run plan SHA-256, exact APPLY confirmation and post-write read-back verification. Optional secret name: BFS_LEGACY_AGENT_UID_MAP.
## Android Operations Center and task intake

The authenticated admin dashboard includes an Operations Center. It is a mobile-first control panel, not a public website. It links the PR, preview, Actions, Firebase operations, backup/restore guide, runbook and master prompt.

To submit a task:
1. Open the admin dashboard and choose Operations Center.
2. Enter a task title, desired result and optional acceptance criteria.
3. Tap Create private GitHub task and submit the pre-filled issue.
4. Copy the issue URL and paste it into the BFS ChatGPT conversation. The assistant reads the issue and repository instructions, implements the task through the connected GitHub tools, opens/updates a PR and reports verified results.
5. The GitHub issue remains the persistent task record even if the ChatGPT conversation is lost.

This is the no-extra-cost Android task-intake route. The page does not embed a ChatGPT model. ChatGPT Free message allowance cannot be consumed from a custom webpage as a free API; OpenAI API billing is separate. No API key is used by the Operations Center.

## Free explicit merge gate

GitHub native Auto-merge is not enabled for this private Free repository. Repository metadata reports allow_auto_merge=false; GitHub's documented feature availability for private repositories requires Pro, Team or Enterprise. Do not upgrade or make the repo public for this project.

The free alternative is .github/workflows/bfs-merge-gate.yml. It runs on issue_comment events once the file is on the repository default branch main. The owner can comment exactly:

/bfs-merge

on an eligible PR targeting production-upgrade-review. It verifies:
- the comment is from the repository owner and the PR is open, same-repository, non-draft and targets production-upgrade-review;
- the latest CI and applicable backup validation are green on the exact PR head SHA;
- the Netlify deploy preview is green on the same SHA;
- the latest Codex Code Review summary is complete for that SHA and reports zero unresolved findings;
- all inline review threads are resolved and GitHub confirms the PR is mergeable;
- the PR head is unchanged immediately before merge.

Only then does it squash-merge. If Firestore rules/indexes/firebase.json changed, it explicitly dispatches deploy-firestore.yml on production-upgrade-review after merging. This is needed because workflows triggered by GitHub's GITHUB_TOKEN do not automatically trigger normal push workflows. The owner must still inspect the post-merge deployment and test the application.

Bootstrap limitation: the issue_comment workflow must exist on main before it can respond. PR #22 must first be reviewed and manually merged into production-upgrade-review. Then the existing PR #1 must promote the updated integration branch (including bfs-merge-gate.yml) to main. Those two initial merges are manual bootstrap steps. After PR #1 has merged, /bfs-merge can be used on later PRs. The gate is not active for PR #22 while its findings remain unresolved and never merges without the exact owner comment.

## Automation audit checklist

| Automation | Source | Trigger / automated work | What still needs human verification |
|---|---|---|---|
| Build, tests and syntax checks | .github/workflows/ci.yml | PR and integration push; Node 22, npm ci, npm check/test/build, Node syntax | Confirm the latest run tested the current SHA |
| Workflow syntax | ci.yml actionlint | Runs during CI for the listed workflow YAML | Add every new workflow to the actionlint list |
| Backup-code PR validation | .github/workflows/backup-pr-validation.yml | App/backup PR paths, package check and build | Does not prove Tigris backup/restore |
| Netlify deploy preview | Netlify Git integration | PR updates create a preview | Confirm success status for exact PR SHA and test the UI |
| Codex Code Review | Automatic on PR open (exhaustive enabled); manual @codex review for later heads if needed | Codex reviews diff and follows AGENTS.md | Check completed review SHA and resolve real findings. Security Review is not required on Free |
| Firebase admin operations | admin-scripts.yml + strict request validator | One approved request JSON on integration branch, or trusted reusable call | Inspect Actions result, exact SHA, logs and artifact |
| Firestore rules/index deployment | deploy-firestore.yml | Backup, migration dry-run/apply/verification, then deploy | Deployment now checks out the exact triggering SHA; test staff login afterward |
| Optional legacy importer | migrate-legacy-leads.mjs + admin-scripts.yml | Dry-run default; apply only with export, checked Auth mapping, matching plan hash and APPLY | Independently verify username→UID/email mapping; inspect backup artifact and import result |
| Encrypted off-site backup | backup.yml | Owner-only /bfs-backup issue comment from main; gated 02:00 UTC schedule | Manual issue-comment trigger works after promotion to main; keep schedule off until manual backup and isolated restore drill pass |
| Cashfree | Netlify functions and webhooks | Server-side order/link management, signed webhook reconciliation | Merchant settings, sandbox/provider tests and production activation |
| Private files and PDF | Netlify functions and Firestore rules | Signed private upload/download, document metadata, PDF background work | End-to-end cross-user access, deletion and PDF testing |
| Operations Center | Admin-only dashboard + GitHub issue template | Creates a persistent task issue and links all workflows/docs | Share the issue URL in ChatGPT so the assistant can implement it |
| Merge gate | bfs-merge-gate.yml | Exact owner comment /bfs-merge after promotion to main | PR #22 and PR #1 bootstrap merges are manual; each later merge still requires the owner command |

A configured workflow is not proof of a successful provider operation. CI is not Firebase deployment, Netlify production deploy, Cashfree settlement, Tigris backup/restore or live login verification.



### Staff lead-list permissions and role summaries

Staff lead lists are loaded through the authenticated `list-workspace-leads` Netlify Function. The function revalidates the live staff access record, role, read permission, programme scope and owner/assignment UID before returning records, and strips the legacy private `internal` field. Staff clients refresh the server-authorized list every 15 seconds. Firestore client rules remain closed; the endpoint uses the Admin SDK only after the same request-level authorization checks and re-filters every returned record. The selected lead drawer closes as soon as a confirmed refreshed list no longer contains that lead.

The admin-staff-access role-list response applies the same read-only effective built-in permission policy used by authorization. Staff & Permissions role cards therefore show leads.assign_staff for built-in Business Administrator and Operations Manager roles even when their persisted role documents predate the policy; custom roles are unchanged.
