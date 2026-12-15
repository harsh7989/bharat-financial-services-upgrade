# Production Readiness Plan

**Audit baseline:** 16 December 2026  
**Application branch:** `production-upgrade-review`  
**Working release PR:** #26, `feat/lead-staff-assignment`  
**Audited PR head:** `86c8779c1ca4365b6354abd31d74f68783792b64`  
**Release decision:** **NO-GO for production deployment until the blocking checks below are complete.**

This is a release checklist for the BFS customer-lead, agent-onboarding, verification, document and payment workflow. It records code-level work separately from live acceptance and provider/recovery evidence. A passing build is not proof that Firebase Rules, Cashfree, Filebase or restore operations work in the live environment.

## 1. Current verified state

On the audited PR head:

- BFS CI passed: **96 Node tests, 0 failures**, source checks, server syntax checks and Vite production build.
- The CI now runs the Firebase Auth and Firestore emulators; the real rules integration harness passed for active/suspended agents, staff assignment and programme scope, notifications, private notes and generated-file metadata.
- `npm audit --audit-level=high` passed with **0 vulnerabilities** in the audited lockfile.
- Backup PR validation passed its syntax/check/build workflow.
- Netlify Deploy Preview reported success for the exact PR head.
- PR #26 remains open and unmerged. No production deployment was made.
- The user confirmed that the Verification Officer can sign in and see the leads assigned to that account, with the visible lead total matching the assigned list.
- A fresh Codex review is unavailable because the repository's Codex review usage limit was reached. The most recent completed no-major-issues review predates the latest changes and is not treated as approval of this head.

### Changes now present in PR #26

- Staff workspace leads are fetched through the authenticated `list-workspace-leads` endpoint. It checks live staff access, role permission, programme scope and owner/assignment before returning records; legacy `internal` notes are stripped.
- Selected lead details close when the server-confirmed lead list no longer authorises that lead.
- Lead assignment writes validate actor and employee access, role, programme scope and concurrent assignment state.
- Lead status changes re-check the staff access record, role, auth-time cutoff and lead assignment inside the transaction.
- Application review transactions re-check the reviewer’s live session, review permission, role and programme scope.
- Lead creation commits the lead, notification, audit event and idempotency record atomically. A retry of the same unchanged form returns the original lead rather than making a duplicate.
- Telephone verification saves re-check current lead access and the active role, validate the active questionnaire in the transaction, and atomically commit verification history, audit event and idempotency record.
- Agent suspension is exposed through an admin-only Agents view. Suspended/pending markers block protected API and Firestore access while Firebase Auth is disabled and refresh tokens are revoked.
- Uploads first land in a temporary staging namespace, are validated and copied to a fresh permanent private key, and are linked to Firestore only after checks. This prevents a still-valid upload URL from overwriting an already-confirmed permanent file.
- Staff file listing does not include generated final-PDF metadata. Final customer PDF and visit-image operations remain administrator-only.
- Netlify's configured Node runtime was moved from Node 20 to Node 22; package engines were aligned.

## 2. Six owner acceptance tests

These must be performed on the latest green Deploy Preview using existing employee accounts and non-sensitive test records. Do not reset or recreate the existing Operations Manager or Verification Officer accounts.

| # | Acceptance test | Current state | Evidence still required |
|---|---|---|---|
| 1 | Existing staff login, activation and fresh sign-in | **Partial** — Verification Officer successfully signed in to the preview | Sign out/back in; verify active role label and assigned permissions. Then test a controlled role/session cutoff with a test employee, not a production employee. |
| 2 | Assigned vs unassigned and wrong-programme lead access | **Partial pass** — assigned leads are visible to the Verification Officer | Confirm an unassigned lead is hidden, a lead assigned to another employee is hidden, CSC/Sales scope is enforced, and removing an assignment removes the lead and closes its drawer. |
| 3 | Verification Officer loads questions/history and saves verification | **Code hardened; live acceptance pending** | Save one harmless verification on an assigned test lead; verify it appears once in history and remains after sign-out/sign-in. Retry the same request and confirm only one record exists. |
| 4 | Read-only employee reads history but cannot save | **Code tests exist; live acceptance pending** | Use an account with `verification.read` but no `verification.create`; confirm history loads and save returns a permission error with no new record. |
| 5 | Staff file deletion and protected file categories | **Code tests exist; live acceptance pending** | Test staff with both `files.read` and `files.delete` against a disposable customer document; test read-only staff; verify staff cannot delete visit images or generated PDFs and cannot enumerate generated-PDF metadata. Test upload, preview, download and cleanup with a harmless sample PDF. |
| 6 | Suspended/stale staff sessions, internal notes and final PDF | **Code controls present; live acceptance pending** | With a disposable test agent, suspend and reactivate; verify Auth disable/revocation and API/Firestore denial. Test staff suspension/stale session separately. Verify internal notes and final PDF endpoints deny staff and allow only the System Owner. |

### Safe test data

Use one newly created, clearly labelled test lead with fictional customer details and no real PAN, Aadhaar, bank statement, payslip or customer document. Use an existing disposable test agent account for suspension testing. Do not suspend a real partner or employee as a test.

## 3. Blocking production gates

### P0 — must be complete before production

1. **Firestore Rules Emulator tests — passed on the audited head**
   - CI starts both Firebase Auth and Firestore emulators and executes `tests/firestore-rules-emulator.mjs`.
   - The emulator run passed the active/suspended agent cases, agent notification denial, current/stale staff sessions, assigned/unassigned leads, programme scope, migration gate, admin-only notes, generated-file denial and notification access.
   - Keep this emulator job mandatory for every rules change. Extend it when new collections or rule paths are added; the source assertions remain supplementary, not a replacement.

2. **Six live acceptance tests**
   - Complete the table in section 2 on the exact preview commit that will be merged.
   - Record the tester, commit, test account role, expected result and actual result. Avoid putting personal data or credentials in the record.

3. **File upload and PDF end-to-end**
   - Upload a harmless sample PDF to a test lead; confirm staging-to-private promotion, content-type/magic validation, SHA-256 metadata, preview/download and removal of staging object.
   - Confirm a second PUT to an old presigned staging URL cannot change the already-confirmed permanent object.
   - Test invalid type, oversize, expired upload, duplicate file, storage copy failure and Firestore transaction failure. Confirm reservations and orphan cleanup remain correct.
   - Test final PDF generation, download, access denial to staff and the System Owner-only deletion path.

4. **Cashfree sandbox end-to-end**
   - Create an order/link and complete a provider sandbox payment.
   - Verify the raw webhook signature, successful order reconciliation and application/lead state transition.
   - Replay the same webhook and verify no duplicate payment, fee or status side effect.
   - Test cancelled/expired links, replacement links, underpayment, exact payment, overpayment and mismatched amount.
   - Verify sandbox and production environments never reconcile against one another. Do not switch production credentials on until the sandbox path is green.

5. **Isolated restore drill**
   - Restore a recent encrypted offsite backup to a separate Firebase test project and a separate private object-storage test location.
   - Verify Firestore records, Auth account metadata, rules/indexes, at least one private document, document metadata/hash and a generated PDF can be recovered.
   - Verify an employee can sign in after the documented recovery procedure (passwords are not part of an Auth export and may require a reset).
   - Measure actual recovery point and recovery time. Do not enable scheduled backups or claim disaster recovery is proven until this drill passes.

6. **Release source and workflow alignment**
   - The default branch `main` is still at `66a0fd266ae8a2ac73a879708e827b83343d2100` and does not currently contain the unpacked application folder expected by the backup workflow.
   - PR #1 (integration `production-upgrade-review` → `main`) is still open. Do not promote only PR #26 or deploy production from a partial branch.
   - Reconcile stacked PRs and selectively port required changes; avoid merging an old branch wholesale over the latest integration code.
   - Ensure the workflow that schedules backups checks out trusted default-branch code and that the app folder exists on that branch before enabling it.

### P1 — should be complete before a public launch

7. **Security/dependency scanning — dependency audit passed; SAST still open**
   - `npm audit --audit-level=high` now runs in PR CI and passed with 0 vulnerabilities for this lockfile. The vulnerable `websocket-driver` entry was updated to 0.8.3 and pinned by an override.
   - CodeQL/SAST and a complete human review of the latest diff are still required before public production. The Codex usage limit prevented a fresh automated review of the current head.

8. **Sensitive-data operations**
   - Confirm exact personal data collected and why. Minimise collection and retention of PAN/Aadhaar, bank statements, payslips and property documents.
   - Establish a written access-review, retention/deletion, subject-request, incident response and breach-handling process. Confirm the privacy notice and consent language with qualified Indian legal/privacy counsel for the actual BFS business model.
   - Ensure support/audit logs never contain passwords, Firebase tokens, signed URLs, full identity numbers, document bodies or Cashfree secrets.
   - Confirm vendor terms, data-processing arrangements, private bucket policy, backups and access controls for Firebase, Netlify, Cashfree and Filebase/Tigris.

9. **Operational hardening**
   - Add alerting for webhook failures, stuck application payments, upload staging cleanup, PDF jobs, backup failures and repeated authentication denials.
   - Add a scheduled cleanup/reconciliation path for orphaned upload staging objects and stale upload reservations.
   - Review retention and access for audit logs, notifications, lead records and files.
   - Review CSP and other browser security headers in report-only mode first; Cashfree and upload/download flows may require explicit origins.
   - Review pagination and query costs for the server-side workspace lead endpoint before the record volume grows. The current staff list endpoint reads the authorised lead result as a whole rather than exposing a paginated cursor.

10. **Business readiness**
    - Confirm the correct public domain and internal portal host. The intended split has been public `bharatfinance.capital` and an internal portal subdomain; DNS/Netlify mappings must match the final decision.
    - Verify legal name, contact phone/email, physical address, fee schedule, refund/cancellation policy, privacy notice, terms and customer support process. Do not publish placeholder or unapproved business details.
    - Confirm that the customer-facing site, lead desk, onboarding and staff portal all point to the intended production environment.

## 4. Additional regression and abuse tests

- Cross-user IDOR: change lead ID, application ID, file ID, upload ID, verification ID and job ID in requests; access must remain tied to the authenticated owner/assignment and role.
- Concurrency: revoke assignment/suspend user during status update, verification save, application review, file confirmation and PDF generation; operations must fail or remain consistent.
- Idempotency: replay lead creation and verification saves; same key/same payload returns the original record, same key/different payload is rejected.
- Upload edge cases: mismatched file extension/content type, polyglot file, zero-byte file, oversized upload, duplicate SHA-256, expired URL, staging object overwrite and CopyObject failure.
- Cashfree edge cases: repeated/out-of-order webhooks, invalid signature, stale signature timestamp, mismatched order/link, partial/overpayment, cancellation and environment mismatch.
- Staff matrix: all permission combinations relevant to leads, verification, applications, payments, files, staff management and role-template management. Read-only permissions must never permit writes.
- Recovery/operations: backup failure, upload cleanup failure, PDF timeout, Cashfree outage, Firestore unavailable and role/session revocation should produce recoverable states without duplicate or partial business records.

## 5. Release sequence

1. Keep PR #26 unmerged while emulator rules coverage and current CI are reviewed.
2. Complete live acceptance tests #1–#6 on the exact preview commit; use only disposable test data/accounts.
3. Complete Cashfree sandbox and upload/PDF end-to-end tests.
4. Run the isolated restore drill and fix the default-branch backup workflow/source layout.
5. Reconcile remaining feature PRs against the final integration branch. Port only necessary non-duplicated fixes; close superseded PRs after confirming their changes are present.
6. Merge the complete, accepted release into `production-upgrade-review`; run the Firestore backup/migration/deploy workflow for that exact trusted SHA if rules/indexes changed; confirm marker and deploy logs.
7. Verify all workflows and Netlify preview on the exact final integration SHA.
8. Promote the complete integration release to `main` through the promotion PR, not a partial direct commit. Confirm the production backup workflow is operable from `main`.
9. Only after owner approval, configure/verify the production Netlify domain, Firebase/Cashfree production environment, object storage and DNS. Run a short production smoke test with controlled accounts and no real personal data.

**Do not mark the system production-ready solely because PR CI and the Deploy Preview are green.** The six real account tests, Firebase Emulator rules suite, Cashfree sandbox, live upload/PDF test and isolated restore drill are release evidence, not optional polish.
