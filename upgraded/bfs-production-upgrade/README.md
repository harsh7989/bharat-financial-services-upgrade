# Bharat Financial Services — secured upgrade foundation

This project keeps the existing React/Vite interface and visual style. The supplied deployed ZIP is **React + Vite**, not Next.js. The upgrade does not convert it to Next.js or replace Firebase.

The package now includes Firebase Authentication, Firebase custom-claim role checks, Firestore-backed lead records, Netlify server functions, private Filebase S3-compatible object storage, Cashfree server-side order/payment verification, lead sharing, document and visit-image management, telephone verification history, applicant registration/review, and background PDF generation.

> **Deployment status:** this is an implementation package for staging. It has not been connected to your live Firebase, R2, Cashfree or Netlify accounts, and it has not passed live end-to-end tests. Do not use real customer data until the setup and test checklist below is completed.

> **Build validation note:** source syntax and local route/import checks passed in the preparation environment. The npm registry timed out while dependencies were being installed, so a production Vite build could not be run here and no `package-lock.json` could be generated. On your development machine, run `npm install`, then `npm run build`; commit the generated `package-lock.json` before staging deployment.

## 1. Run and check the project

Requirements: Node.js 20 or later.

```bash
npm install
npm run lint:syntax
npm run build
npm run dev
```

The Vite development server is for local UI work. Authenticated API functions require the Netlify Functions runtime and server environment variables; use Netlify CLI for a realistic local backend test or deploy to a separate staging site.

## 2. Free-first service design

| Area | Service | Cost approach |
|---|---|---|
| Frontend hosting and API | Netlify | Free plan, subject to 300 monthly credits and hard usage limits |
| Authentication | Firebase Authentication | Email/password; avoid phone OTP/SMS |
| Database | Cloud Firestore | Firebase Spark free quota; one free database per project |
| Private files | Filebase S3-compatible Object Storage | Free-tier capacity is 5 GB; the app stops new uploads at 4,000,000,000 bytes to preserve about 1 GB of headroom |
| Payments | Existing Cashfree account | Keep the current gateway; transaction fees/offer eligibility are controlled by Cashfree |
| Email | Firebase verification + optional Brevo | Brevo is optional; without it, in-app notifications still work |
| PDF | `pdf-lib` | Free/open-source library; no external conversion API |

No paid application subscription is required by this source code. This does **not** guarantee zero cost at every usage level. Netlify can pause a Free site after its credit cap; Firestore stops serving requests after Spark quotas are exceeded; Filebase storage and API quotas can be exceeded; Cashfree can charge payment fees under the merchant's terms. Do not enable paid plans or automatic recharge without approval.

## 3. Firebase setup

1. Open Firebase Console and select the existing project.
2. In **Authentication → Sign-in method**, enable **Email/Password**.
3. In **Project settings → Your apps**, register/use the Web App and copy its web config.
4. In **Firestore Database → Rules**, deploy the included `firestore.rules`. The browser client can read authorised leads and notifications only; privileged writes go through server functions.
5. Deploy indexes with `firebase deploy --only firestore:rules,firestore:indexes` if using Firebase CLI. There are no required composite indexes in this revision; the index file is included for consistency.
6. Create the first admin user in **Authentication → Users** (or register through the application after the first staging deployment). Copy that user's Firebase UID.
7. Create a Firebase service-account private key from **Project settings → Service accounts**. Store the entire JSON securely as the Netlify variable `FIREBASE_SERVICE_ACCOUNT_JSON`; never put it in `VITE_` variables, the source repository, or this chat.
8. Activate the primary administrator through the dashboard's one-time **Administrator account setup** screen after the first deployment. The only eligible email is the fixed owner mailbox `harsh.sharma@bharatfinance.capital`. The server checks the current Firebase Authentication user record, email verification and enabled state; an atomic Firestore marker prevents another UID from claiming initial setup. No `ADMIN_BOOTSTRAP_EMAIL` environment variable is required. Do not widen the allowlist or grant the primary-admin bootstrap to another account.

After the System Owner is active, assign Neeraj's existing verified account (`neerajsaxena@bharatfinance.capital`) the built-in **Business Administrator** role from **Staff & Permissions**. If that account was previously granted a legacy `admin` claim, the System Owner can migrate it to the Business Administrator staff role from the same screen. Existing passwords are preserved. Neeraj can then invite employees, assign built-in or custom roles, and suspend/revoke employee access without Firebase Console or code changes.

The built-in roles include Business Administrator, Operations Manager, Lead Manager, Loan Officer / Processor, Digital Seva / CSC Manager, Digital Seva / CSC Coordinator, Banking Sales Manager, Finance & Payments Officer, Verification Officer, Customer Support Executive, Telecaller / Customer Relationship Executive, and Read-only Auditor. Business Administrators can create custom permission combinations but cannot grant the protected System Owner role. Agent programme scope and lead assignment scope are enforced separately from the UI.

Employee onboarding: choose **Add an employee**, enter the employee's name and work email, and choose a role. Existing verified Firebase accounts keep their password and can be assigned immediately. New or unverified accounts remain pending until the matching email is verified; new accounts receive a one-time password-setup link. The employee receives access only after the administrator activates the selected role. The employee must sign out and back in to refresh the Firebase custom claim.

The `staffRoles` documents are authoritative for employee permissions. Custom claims carry only the staff role identifier; server functions and Firestore rules independently validate permissions, programme scope and assigned-record scope. A backend-only `staffAccess/{uid}` record also tracks whether the employee is active, which role is current, and the earliest permitted authentication time. Suspension, revocation and role changes invalidate old sessions at both the Netlify and Firestore layers. Changes to staff roles are audit logged.

### Required legacy lead-note security migration

**Run the backup, dry-run and apply steps below while PR #14 is still unmerged.** This migrates production data under the currently deployed rules and creates the completion marker before the PR's new Firestore rules deploy. If PR #14 is merged first, staff and agent direct lead views will remain blocked until the migration succeeds.

Migrate legacy `leads.internal` fields into the backend-only `leads/{leadId}/adminNotes/current` subcollection before staff or agents read lead documents under the new rules. The Firestore rules fail closed: until the migration script completes and verifies a full second scan, only the System Owner can read lead documents directly.

Run this from `upgraded/bfs-production-upgrade` in a trusted shell with the existing Firebase service-account credential supplied through the local `FIREBASE_SERVICE_ACCOUNT_JSON` environment variable. Never paste the credential into chat, source control or command history.

First run a dry run and inspect the counts:

```bash
node scripts/migrate-internal-notes.mjs
```

Then, after backing up Firestore and confirming the dry-run results, apply the migration:

```bash
node scripts/migrate-internal-notes.mjs --apply
```

The apply run closes the migration marker before changing records, preserves any existing non-empty adminNotes, moves legacy `internal` fields out of readable lead documents, and backfills missing or unrecognised `agentType` values to `csc` (explicit `sales` values are preserved). It then scans the full leads collection again. The marker is opened only when the verification scan finds zero remaining legacy `internal` fields, zero unnormalised programme types, and no migration failures. Confirm the output shows `failed: 0`, `remainingLegacyFields: 0`, `remainingUnnormalizedAgentTypes: 0` and `migrationMarkerCompleted: true`. Do not manually create or edit this marker. If the script fails, staff and agent direct lead reads remain blocked; inspect the credential/permission problem and safely rerun the script.

After verifying success, unset the local credential variable. Do not share or upload it.


For emergency recovery only, a trusted operator may use `scripts/set-user-role.mjs` from Cloud Shell/local shell with `FIREBASE_SERVICE_ACCOUNT_JSON` stored securely in that shell. Never expose general role assignment through a public endpoint or browser UI.

Seed the editable telephone verification questionnaire once:

```bash
node scripts/seed-verification-questions.mjs
```

### Optional legacy lead migration

The original demo stored an array in `bfs_demo/leads`. Back up Firestore first. Create real Firebase Auth users for each agent, then create a JSON mapping from the old `username` value to the new Firebase UID. Set it as `LEGACY_AGENT_UID_MAP` in your trusted shell and run:

```bash
node scripts/migrate-legacy-leads.mjs
```

The importer skips records marked as demo, skips records without a UID mapping, does not overwrite an existing lead with the same ID, and leaves the old `bfs_demo/leads` source document unchanged. Every imported lead gets a canonical `agentType` (explicit `sales`/`csc` values take precedence; otherwise legacy `agent: 'Sales'` becomes Sales, and missing or unrecognised values default to CSC). A legacy `internal` note is written only to the backend-only `leads/{leadId}/adminNotes/current` subcollection and is never copied onto the readable lead document. Inspect the migration counts before switching users to the new collection.

### Manual Firestore export (free alternative to paid backup features)

Before migrating or changing production rules, run this with Firebase service-account credentials in a trusted shell:

```bash
node scripts/export-firestore-backup.mjs
```

It writes a JSON export in the current folder with restrictive local file permissions. It exports Firestore documents and nested subcollections but **does not export Filebase object contents**. Keep the export in a secure offline location. Do not commit it to GitHub.

## 4. Filebase S3-compatible private object storage

1. Keep the existing Filebase Object Storage bucket private. Do not enable public bucket access.
2. The application currently uses legacy environment-variable names beginning with `R2_`, but it can connect to Filebase through its S3-compatible API. Set `R2_ENDPOINT=https://s3.filebase.io`; the S3 region is `auto`.
3. Configure these server-only Netlify variables: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` and `R2_ENDPOINT`. `R2_ACCOUNT_ID` is not read by the current storage client. Filebase access keys are account-level credentials with broad bucket permissions, so protect them as high-privilege secrets and never expose them in browser variables or source code.
4. Apply the Filebase-compatible CORS policy in `docs/r2-cors.json` to the production bucket. From a trusted shell with AWS CLI configured for your Filebase credentials, run:

```bash
aws --endpoint-url https://s3.filebase.io --region auto s3api put-bucket-cors \
  --bucket YOUR_FILEBASE_BUCKET_NAME \
  --cors-configuration file://docs/r2-cors.json
```

5. Verify the policy:

```bash
aws --endpoint-url https://s3.filebase.io --region auto s3api get-bucket-cors \
  --bucket YOUR_FILEBASE_BUCKET_NAME
```

6. Keep the bucket private. Browser uploads/downloads use short-lived, backend-signed URLs. Metadata and verified Lead/Application IDs are stored in Firestore.

The code stops new uploads when its accounting reaches 4,000,000,000 bytes (4 GB decimal), below Filebase's documented 5 GB free storage allowance. This is an application-level ceiling, not a provider quota or a guarantee that the free tier will accommodate the full amount. Filebase's published free tier also includes 5 GB of monthly object-storage bandwidth; verify the current account limits before using real customer files. The storage counter assumes objects are created and deleted through these functions. Manually adding or removing objects makes the counter inaccurate; reconcile it before using a pre-populated bucket.\n\nBrowser upload URLs now write only to a temporary `staging/uploads/` object key. The backend checks the uploaded size and file signature, copies the verified bytes to a unique server-owned key under `private/`, and records the verified hash. Reusing the original five-minute URL can only rewrite the temporary object; it cannot replace the permanent file linked to the record. Expired staging objects are cleaned on subsequent upload/confirmation requests.

File constraints: PDF/JPG/PNG/DOC/DOCX, max 15 MB per file. PDFs and JPG/PNG images can be embedded in the final PDF. DOC/DOCX originals remain downloadable and are listed as not embedded; no paid conversion service is used. The built-in PDF standard fonts have limited Unicode support, so non-Latin text (including Devanagari) may render as `?`; verify names/addresses before relying on generated files.

## 5. Cashfree setup

1. Start with Cashfree **Sandbox** credentials in Netlify environment variables.
2. Configure a Cashfree webhook for:

```text
https://YOUR-SITE.netlify.app/.netlify/functions/cashfree-webhook
```

3. Add a separate Cashfree **Payment Link** webhook for:
```text
https://YOUR-SITE.netlify.app/.netlify/functions/cashfree-payment-link-webhook
```
Subscribe to `PAYMENT_LINK_EVENT`. Keep both webhook URLs: `cashfree-webhook` handles website-created PG orders, while `cashfree-payment-link-webhook` handles dashboard-created Payment Links. Configure each webhook in the matching Sandbox or Production merchant environment.

4. Configure the webhook signing secret to match the Cashfree client secret used by the corresponding environment.
4. The registration form reads the current fee from a read-only endpoint; the backend still decides the payable amount. The backend verifies the Cashfree webhook signature from the raw request body and independently fetches the Cashfree order before marking it successful. Never mark a payment successful from the browser redirect.
5. Test successful, failed and pending payment paths in Sandbox. Only after these tests should production keys be installed.
6. Set the admin registration fee through the admin Payments area; default is ₹499.

Cashfree's processing charges are outside this project's control. Its promotional pricing is limited to eligible new merchants and subject to offer terms. Confirm the pricing attached to your existing merchant account before accepting live payments.

## 6. Netlify environment variables

Set all variables under **Project configuration → Environment variables**. Values without `VITE_` are server-only and must never be exposed to the browser.

### Public Firebase Web App settings (these are the only `VITE_` values)

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`

### Public business contact and identity settings

The public Contact Us page displays the supplied business details by default:

- Business name: Bharat Financial Services
- Support email: bharatfinservbly@gmail.com
- Support phone: +91 7017902097
- Business address: 00, DD Puram, Bareilly, Uttar Pradesh 243122, India

Optional `VITE_PUBLIC_SUPPORT_EMAIL`, `VITE_PUBLIC_SUPPORT_PHONE`, `VITE_PUBLIC_BUSINESS_ADDRESS` and `VITE_PUBLIC_LEGAL_NAME` variables may override these defaults. Confirm the name and address match the merchant KYC/registered details before Cashfree review.

### Server-only variables

- `FIREBASE_SERVICE_ACCOUNT_JSON` — complete service-account JSON, stored as a secret environment variable.
- `APP_ORIGINS` — comma-separated exact HTTPS origins allowed to call authenticated functions: `https://bharatfinance.capital,https://www.bharatfinance.capital,https://bharatfinservadmin.netlify.app`. The legacy `APP_ORIGIN` variable is still accepted for compatibility.
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME`
- `R2_ENDPOINT` — Filebase S3 endpoint: `https://s3.filebase.io` (region: `auto`). The `R2_` prefix is a legacy code variable name.
- `CASHFREE_ENV` — `sandbox` initially; use `production` only after tests.
- `CASHFREE_CLIENT_ID`
- `CASHFREE_CLIENT_SECRET`
- `CASHFREE_API_VERSION` — website PG-order API version; `2023-08-01` remains the existing default.
- `CASHFREE_PAYMENT_LINK_API_VERSION` — optional Payment Links API version; defaults independently to `2026-01-01` so the two API families do not override each other.

### Optional email variables

- `BREVO_API_KEY`
- `MAIL_FROM` — a sender address verified in Brevo.
- `MAIL_FROM_NAME` — defaults to Bharat Financial Services.
- `ADMIN_NOTIFICATION_EMAIL`

Without Brevo, applicant and admin notifications are still written to the in-app notification system. There is no unofficial WhatsApp automation or paid SMS service.

After changing environment variables, trigger a fresh deploy because Vite's `VITE_` values are embedded at build time and the functions also need the server variables.

## 7. Deployment

Use a Git repository connected to Netlify so the `netlify/functions` directory is deployed with the static app. The included `netlify.toml` configures:

- Build command: `npm run build`
- Publish directory: `dist`
- Functions directory: `netlify/functions`
- Node.js 20

Deploy to a **separate staging site** first. Do not overwrite the currently live demo until the staging checklist passes. Netlify Drop is not the preferred production route for this project because you need versioned source code and function deployment.

## 8. End-to-end staging checklist

- [ ] Enable Firebase Email/Password authentication.
- [ ] Create a separate staging Firebase project or clearly isolated staging collections.
- [ ] Create admin user and assign `admin` custom claim with the role script.
- [ ] Confirm admin login and agent login with assigned `agent` custom claims.
- [ ] Confirm an agent cannot read a lead owned by another agent.
- [ ] Confirm no frontend code contains demo passwords or secret credentials.
- [ ] Confirm applicant registration and email verification.
- [ ] Confirm duplicate email/mobile application rejection.
- [ ] Confirm Filebase upload, size limit, content signature, private download and cross-lead access denial.
- [ ] Confirm PDF, image, DOC and DOCX handling, including visible not-embedded entries.
- [ ] Confirm visit-image gallery, replace and delete actions.
- [ ] Confirm telephone questionnaire records are retained as history and are admin-only.
- [ ] Confirm at least one supporting document is required before agent approval.
- [ ] Confirm Cashfree Sandbox success, failure, pending and duplicate webhook behaviour.
- [ ] Confirm agent login is denied before payment verification and admin approval.
- [ ] Confirm approval assigns a custom claim to the same applicant UID and generates one Agent ID.
- [ ] Confirm applicant/admin in-app notifications; optional Brevo email if configured.
- [ ] Confirm the Free-tier usage dashboard and set a manual review alert before limits are reached.
- [ ] Confirm manual Firestore backup and Filebase object backup/recovery procedure.
- [ ] Re-test Android Chrome and desktop layouts.

## 9. Important operational limits and known gaps

- This is a staging-ready implementation, not a certificate of legal or security compliance. Have your business/legal advisor approve the documents collected, privacy notice, retention period, consent and lawful basis before storing real customer financial documents.
- No antivirus/malware scanning service is included. Upload validation checks size, declared MIME type and file signature; it is not a substitute for malware scanning. Avoid opening untrusted DOC/DOCX files.
- Aadhaar/PAN are not collected during applicant registration. Collect them only if necessary, lawful and with an approved process. Internal application approval is not government-issued CSC certification or accreditation.
- There is no automatic public lead share. Shared links require Firebase sign-in and the recipient must already be authorised for that lead.
- SMS and WhatsApp Business API notifications are not included because they are not reliably free. In-app notifications are built in; email is optional.
- Firestore Spark does not include paid backup/PITR features. Use the manual JSON export script and separately back up Filebase objects.
- If a provider's free quota is exceeded, a service can stop or charges may apply under its terms. No application can guarantee permanent zero cost while processing real payments and storing unlimited files.


## Cashfree dashboard Payment Links

Follow [`docs/CASHFREE-PAYMENT-LINKS.md`](docs/CASHFREE-PAYMENT-LINKS.md) to attach a unique external Cashfree Link ID to an application or customer lead, configure the signed Payment Link webhook, and test Sandbox reconciliation. UPI is available as a payment method through the Cashfree link where enabled by the merchant account. This source does not implement a separate raw UPI VPA/QR/UTR reconciliation flow.
