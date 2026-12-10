# BFS backup and restore

This procedure covers Firestore, Firebase Authentication metadata/custom claims, and the private S3-compatible document bucket used by BFS. Once `.github/workflows/backup.yml` is present on the repository's **default branch**, GitHub Actions runs it daily at 02:00 UTC and it can also be started with **Actions → BFS encrypted off-site backup → Run workflow**. A workflow file present only on `production-upgrade-review` will not activate the daily schedule until it is merged into the default branch.

A scheduled workflow can be delayed by GitHub. Treat a backup date as complete only after the workflow run succeeds. The workflow uses the private repository's Actions runner; it does not make the backup bucket or any production object public.

## What is backed up

| Data | Backup contents | Destination prefix |
|---|---|---|
| Firestore | Every top-level collection and recursively discovered subcollection; document data includes tagged Timestamp, Date, Bytes, and DocumentReference values | `firestore/YYYY-MM-DD/*.json.age` |
| Firebase Auth | `uid`, `email`, `emailVerified`, `disabled`, `customClaims`, `displayName`, and account creation time; pagination is used | Included in the encrypted Firestore JSON |
| Private object bucket | All objects in the production bucket, retaining their object keys and bytes | `documents/YYYY-MM-DD/` |

The JSON file is encrypted with `age` before upload. The document objects are transferred byte-for-byte to the backup bucket and rely on the destination provider's **server-side encryption at rest**; they are not client-side age-encrypted by this workflow. The destination bucket must have that setting enabled and must block public access. The workflow does not add public ACLs and never uses `--delete`.

The source bucket currently uses the `R2_*` production configuration in Netlify. The workflow uses a separate read-only source credential. The destination must be a different provider or a separately controlled account, not the same production bucket/account.

## Retention, privacy, and cost

Recommended retention is **30 daily snapshots**. Configure lifecycle rules manually at the backup provider for both `firestore/` and `documents/` prefixes:

1. Expire objects under each dated prefix after 30 days (or retain longer when required).
2. If bucket versioning is enabled, also configure expiration of noncurrent versions and expired delete markers. Versioning alone does not enforce a 30-day retention limit.
3. Keep public access blocked, require encryption at rest, and restrict the backup credential to the backup bucket. Keep the source credential read-only (`ListBucket`/`GetObject` only).
4. Verify lifecycle behaviour with a test prefix before relying on automatic expiry.

These backups contain customer PII, identity data, lead metadata, and private documents. The backup bucket must remain private and encrypted at rest. Keep the age private identity offline; only its public recipient is stored in GitHub.

The workflow uses GitHub Actions, `age`, and the AWS CLI; it does not call a paid backup API. However, no provider's free storage allowance can be assumed without knowing the document volume and account limits. Thirty daily copies can consume substantially more storage than one copy. Keep the destination within a genuinely free allowance or the workflow may fail / the provider may charge under its own plan. Private-repository Actions minutes may also be subject to the repository owner's GitHub plan and included quota. Do not enable a paid tier to make a failed backup pass.

## One-time setup

### 1. Generate and protect the age key pair

On a trusted local computer with the `age` tools installed:

```bash
age-keygen -o bfs-backup-age-identity.txt
chmod 600 bfs-backup-age-identity.txt
age-keygen -y bfs-backup-age-identity.txt
```

The last command prints the public recipient (`age1...`). Save that public recipient as the GitHub Actions secret `BFS_BACKUP_AGE_RECIPIENT`. Keep `bfs-backup-age-identity.txt` offline, preferably in two separately stored encrypted/offline copies. **Never put the private identity in GitHub, Netlify, the repository, or the backup bucket.** Without it, the encrypted JSON backup cannot be decrypted.

### 2. Add the GitHub Actions repository secrets

The repository was verified as private before this workflow was prepared. Add these exact new secrets under **Repository → Settings → Secrets and variables → Actions**:

| Secret name | Value |
|---|---|
| `BFS_BACKUP_FIREBASE_SERVICE_ACCOUNT_JSON` | Minified, one-line service-account JSON for the production Firebase project; never commit it |
| `BFS_BACKUP_AGE_RECIPIENT` | The age public recipient (`age1...`), not the private identity |
| `BFS_BACKUP_SOURCE_R2_ENDPOINT` | Production R2 S3-compatible endpoint |
| `BFS_BACKUP_SOURCE_R2_BUCKET` | Exact production private document bucket name |
| `BFS_BACKUP_SOURCE_R2_ACCESS_KEY_ID` | Dedicated read-only source access key ID |
| `BFS_BACKUP_SOURCE_R2_SECRET_ACCESS_KEY` | Dedicated read-only source secret |
| `BFS_BACKUP_DEST_S3_ENDPOINT` | Separate backup provider/account S3-compatible endpoint |
| `BFS_BACKUP_DEST_S3_BUCKET` | Private backup bucket name |
| `BFS_BACKUP_DEST_S3_REGION` | Signing/region value required by the backup provider |
| `BFS_BACKUP_DEST_S3_ACCESS_KEY_ID` | Backup-bucket write/list access key ID |
| `BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY` | Backup-bucket write/list secret |

These are GitHub secrets, not new Netlify environment variables. The workflow masks secret values, writes temporary AWS credentials with mode `0600`, and removes them in its exit cleanup. Do not reuse the production write credential for the source: create a read-only key where supported. Restrict the destination key to the backup bucket and its required prefixes.

The destination endpoint and bucket must point to a provider/account separate from the production document bucket. Enable private access and default server-side encryption at rest in the provider console before the first run. The workflow uses an ephemeral runner directory to stage the document objects because source and destination use different credentials; that directory is removed at job exit. GitHub-hosted runners are disposable, but the transfer temporarily places the unencrypted original document objects on the runner filesystem.

### 3. Run and verify the first backup

After the workflow file is on the repository's default branch, start it manually from the Actions tab. Confirm that the run succeeds and check that the destination contains:

- `firestore/<UTC-date>/firestore-backup-<timestamp>.json.age`
- `documents/<UTC-date>/...` (the original object-key hierarchy beneath this prefix)

Do not download or upload an unencrypted JSON export to the repository. Configure GitHub notifications so failed Actions runs generate an email/notification for the repository owner.

## Restore runbook

Use a trusted computer with Node.js 22, project dependencies installed (`npm ci` in `upgraded/bfs-production-upgrade`), `age`, and AWS CLI configured with credentials that can read the private backup bucket. Never use the production Firebase service account when restoring to a test project.

### 1. Download and decrypt the Firestore/Auth JSON

Set the backup date and encrypted object name from the successful workflow run. With the backup provider's endpoint/region and a read-capable backup profile:

```bash
aws --profile backup --endpoint-url "$BFS_BACKUP_DEST_S3_ENDPOINT" \
  --region "$BFS_BACKUP_DEST_S3_REGION" s3 cp \
  "s3://$BFS_BACKUP_DEST_S3_BUCKET/firestore/YYYY-MM-DD/backup-file.json.age" \
  ./backup-file.json.age

age --decrypt --identity /offline/bfs-backup-age-identity.txt \
  --output ./backup-file.json ./backup-file.json.age
chmod 600 ./backup-file.json
```

Substitute the actual date and encrypted filename. Keep the decrypted file in a private local directory and securely remove it when finished.

### 2. Restore Firestore (dry run first)

Set `FIREBASE_SERVICE_ACCOUNT_JSON` in the local shell to the service-account JSON for the **destination** Firebase project. Its `project_id` must exactly match `--project-id`. Do not paste the JSON into source code or print it in the terminal.

```bash
export FIREBASE_SERVICE_ACCOUNT_JSON="$(< /secure/path/test-project-service-account.json)"

node scripts/restore-firestore-backup.mjs ./backup-file.json \
  --project-id YOUR_TEST_PROJECT_ID
```

The default is a dry run. It prints counts by collection path, the destination's current collection counts, exact document-path collisions, and planned writes. It never prints document contents. You can restrict Firestore restoration to selected top-level collections:

```bash
node scripts/restore-firestore-backup.mjs ./backup-file.json \
  --project-id YOUR_TEST_PROJECT_ID --collections leads,agentApplications
```

For an empty destination after reviewing the dry-run output:

```bash
node scripts/restore-firestore-backup.mjs ./backup-file.json \
  --project-id YOUR_TEST_PROJECT_ID --apply
```

The script refuses to write if any exact document path already exists, unless `--overwrite` is supplied. `--overwrite` replaces documents included in the backup; it does **not** delete destination documents absent from the backup. A restore is not a transactional database-wide operation: if a network or permission error occurs after writes begin, inspect the destination before retrying. BulkWriter is used for document writes, and post-restore collection counts are printed for comparison.

### 3. Restore Auth custom claims (existing accounts only)

The backup contains Auth account metadata, but this restore script deliberately does not create or delete Auth accounts and does not restore passwords, disabled state, email verification, or display names. `--restore-claims` finds a destination Auth user by UID first, then by email, and reapplies only that user's `customClaims`. Destination users that do not already exist are skipped. Custom claims may include application roles, so only apply them to a destination where those privileges are intended.

For a combined initial Firestore-and-claims restore, create/import the intended destination Auth users first, then add `--restore-claims` to the Firestore apply command in step 2:

```bash
node scripts/restore-firestore-backup.mjs ./backup-file.json \
  --project-id YOUR_TEST_PROJECT_ID --apply --restore-claims
```

This command restores all selected Firestore collections and then reapplies claims to matched existing Auth users. For an empty test Auth project, create a test account first with the same email to exercise the email-match path. If Firestore has already been restored in a previous run, the script will refuse the second apply due to document-path collisions; adding `--overwrite` permits replacement of the documents present in the backup but does not delete any other documents.

### 4. Restore private document objects

The workflow preserves the original R2 object key under `documents/YYYY-MM-DD/`. To restore objects into a replacement private S3-compatible bucket, use the selected snapshot prefix and separate credentials with write permission on the replacement bucket:

```bash
aws --profile backup --endpoint-url "$BFS_BACKUP_DEST_S3_ENDPOINT" \
  --region "$BFS_BACKUP_DEST_S3_REGION" s3 sync \
  "s3://$BFS_BACKUP_DEST_S3_BUCKET/documents/YYYY-MM-DD/" \
  "s3://YOUR_REPLACEMENT_PRIVATE_BUCKET/" \
  --only-show-errors
```

Review the destination bucket and credentials before running this command. It does not use `--delete`. Keep the replacement bucket private and encrypted at rest. The original `objectKey` stored in the corresponding Firestore file metadata is retained as the relative key beneath the date prefix.

## RESTORE DRILL — required acceptance test

Run this after the first successful daily backup and repeat periodically. Do not use the production Firebase project as the restore target.

- [ ] **Create an isolated Firebase test project.** Enable Firestore, create a service account for that test project, and confirm its project ID. Keep it separate from production and start with an empty Firestore database.
  - Expected: the test project's Firestore has no BFS documents, and the service account belongs only to the test project.
- [ ] **Download and decrypt the latest successful Firestore/Auth backup.** Use the backup bucket credentials and offline age private identity described above.
  - Expected: age decryption succeeds and a readable local JSON file is created with mode `0600`; the `.age` file remains in the private backup bucket.
- [ ] **Run a restore dry run against the test project.** Use the test service account and `--project-id` matching that service account. Record the per-collection backup counts printed by the script.
  - Expected: the script reports `DRY RUN`, zero exact path collisions, and no writes. Counts include nested subcollection paths.
- [ ] **Apply the Firestore restore.** Run the same command with `--apply` and without `--overwrite`.
  - Expected: the restore completes using BulkWriter. The post-restore output shows `MATCH` for every collection path: backup count equals test-project destination count. No document contents are printed.
- [ ] **Choose a restored lead that has at least one private document.** In the test project's Firestore, open `leads/{leadId}/documents/{fileId}` and read that file record's `objectKey`. Do not use a visit-image record for this test; choose a lead's `documents` subcollection.
  - Expected: the restored file metadata exists and contains the original `objectKey`.
- [ ] **Check the object in the backup bucket.** The backup key is `documents/YYYY-MM-DD/{objectKey}`, where `YYYY-MM-DD` is the UTC date of the downloaded snapshot. Use the backup bucket's endpoint and region:

  ```bash
  aws --profile backup --endpoint-url "$BFS_BACKUP_DEST_S3_ENDPOINT" \
    --region "$BFS_BACKUP_DEST_S3_REGION" s3api head-object \
    --bucket "$BFS_BACKUP_DEST_S3_BUCKET" \
    --key "documents/YYYY-MM-DD/OBJECT_KEY_FROM_FIRESTORE"
  ```
  - Expected: `head-object` succeeds (HTTP 200 metadata response) and does not require making the bucket/object public.
- [ ] **Download the object with a short-lived signed URL.** Generate a five-minute URL and fetch it without pasting the URL into chat, issues, or logs:

  ```bash
  SIGNED_URL="$(aws --profile backup --endpoint-url "$BFS_BACKUP_DEST_S3_ENDPOINT" \
    --region "$BFS_BACKUP_DEST_S3_REGION" s3 presign \
    "s3://$BFS_BACKUP_DEST_S3_BUCKET/documents/YYYY-MM-DD/OBJECT_KEY_FROM_FIRESTORE" \
    --expires-in 300)"
  curl --fail --silent --show-error --location "$SIGNED_URL" \
    --output /tmp/bfs-restore-drill-document.bin
  test -s /tmp/bfs-restore-drill-document.bin
  rm -f /tmp/bfs-restore-drill-document.bin
  unset SIGNED_URL
  ```
  - Expected: the signed URL downloads a non-empty object successfully, expires after five minutes, and no bucket ACL/public access change is needed. The AWS CLI presign command supports custom expiry and S3-compatible endpoint overrides.
- [ ] **Record the drill result.** Record the backup date, test project ID, collection count comparison, lead/file selection (use non-sensitive internal identifiers), and object download pass/fail. Remove the decrypted JSON and temporary test data according to the test project's retention policy.
  - Expected: all checks above pass before treating the backup system as restore-tested.

## Authentication password-hash limitation

This Admin SDK export intentionally does **not** include password hashes or salts. It exports only the Auth metadata listed above, including custom claims. That means it cannot recreate a user's password credential by itself.

For a separate password-hash-preserving export, Firebase documents the Firebase CLI alternative:

```bash
firebase auth:export users.json --format=json
```

Firebase's CLI documentation states that `auth:export` exports password hashes only for accounts using Firebase's Scrypt hashing scheme; imported accounts using other hash algorithms have empty `passwordHash` and `salt` fields. To import supported Scrypt hashes, obtain the original project's password hash parameters from **Firebase Console → Authentication → Users → Password Hash Parameters** and supply the corresponding values to `firebase auth:import` (including the Scrypt hash key, salt separator, rounds, and memory cost where required). Those parameters and the exported account file are highly sensitive. Store the export encrypted and offline; never put hash parameters or password exports in the repository or ordinary workflow logs.

Official Firebase reference: [Import and export user accounts using the Firebase CLI](https://firebase.google.com/docs/auth/import-export-users-cli).
