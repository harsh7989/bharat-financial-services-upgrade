import { db, FieldValue } from './admin.mjs';
import { deleteObject } from './r2.mjs';

// Keep application-controlled use below Cloudflare R2's published 10 GB-month
// no-cost storage allowance, leaving a 2 GiB safety margin for accounting/overhead.
export const SAFE_FREE_STORAGE_BYTES = 8 * 1024 * 1024 * 1024;
const usageRef = () => db.collection('settings').doc('r2Storage');

export async function reserveUpload(uploadRef, uploadData, size) {
  const ref = usageRef();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const usage = snap.exists ? snap.data() : {};
    const used = Number(usage.usedBytes || 0);
    const reserved = Number(usage.reservedBytes || 0);
    if (used + reserved + size > SAFE_FREE_STORAGE_BYTES) {
      throw Object.assign(new Error('The free private-storage allowance is nearly full. Ask the administrator to remove old files before uploading more.'), { status: 413, code: 'STORAGE_LIMIT' });
    }
    tx.create(uploadRef, uploadData);
    tx.set(ref, { usedBytes: used, reservedBytes: reserved + size, limitBytes: SAFE_FREE_STORAGE_BYTES, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

export async function releaseUploadReservation(uploadId, status = 'failed') {
  const uploadRef = db.collection('fileUploads').doc(uploadId);
  const ref = usageRef();
  await db.runTransaction(async tx => {
    const [uploadSnap, usageSnap] = await Promise.all([tx.get(uploadRef), tx.get(ref)]);
    if (!uploadSnap.exists || uploadSnap.data().status !== 'pending') return;
    const data = uploadSnap.data();
    const usage = usageSnap.exists ? usageSnap.data() : {};
    tx.update(uploadRef, { status, closedAt: FieldValue.serverTimestamp() });
    tx.set(ref, { usedBytes: Number(usage.usedBytes || 0), reservedBytes: Math.max(0, Number(usage.reservedBytes || 0) - Number(data.size || 0)), limitBytes: SAFE_FREE_STORAGE_BYTES, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

export async function cleanupExpiredUploadReservations(limit = 50) {
  const expired = await db.collection('fileUploads').where('expiresAt', '<', Date.now()).limit(limit).get();
  for (const item of expired.docs) {
    const data = item.data();
    if (data.status !== 'pending') continue;
    await releaseUploadReservation(item.id, 'expired').catch(error => console.error('release expired upload reservation', error));
    if (data.objectKey) await deleteObject(data.objectKey).catch(() => {});
  }
}

export async function reserveGeneratedFile(size) {
  const ref = usageRef();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const usage = snap.exists ? snap.data() : {};
    const used = Number(usage.usedBytes || 0);
    const reserved = Number(usage.reservedBytes || 0);
    if (used + reserved + size > SAFE_FREE_STORAGE_BYTES) {
      throw Object.assign(new Error('The private-storage free allowance is full. Remove older files before generating another PDF.'), { status: 413, code: 'STORAGE_LIMIT' });
    }
    tx.set(ref, { usedBytes: used, reservedBytes: reserved + size, limitBytes: SAFE_FREE_STORAGE_BYTES, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

export async function finalizeGeneratedFile(size, succeeded = true) {
  const ref = usageRef();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const usage = snap.exists ? snap.data() : {};
    const reserved = Number(usage.reservedBytes || 0);
    const used = Number(usage.usedBytes || 0);
    tx.set(ref, {
      usedBytes: succeeded ? used + size : used,
      reservedBytes: Math.max(0, reserved - size),
      limitBytes: SAFE_FREE_STORAGE_BYTES,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

export async function reduceUsedStorage(size) {
  const ref = usageRef();
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const usage = snap.exists ? snap.data() : {};
    tx.set(ref, {
      usedBytes: Math.max(0, Number(usage.usedBytes || 0) - Number(size || 0)),
      reservedBytes: Number(usage.reservedBytes || 0),
      limitBytes: SAFE_FREE_STORAGE_BYTES,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}
