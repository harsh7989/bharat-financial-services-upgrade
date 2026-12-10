import { timingSafeEqual } from 'node:crypto';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { bucket, s3 } from './shared/r2.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const PAGE_SIZE = 25;
const URL_LIFETIME_SECONDS = 3600;

function hasValidBackupToken(request) {
  const expected = process.env.BFS_BACKUP_EXPORT_TOKEN || '';
  const supplied = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'));
}

export default async function handler(request) {
  if (request.method !== 'GET') return methodNotAllowed('GET');

  if (!process.env.BFS_BACKUP_EXPORT_TOKEN) {
    return json(503, { error: 'Backup export is not configured.' });
  }
  if (!hasValidBackupToken(request)) {
    return json(401, { error: 'Unauthorized.' });
  }

  const requestUrl = new URL(request.url);
  const continuationToken = requestUrl.searchParams.get('cursor') || undefined;
  if (continuationToken && continuationToken.length > 4096) {
    return json(400, { error: 'Invalid pagination cursor.' });
  }

  try {
    const page = await s3.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: 'private/',
      MaxKeys: PAGE_SIZE,
      ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
    }));

    const objects = await Promise.all((page.Contents || [])
      .filter(item => item.Key && !item.Key.endsWith('/') && Number(item.Size) > 0)
      .map(async item => ({
        key: item.Key,
        size: Number(item.Size),
        etag: String(item.ETag || '').replace(/^"|"$/g, ''),
        downloadUrl: await getSignedUrl(
          s3,
          new GetObjectCommand({ Bucket: bucket, Key: item.Key }),
          { expiresIn: URL_LIFETIME_SECONDS },
        ),
      })));

    return json(200, {
      objects,
      nextCursor: page.IsTruncated ? (page.NextContinuationToken || null) : null,
      urlLifetimeSeconds: URL_LIFETIME_SECONDS,
    });
  } catch (error) {
    console.error('backup-export failed:', error?.name || 'unknown error');
    return json(502, { error: 'Could not list backup source objects.' });
  }
}
