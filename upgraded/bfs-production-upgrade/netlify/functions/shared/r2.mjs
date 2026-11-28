import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const required = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'];
for (const key of required) if (!process.env[key]) throw new Error(`${key} is not configured on the server.`);

export const bucket = process.env.R2_BUCKET_NAME;
export const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
});

export async function signedPut(key, contentType, _contentLength, expiresIn = 300) {
  // Content-Length is verified by confirm-upload after the browser PUT.
  // Do not sign it: browsers control this header and cannot reliably set it manually.
  return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), { expiresIn });
}
export async function signedGet(key, downloadName, expiresIn = 60, disposition = 'attachment') {
  const safe = String(downloadName || 'download').replace(/[\r\n"\\]/g, '_').slice(0, 120);
  return getSignedUrl(s3, new GetObjectCommand({
    Bucket: bucket, Key: key,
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
