# BFS encrypted off-site backup and restore

This runbook describes a zero-add-on-cost backup design for the production BFS project. It keeps **Firestore and Filebase as the live services** and uses a separate private Tigris bucket for encrypted backup copies. It does not migrate live data or change the customer-facing application.

The workflow is `.github/workflows/backup.yml`. It is scheduled daily at **02:00 UTC** and supports an owner-only manual request using the exact issue/PR comment **`/bfs-backup`**. The manual event is an `issue_comment` trigger, which GitHub runs from the repository's default branch; the job checks the exact repository-owner login and numeric account ID and checks out the default-branch event SHA. The workflow deliberately has no `workflow_dispatch` trigger because a caller-selected feature ref could change the workflow code that receives backup credentials. This manual trigger becomes available only after the updated workflow is promoted to `main`. A green workflow run is the evidence that a dated Firestore backup completed; a missed or failed run is not a backup.

## Architecture and trust boundaries

- Firestore and Firebase Authentication remain the live structured-data services.
- Filebase remains the live object store. The app's existing R2_* environment variable names are legacy names; their values must point to Filebase's S3 API (R2_ENDPOINT=https://s3.filebase.io).
- A new token-protected Netlify function, /.netlify/functions/backup-export, lists only the private/ object prefix and returns short-lived (one-hour) signed GET URLs. It never returns Filebase account credentials.
- GitHub Actions calls that endpoint using BFS_BACKUP_EXPORT_TOKEN, downloads only new or changed objects, encrypts each document with age, and sends the encrypted result to Tigris.
- Tigris is a separate private backup destination. Its endpoint is https://t3.storage.dev and its S3 region/signing value is auto.

**Never add the Filebase account access key or secret to GitHub Actions.** Filebase Free currently provides a single account key pair with broad account access. The backup function uses the existing server-only Filebase configuration inside Netlify and returns only limited, expiring download URLs. The GitHub runner does not receive the Filebase key pair.

## What is backed up

| Data | Contents | Tigris key |
|---|---|---|
| Firestore and Auth metadata | All top-level Firestore collections and recursively discovered subcollections; tagged Timestamp, Date, Bytes and DocumentReference values; Auth UID, email, email verification flag, disabled flag, custom claims, display name and creation time | firestore/YYYY-MM-DD.json.gz.age |
| Private Filebase documents | Objects under the private/ prefix: lead documents, visit images and agent-application documents. Each object is client-side encrypted before upload. | documents/<sha256-of-original-object-key>.age |
| Sync manifest | SHA-256 hashes of source object keys, ETags, sizes and retention timestamps. Original object keys and customer names are not stored in this manifest. | meta/filebase-object-manifest.json |

The Filebase object bytes are downloaded to the ephemeral GitHub runner, written temporarily with restrictive file permissions, encrypted with the age public recipient, and then uploaded. Temporary plaintext files are removed in the script's cleanup path. The Firestore/Auth export is compressed and encrypted before upload. The age private identity is never placed in GitHub, Netlify, or Tigris.

The Firestore export is a logical JSON export, not a native Firestore managed backup. It does not capture Firebase Auth password hashes/salts and does not create Auth accounts during restore. Read the Auth limitation below.

**Sensitive-data processing caveat:** during document backup, the GitHub-hosted Actions runner temporarily receives each original Filebase document in plaintext before encrypting it with age. The document is not committed to the repository or uploaded as a workflow artifact, and the runner workspace is ephemeral, but GitHub's runner infrastructure still processes the raw customer file. Confirm that this additional processor is acceptable under BFS's customer terms and data-protection obligations before enabling the production run. Tigris receives the age-encrypted copy only.

## Free-tier safeguards

The job deliberately stops before known free-tier ceilings rather than upgrading a plan or deliberately crossing a limit:

- **Tigris storage:** encrypted document objects are capped at 4 GiB; the combined bucket (documents, Firestore/Auth snapshots and manifest) is capped at 4.5 GiB. This leaves room for database snapshots while staying below the published 5 GB free Standard storage allowance. The workflow checks the combined cap before each daily Firestore upload, and the document sync independently checks both caps before downloading or uploading an object.
- **Filebase outbound transfer:** reserves no more than 4 GiB per UTC calendar month, below the Filebase Free plan's published 5 GB/month outbound bandwidth allowance. Reservations are written to the Tigris manifest before a download, so a failed retry cannot silently reuse the same allowance.
- **Netlify function usage:** the export function returns object metadata and signed URLs only; the file bytes travel directly from Filebase to the GitHub runner. It is called once per page of up to 25 objects. Netlify's current Free plan has a hard 300-credit monthly limit; functions consume compute and request credits, and the project pauses at the limit rather than auto-recharging. Check the site's actual plan and team usage before enabling the schedule. Keep auto-recharge off and do not upgrade to make the backup pass.
- **Tigris Class A operations:** object changes are capped at 2,500 per month. Each changed/deleted object uses a manifest write plus an object PUT/DELETE, leaving room for the daily Firestore uploads and listing operations.
- **Retention:** Firestore exports retain the latest seven daily files. Deleted Filebase objects are retained in Tigris for at least 30 days after the sync first notices their absence, then eligible encrypted objects are removed.
- **No full-bucket daily copying:** unchanged Filebase objects are skipped using the ETag manifest. Only new or changed files are downloaded. This is essential because Filebase Free has a monthly egress allowance.
- **No paid fallback:** if a safety limit, permission, or quota check fails, the job fails. Do not attach a payment method, upgrade a plan, or raise the code limits just to make a run pass.

These safeguards make the configured workflow fail closed; they cannot guarantee that providers will never change their terms, account policies or free allowances. Check current vendor pricing before relying on the free tier. For extra protection, set the GitHub Actions product budget to **$0** and enable **Stop usage when budget limit is reached** in GitHub billing. This prevents Actions overage charges but can stop jobs when included compute is exhausted. Do not enable paid runners or a paid Tigris plan.

The first document backup may take multiple monthly runs if the total source data is larger than the guarded monthly Filebase egress allowance. If encrypted documents plus Firestore exports do not fit below the Tigris storage cap, the workflow will stop without deleting the existing backup to make room. Measure the actual Filebase bucket size before the first run; “under 5 GB” is not precise enough to establish that the entire snapshot will fit.

## One-time setup

### 1. Create the Tigris bucket and a restricted key

1. Create a Tigris account using its free signup. The free account can be started without a payment card. Do not add a billing method or choose a paid plan.
2. Create a **private** Standard storage bucket dedicated to BFS backups. Do not enable public access.
3. Create an S3-compatible access key restricted to this one bucket, with read/write access needed for object listing, reads, writes and deletes. Do not reuse a key from another application.
4. Record the exact bucket name, access key ID and secret in a secure password manager. The secret is shown only when created.

Endpoint and region are fixed in the workflow:
- Endpoint: https://t3.storage.dev
- Region: auto

The workflow requires no custom Tigris domain, VPS, database, or paid add-on.

### 2. Generate and protect the age key pair in Codespaces

In the Codespaces terminal (repository root), install the free age command-line tool and generate a key pair:

    sudo apt-get update
    sudo apt-get install -y age
    # Keep this local-only file out of Git's staging area, while making it visible in the Codespaces file explorer.
    printf '\n/bfs-backup-age-identity.txt\n' >> .git/info/exclude
    age-keygen -o "$PWD/bfs-backup-age-identity.txt"
    chmod 600 "$PWD/bfs-backup-age-identity.txt"
    age-keygen -y "$PWD/bfs-backup-age-identity.txt"

The last command prints the public recipient beginning with age1. Save that public recipient in GitHub as BFS_BACKUP_AGE_RECIPIENT. In the Codespaces file explorer, download bfs-backup-age-identity.txt to your device and store it in a secure offline location. After confirming the downloaded copy opens, delete the workspace copy with rm -f ./bfs-backup-age-identity.txt. The .git/info/exclude rule is local-only and is not committed.

**Never commit or upload the private identity to GitHub, Netlify, or Tigris.** The workspace copy is only a temporary way to download it from Codespaces; remove that copy after the download. Keep at least one secure offline copy somewhere you can recover it from. Without the private identity, the encrypted document and Firestore backups cannot be decrypted. Do not paste the private identity into chat or terminal screenshots.

### 3. Create a backup export token

Generate a random 64-character hexadecimal token in the Codespaces terminal:

    openssl rand -hex 32

Copy the value directly into your password manager. Add that exact same value in two places:
- Netlify site environment variable: BFS_BACKUP_EXPORT_TOKEN
- GitHub repository Actions secret: BFS_BACKUP_EXPORT_TOKEN

Do not put the token in the repository, .env file, a VITE_ variable, or a chat message. If the token is ever exposed, replace it in both places.

### 4. Confirm existing Filebase server configuration in Netlify

In Netlify site environment variables, confirm the existing server-only settings:
- R2_ENDPOINT = https://s3.filebase.io
- R2_BUCKET_NAME = exact production Filebase bucket name
- R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY = the current Filebase account key pair
- FIREBASE_SERVICE_ACCOUNT_JSON = production Firebase service-account JSON used by the existing Netlify functions

Do not change or rotate working production Filebase credentials as part of this backup setup. These variables must remain server-only (never VITE_ prefixed). Do not add Filebase credentials to GitHub Actions.

### 5. Add these six GitHub Actions repository secrets

Open **GitHub repository → Settings → Secrets and variables → Actions → New repository secret** and add these exact names:

| Secret name | Value |
|---|---|
| BFS_BACKUP_FIREBASE_SERVICE_ACCOUNT_JSON | Minified one-line Firebase Admin service-account JSON for the production project |
| BFS_BACKUP_AGE_RECIPIENT | Public age recipient (age1...), not the private identity |
| BFS_BACKUP_EXPORT_TOKEN | The same random token added to Netlify in step 3 |
| BFS_BACKUP_DEST_S3_BUCKET | The new private Tigris bucket name |
| BFS_BACKUP_DEST_S3_ACCESS_KEY_ID | The Tigris key ID restricted to this bucket |
| BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY | The Tigris secret for that key |

The workflow does not need BFS_BACKUP_SOURCE_R2_* secrets, a Filebase access key, a Tigris endpoint secret, or a VPS. Do not create the old R2 source secrets from the previous runbook.

### 6. Configure GitHub Actions billing guard

In GitHub **Settings → Billing and licensing → Budgets and alerts** (wording may vary), create a budget for Actions:
- Budget: $0
- Turn on **Stop usage when budget limit is reached**.
- Enable usage alerts.

This uses any included GitHub Actions compute first; the zero-dollar stop prevents paid overage where the GitHub billing controls apply. If the included quota is unavailable or exhausted, the backup will fail rather than incur an intentional paid upgrade.

## First-run validation

Do not run the workflow until all setup steps are complete and the backup function has been deployed to the production Netlify site.

1. Verify that https://bharatfinance.capital/.netlify/functions/backup-export does **not** return a list of files without an Authorization token. An unauthenticated request must return 401 (or 503 before the token is configured).
2. Merge/deploy this branch through the normal review process so Netlify deploys the new function. The workflow schedule only activates after the workflow reaches the repository's default branch.
3. After the updated workflow is present on `main`, post the exact comment `/bfs-backup` as the repository owner on an issue or PR. The workflow must start from the default branch; do not select a feature branch or reintroduce `workflow_dispatch`.
4. Confirm the run succeeds. In the private Tigris bucket, verify it contains firestore/<UTC-date>.json.gz.age, documents/*.age, and meta/filebase-object-manifest.json. Do not make the bucket public to test it.
5. Verify that the workflow did not exceed its own guards and that the Tigris bucket's usage remains below 4.5 GiB.
6. Perform the restore drill below before treating the backups as proven.

Do not paste secrets, signed download URLs, customer documents, or decrypted exports into workflow logs, GitHub issues, or chat.

## Restore runbook

Use a trusted environment with Node.js 22, age, gzip, AWS CLI, and project dependencies (npm ci in upgraded/bfs-production-upgrade). Use a Tigris credential with read access to the backup bucket. Do not use the production Firebase service account for a test restore.

### 1. Download and decrypt a Firestore/Auth backup

Replace the date and bucket name with the values for a successful run:

    export T3_ENDPOINT="https://t3.storage.dev"
    export T3_REGION="auto"
    export T3_BUCKET="YOUR_TIGRIS_BUCKET"

    aws --endpoint-url "$T3_ENDPOINT" --region "$T3_REGION" s3 cp \
      "s3://$T3_BUCKET/firestore/YYYY-MM-DD.json.gz.age" \
      ./firestore-backup.json.gz.age

    age --decrypt --identity "$HOME/bfs-backup-key/identity.txt" \
      --output ./firestore-backup.json.gz ./firestore-backup.json.gz.age

    gunzip -c ./firestore-backup.json.gz > ./firestore-backup.json
    chmod 600 ./firestore-backup.json

Keep the decrypted file in a private local directory and remove it securely when the restore is finished.

### 2. Restore Firestore (dry run first)

Set FIREBASE_SERVICE_ACCOUNT_JSON in the local shell to a service-account JSON for the **destination** Firebase project. Its project_id must match --project-id. Do not paste or print the JSON:

    export FIREBASE_SERVICE_ACCOUNT_JSON="$(< /secure/path/test-project-service-account.json)"

    node scripts/restore-firestore-backup.mjs ./firestore-backup.json \
      --project-id YOUR_TEST_PROJECT_ID

The default is a dry run. It prints counts by collection path, the destination's current collection counts, exact document-path collisions, and planned writes, without printing document contents. You can restrict the restore:

    node scripts/restore-firestore-backup.mjs ./firestore-backup.json \
      --project-id YOUR_TEST_PROJECT_ID --collections leads,agentApplications

For an empty test destination after reviewing the dry-run output:

    node scripts/restore-firestore-backup.mjs ./firestore-backup.json \
      --project-id YOUR_TEST_PROJECT_ID --apply

The script refuses writes if exact document paths already exist unless --overwrite is supplied. --overwrite replaces documents included in the backup; it does not delete destination documents absent from the backup. Restore is not a database-wide transaction. If a network or permission error occurs after writes begin, inspect the destination before retrying.

### 3. Restore Auth claims (existing accounts only)

The backup contains Auth metadata and custom claims, but this export deliberately does not include password hashes or salts. The restore script does not create/delete Auth users and does not restore passwords, disabled state, email verification, or display names. --restore-claims finds an existing destination Auth user by UID first, then by email, and reapplies only that user's customClaims. Missing destination users are skipped.

For a combined Firestore-and-claims restore, create/import intended destination Auth users first, then run:

    node scripts/restore-firestore-backup.mjs ./firestore-backup.json \
      --project-id YOUR_TEST_PROJECT_ID --apply --restore-claims

Do not apply production role claims to accounts unless those privileges are intended in the destination project.

### 4. Restore an encrypted private document

In the restored Firestore metadata, find the document record under the relevant leads/{leadId}/documents, leads/{leadId}/visitImages, or agentApplications/{applicationId}/documents collection. Copy its objectKey and contentType into local shell variables. The Tigris backup object name is the SHA-256 hash of the exact original object key:

    export OBJECT_KEY='private/leads/REPLACE_WITH_ORIGINAL_OBJECT_KEY'
    export CONTENT_TYPE='application/pdf'
    KEY_HASH="$(printf '%s' "$OBJECT_KEY" | sha256sum | cut -d' ' -f1)"

    aws --endpoint-url "$T3_ENDPOINT" --region "$T3_REGION" s3 cp \
      "s3://$T3_BUCKET/documents/$KEY_HASH.age" ./document.age

    age --decrypt --identity "$HOME/bfs-backup-key/identity.txt" \
      --output ./restored-document ./document.age
    chmod 600 ./restored-document

To put the file back into the original Filebase bucket, use the Filebase credentials in a trusted local environment (never in GitHub Actions). The original object key must be preserved:

    export FILEBASE_ENDPOINT='https://s3.filebase.io'
    export FILEBASE_REGION='auto'
    export FILEBASE_BUCKET='YOUR_PRODUCTION_FILEBASE_BUCKET'

    aws --endpoint-url "$FILEBASE_ENDPOINT" --region "$FILEBASE_REGION" s3 cp \
      ./restored-document "s3://$FILEBASE_BUCKET/$OBJECT_KEY" \
      --content-type "$CONTENT_TYPE"

Use the Filebase key ID and secret from the Filebase dashboard in the local AWS credential profile; do not paste them into chat or commit them. Verify the restored object with head-object and a short-lived signed download. Do not use --delete.

## Restore drill — required acceptance test

Repeat this after the first successful backup and periodically thereafter. Do not use the production Firebase project as the restore target.

- [ ] Create an isolated Firebase test project with an empty Firestore database and a test-only service account.
- [ ] Download and decrypt the latest Firestore/Auth .json.gz.age file; confirm gzip can read the JSON and the file permissions are restrictive.
- [ ] Run the restore dry run; expect zero exact-path collisions and no writes.
- [ ] Apply the restore to the test project; compare every printed collection-path count and confirm the restore reports matches.
- [ ] Find a restored lead or application file record and note its original objectKey and contentType (do not record customer-sensitive contents in the drill log).
- [ ] Calculate the SHA-256 key hash, download the corresponding .age object from Tigris, decrypt it, and verify the document opens and is non-empty.
- [ ] Record the date, test project ID, collection-count result, and document restore pass/fail. Remove local decrypted data and temporary test data according to policy.

## Firebase Auth password-hash limitation

This Admin SDK export intentionally does **not** include password hashes or salts. It exports only the Auth metadata listed above, including custom claims. It cannot recreate a user's password credential by itself.

For a separate password-hash-preserving export, Firebase documents the Firebase CLI alternative:

    firebase auth:export users.json --format=json

Firebase's CLI documentation says password hashes are exported only for accounts using Firebase's Scrypt hashing scheme. Importing supported Scrypt hashes also requires the original project's password hash parameters from **Firebase Console → Authentication → Users → Password Hash Parameters**. Those parameters and the exported account file are highly sensitive. Keep them encrypted and offline; do not put password exports or hash parameters in the repository or ordinary workflow logs.

Official Firebase reference: https://firebase.google.com/docs/auth/import-export-users-cli
