import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, CopyObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const required = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'R2_ENDPOINT'];
for (const key of required) {
  if (!process.env[key]) throw new Error(`${key} is not configured on the server.`);
}

export const bucket = process.env.R2_BUCKET_NAME;

export const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

export async function signedPut(key, contentType, contentLength, expiresIn = 300) {
  return getSignedUrl(s3, new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType,
    ContentLength: contentLength,
  }), {
    expiresIn,
    signableHeaders: new Set(['content-length']),
  });
}

export async function promoteObject(sourceKey, destinationKey, contentType) {
  const copySource = `${bucket}/${String(sourceKey).split('/').map(encodeURIComponent).join('/')}`;
  return s3.send(new CopyObjectCommand({
    Bucket: bucket,
    Key: destinationKey,
    CopySource: copySource,
    ContentType: contentType,
    MetadataDirective: 'REPLACE',
  }));
}

export async function signedGet(key, downloadName, expiresIn = 60, disposition = 'attachment') {
  const safe = String(downloadName || 'download').replace(/[\r\n"\\]/g, '_').slice(0, 120);
  return getSignedUrl(s3, new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ResponseContentDisposition: `${disposition}; filename="${safe}"`,
  }), { expiresIn });
}

export async function headObject(key) {
  return s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
}

export async function getObjectBytes(key) {
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(await response.Body.transformToByteArray());
}

export async function deleteObject(key) {
  return s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function putObject(key, body, contentType) {
  return s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
}
