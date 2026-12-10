import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const required = [
  'BFS_BACKUP_EXPORT_URL',
  'BFS_BACKUP_EXPORT_TOKEN',
  'BFS_BACKUP_DEST_S3_BUCKET',
  'BFS_BACKUP_DEST_S3_ACCESS_KEY_ID',
  'BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY',
  'BFS_BACKUP_AGE_RECIPIENT',
];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}

const exportUrl = new URL(process.env.BFS_BACKUP_EXPORT_URL);
if (exportUrl.protocol !== 'https:' || !exportUrl.pathname.endsWith('/.netlify/functions/backup-export')) {
  throw new Error('BFS_BACKUP_EXPORT_URL must be the HTTPS Netlify backup-export function URL.');
}
if (process.env.BFS_BACKUP_EXPORT_TOKEN.length < 32) {
  throw new Error('BFS_BACKUP_EXPORT_TOKEN must contain at least 32 characters.');
}

const bucket = process.env.BFS_BACKUP_DEST_S3_BUCKET;
const recipient = process.env.BFS_BACKUP_AGE_RECIPIENT.trim();
const endpoint = process.env.BFS_BACKUP_DEST_S3_ENDPOINT || 'https://t3.storage.dev';
const region = 'auto';

// Keep document backups below 4 GiB and the entire bucket below 4.5 GiB.
// This leaves about 0.5 GiB for Firestore/Auth snapshots and metadata.
const MAX_DOCUMENT_STORAGE_BYTES = 4 * 1024 ** 3;
const MAX_TOTAL_STORAGE_BYTES = 4.5 * 1024 ** 3;
// Filebase Free includes 5 GB/month of S3 object egress. Stay below that limit.
const MAX_FILEBASE_EGRESS_BYTES_PER_MONTH = 4 * 1024 ** 3;
// Reserve headroom for paired document/manifest writes, daily Firestore snapshots, LIST and deletes.
const MAX_OBJECT_CHANGES_PER_MONTH = 2500;
const TOMBSTONE_RETENTION_DAYS = 30;
const PAGE_TIMEOUT_MS = 120_000;
const MANIFEST_KEY = 'meta/filebase-object-manifest.json';

const client = new S3Client({
  endpoint,
  region,
  forcePathStyle: false,
  credentials: {
    accessKeyId: process.env.BFS_BACKUP_DEST_S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.BFS_BACKUP_DEST_S3_SECRET_ACCESS_KEY,
  },
});

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function runAge(inputPath, outputPath) {
  const result = spawnSync('age', [
    '--encrypt',
    '--recipient', recipient,
    '--output', outputPath,
    inputPath,
  ], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('age encryption failed for a document object.');
}

function isNotFound(error) {
  return ['NoSuchKey', 'NotFound', '404'].includes(error?.name) ||
    error?.$metadata?.httpStatusCode === 404;
}

async function readManifest() {
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: MANIFEST_KEY }));
    const raw = await result.Body.transformToString();
    const parsed = JSON.parse(raw);
    if (parsed.version !== 1 || !parsed.objects || typeof parsed.objects !== 'object') {
      throw new Error('The existing Tigris backup manifest has an unsupported format.');
    }
    parsed.monthlyUsage ||= { period: null, filebaseEgressReservedBytes: 0, objectChangesReserved: 0 };
    return parsed;
  } catch (error) {
    if (isNotFound(error)) return { version: 1, updatedAt: null, monthlyUsage: { period: null, filebaseEgressReservedBytes: 0, objectChangesReserved: 0 }, objects: {} };
    throw error;
  }
}

async function putManifest(manifest) {
  const body = Buffer.from(JSON.stringify(manifest));
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: MANIFEST_KEY,
    Body: body,
    ContentLength: body.byteLength,
    ContentType: 'application/json',
  }));
  return body.byteLength;
}
async function listDestinationObjects() {
  const objects = new Map();
  let continuationToken;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: bucket,
      ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
    }));
    for (const item of page.Contents || []) {
      if (!item.Key) continue;
      objects.set(item.Key, {
        size: Number(item.Size || 0),
        lastModified: item.LastModified ? new Date(item.LastModified) : null,
      });
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  return objects;
}

async function fetchSourcePage(cursor) {
  const url = new URL(exportUrl);
  if (cursor) url.searchParams.set('cursor', cursor);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.BFS_BACKUP_EXPORT_TOKEN}` },
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Filebase export endpoint returned HTTP ${response.status}.`);
  }
  const page = await response.json();
  if (!Array.isArray(page.objects)) throw new Error('Filebase export endpoint returned an invalid page.');
  return page;
}

async function downloadObject(source, plainPath) {
  const signedUrl = new URL(source.downloadUrl);
  if (signedUrl.protocol !== 'https:') throw new Error('Filebase returned a non-HTTPS download URL.');
  const response = await fetch(signedUrl, {
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Filebase object download returned HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== source.size) throw new Error('Downloaded object size did not match the Filebase listing.');
  await writeFile(plainPath, bytes, { mode: 0o600, flag: 'wx' });
}

async function main() {
  const tempDir = await mkdtemp(join(tmpdir(), 'bfs-tigris-backup-'));
  try {
    const now = new Date();
    const period = now.toISOString().slice(0, 7);
    const today = now.toISOString().slice(0, 10);
    const missingCutoff = now.getTime() - TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

    const [manifest, destinationObjects] = await Promise.all([
      readManifest(),
      listDestinationObjects(),
    ]);

    let usedBytes = [...destinationObjects.values()].reduce((sum, item) => sum + item.size, 0);
    let documentBytes = [...destinationObjects.entries()]
      .filter(([key]) => key.startsWith('documents/'))
      .reduce((sum, [, item]) => sum + item.size, 0);
    if (manifest.monthlyUsage.period !== period) {
      manifest.monthlyUsage = { period, filebaseEgressReservedBytes: 0, objectChangesReserved: 0 };
      await putManifest(manifest);
    }

    const currentHashes = new Set();
    let cursor;
    let scanned = 0;
    let downloaded = 0;
    let skipped = 0;
    let expired = 0;

    do {
      const page = await fetchSourcePage(cursor);
      for (const source of page.objects) {
        if (typeof source.key !== 'string' || !source.key.startsWith('private/')) {
          throw new Error('Filebase export returned an object outside the private/ prefix.');
        }
        const sourceSize = Number(source.size);
        if (!Number.isSafeInteger(sourceSize) || sourceSize <= 0 || typeof source.etag !== 'string' || !source.etag) {
          throw new Error('Filebase export returned invalid object metadata.');
        }

        scanned += 1;
        const keyHash = sha256(source.key);
        currentHashes.add(keyHash);
        const backupKey = `documents/${keyHash}.age`;
        const existing = destinationObjects.get(backupKey);
        const prior = manifest.objects[keyHash];

        if (prior?.etag === source.etag && existing) {
          manifest.objects[keyHash] = { ...prior, lastSeenAt: today, missingSince: null };
          skipped += 1;
          continue;
        }

        if (existing) {
          const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: backupKey }));
          if (head.Metadata?.sourceetag === source.etag) {
            manifest.objects[keyHash] = {
              etag: source.etag,
              sourceSize,
              lastSeenAt: today,
              missingSince: null,
            };
            skipped += 1;
            continue;
          }
        }

        const reservedEgress = Number(manifest.monthlyUsage.filebaseEgressReservedBytes || 0);
        const reservedChanges = Number(manifest.monthlyUsage.objectChangesReserved || 0);
        if (reservedEgress + sourceSize > MAX_FILEBASE_EGRESS_BYTES_PER_MONTH) {
          throw new Error('Filebase free-tier monthly egress safety limit reached (4 GiB reserved). Remaining objects are left in Filebase for the next monthly cycle.');
        }
        if (reservedChanges >= MAX_OBJECT_CHANGES_PER_MONTH) {
          throw new Error('Tigris monthly object-change safety limit reached (2,500 changes). Remaining objects are left in Filebase for the next monthly cycle.');
        }
        const oldSize = existing?.size || 0;
        if (documentBytes - oldSize + sourceSize + 1024 * 1024 > MAX_DOCUMENT_STORAGE_BYTES) {
          throw new Error('Tigris document-storage safety limit would be exceeded (4 GiB). No Filebase download was started.');
        }
        if (usedBytes - oldSize + sourceSize + 1024 * 1024 > MAX_TOTAL_STORAGE_BYTES) {
          throw new Error('Tigris total bucket safety limit would be exceeded (4.5 GiB). No Filebase download was started.');
        }

        // Persist reservations before downloading so a failed retry cannot spend the same allowance again.
        manifest.monthlyUsage.filebaseEgressReservedBytes = reservedEgress + sourceSize;
        manifest.monthlyUsage.objectChangesReserved = reservedChanges + 1;
        manifest.updatedAt = now.toISOString();
        await putManifest(manifest);

        const plainPath = join(tempDir, `${keyHash}.plain`);
        const encryptedPath = join(tempDir, `${keyHash}.age`);
        try {
          await downloadObject(source, plainPath);
          runAge(plainPath, encryptedPath);
          const encryptedBytes = await readFile(encryptedPath);
          const encryptedSize = encryptedBytes.byteLength;
          if (documentBytes - oldSize + encryptedSize > MAX_DOCUMENT_STORAGE_BYTES) {
            throw new Error('Tigris document-storage safety limit reached (4 GiB). No existing backups were deleted.');
          }
          if (usedBytes - oldSize + encryptedSize > MAX_TOTAL_STORAGE_BYTES) {
            throw new Error('Tigris total bucket safety limit reached (4.5 GiB). No existing backups were deleted.');
          }

          await client.send(new PutObjectCommand({
            Bucket: bucket,
            Key: backupKey,
            Body: encryptedBytes,
            ContentLength: encryptedSize,
            ContentType: 'application/octet-stream',
            Metadata: {
              sourceetag: source.etag.slice(0, 200),
              sourcebytes: String(sourceSize),
              keyhash: keyHash,
            },
          }));

          usedBytes = usedBytes - oldSize + encryptedSize;
          documentBytes = documentBytes - oldSize + encryptedSize;
          destinationObjects.set(backupKey, { size: encryptedSize, lastModified: new Date() });
          manifest.objects[keyHash] = {
            etag: source.etag,
            sourceSize,
            lastSeenAt: today,
            missingSince: null,
          };
          downloaded += 1;
        } finally {
          await rm(plainPath, { force: true });
          await rm(encryptedPath, { force: true });
        }
      }

      cursor = page.nextCursor || undefined;
    } while (cursor);

    // Retain deleted production documents for 30 days, then remove their encrypted copies.
    for (const [keyHash, entry] of Object.entries(manifest.objects)) {
      if (currentHashes.has(keyHash)) continue;
      const missingSince = entry.missingSince || today;
      if (Date.parse(`${missingSince}T00:00:00.000Z`) <= missingCutoff) {
        const backupKey = `documents/${keyHash}.age`;
        const existing = destinationObjects.get(backupKey);
        if (existing) {
          const reservedChanges = Number(manifest.monthlyUsage.objectChangesReserved || 0);
          if (reservedChanges >= MAX_OBJECT_CHANGES_PER_MONTH) {
            throw new Error('Tigris monthly object-change safety limit reached before expiry deletion. The old encrypted object is retained until a later run.');
          }
          manifest.monthlyUsage.objectChangesReserved = reservedChanges + 1;
          manifest.updatedAt = now.toISOString();
          await putManifest(manifest);
          await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: backupKey }));
          usedBytes = Math.max(0, usedBytes - existing.size);
          documentBytes = Math.max(0, documentBytes - existing.size);
        }
        delete manifest.objects[keyHash];
        expired += 1;
      } else {
        manifest.objects[keyHash] = { ...entry, missingSince };
      }
    }

    manifest.updatedAt = now.toISOString();
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const oldManifestSize = destinationObjects.get(MANIFEST_KEY)?.size || 0;
    if (usedBytes - oldManifestSize + manifestBytes.byteLength > MAX_TOTAL_STORAGE_BYTES) {
      throw new Error('Tigris total bucket safety limit reached while writing the backup manifest.');
    }
    await putManifest(manifest);

    console.log(
      `Filebase document backup complete: scanned=${scanned}, encrypted_and_uploaded=${downloaded}, unchanged=${skipped}, expired_after_30_days=${expired}.`,
    );
    console.log(
      `Usage guard: month=${period}, source_egress_reserved_bytes=${manifest.monthlyUsage.filebaseEgressReservedBytes}, object_changes_reserved=${manifest.monthlyUsage.objectChangesReserved}, destination_bytes≈${usedBytes - oldManifestSize + manifestBytes.byteLength}.`,
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error('Filebase-to-Tigris backup failed:', error?.message || 'unknown error');
  process.exitCode = 1;
});
