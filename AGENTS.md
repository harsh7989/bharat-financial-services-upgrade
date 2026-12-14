# Bharat Financial Services — repository guidance

These instructions apply repository-wide. Preserve the existing React/Vite, Netlify Functions (ES modules), Firebase Auth/Firestore and private object-storage architecture.

## Code Review Rules

### Authentication and authorization
- Trace access from verified Firebase ID token through Netlify server-side authorization and Firestore rules. Never trust client-supplied role, agentType, UID, assignment, or ownership fields as authorization proof.
- Keep server-side checks and Firestore rules aligned. Do not broaden rules or accept missing/legacy fields as an authorization grant merely to make a UI screen work.
- Staff access must respect active staffAccess records, valid staffRoles, session cutoffs and permitted record scopes. A read-only permission must never be able to save or mutate data.
- The System Owner and administrative bootstrap paths must remain server-controlled. Do not move privileged role assignment into browser code.

### Lead, agent and internal-note data
- Normalize programme/agentType through the shared canonical helper; accepted stored programme values are only those explicitly supported by the application.
- Do not import stale staff assignment arrays or legacy authorization hints as grants. Reconcile ownership and assignments using the current trusted model.
- Keep administrator-only internal notes out of agent-readable lead documents. Use the dedicated protected subcollection/server path and confirm rules do not expose it to agents or applicants.
- Migrations must be idempotent, have a dry-run, verify their postconditions, and take a successful pre-migration backup before apply. A failed backup/dry-run/postcondition must block deployment.

### GitHub Actions and Firebase credentials
- Treat every workflow and script that receives a Firebase service-account secret as privileged trusted code.
- Never use a caller/input/dispatch-supplied branch or ref to select code executed with Firebase Admin credentials. Checkout the exact trusted triggering SHA; constrain reusable workflow callers to the named trusted workflow on the integration branch.
- For push-diff logic, fetch enough history to include the event's before commit and fail closed when that commit is absent.
- Keep workflow permissions least-privilege; never run pull-request code with production/service-account secrets. Never print credentials or put secret values in logs, artifacts, docs or request JSON.
- Never add arbitrary shell commands, script paths or unvalidated fields to Firebase operation requests.
- Privileged backup workflows must not use branch-selectable `workflow_dispatch` when repository backup credentials are available. Use scheduled runs on the default branch and an owner-only exact `issue_comment` command for manual runs; authenticate the owner by login and stable numeric account ID, require the default-branch ref, and check out only `github.sha` from that default-branch event. Never check out PR or feature-branch code in a job that receives Firebase/Tigris backup credentials.

### Payments, storage and documents
- Cashfree state is server-authoritative. Verify raw webhook signatures, reconcile with the provider and make webhook processing idempotent. Do not trust browser return URLs or client-supplied amounts.
- Keep Filebase/Tigris buckets private. Use server-authorized object access and narrowly scoped signed URLs; prevent cross-user reads/deletes and do not expose raw object credentials to the browser.
- PDF consolidation, uploads, confirmation, deletion and download flows must retain their existing authorization and integrity checks.

### Change scope and verification
- Prefer the smallest change that solves the reported issue. Do not redesign the UI, rename working files, migrate frameworks or refactor unrelated modules.
- Add/adjust tests for permission boundaries and failure cases. Run the repository's CI checks, Node syntax checks and actionlint through GitHub Actions; do not claim a live provider test from a unit test.
- For a release, compare CI's tested SHA, Codex review SHA and Netlify preview against the exact current PR head. A green older SHA is stale.
- Do not merge, deploy production, run a destructive migration/restore, rotate credentials or change provider settings without explicit owner approval.
