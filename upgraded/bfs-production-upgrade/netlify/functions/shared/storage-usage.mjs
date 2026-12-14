import { db, FieldValue } from './admin.mjs';
import { deleteObject } from './r2.mjs';
import { SAFE_FREE_STORAGE_BYTES } from './storage-limits.mjs';

export { SAFE_FREE_STORAGE_BYTES };

// Filebase Free documents a 5 GB storage allowance; the shared quota leaves
// at least 1 GB of headroom for provider accounting and operational overhead.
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
  return db.runTransaction(async tx => {
    const [uploadSnap, usageSnap] = await Promise.all([tx.get(uploadRef), tx.get(ref)]);
    if (!uploadSnap.exists || uploadSnap.data().status !== 'pending') return false;
    const data = uploadSnap.data();
    const usage = usageSnap.exists ? usageSnap.data() : {};
    tx.update(uploadRef, { status, closedAt: FieldValue.serverTimestamp() });
    tx.set(ref, { usedBytes: Number(usage.usedBytes || 0), reservedBytes: Math.max(0, Number(usage.reservedBytes || 0) - Number(data.size || 0)), limitBytes: SAFE_FREE_STORAGE_BYTES, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  });
}

export async function cleanupExpiredUploadReservations(limit = 50) {
  const expired = await db.collection('fileUploads').where('expiresAt', '<', Date.now()).limit(limit).get();

  for (const item of expired.docs) {
    let data = item.data();

    if (data.status === 'pending') {
      const released = await releaseUploadReservation(item.id, 'expired');
      if (!released) {
        // The upload may have been confirmed/rejected between the query and
        // the reservation transaction. Re-read before changing its expiry.
        const fresh = await item.ref.get();
        if (!fresh.exists) continue;
        data = fresh.data();
        if (data.status === 'pending') continue;
      } else {
        data = { ...data, status: 'expired' };
      }
    }

    if (data.status === 'confirmed') {
      // The original PUT URL remains valid until expiresAt. Remove a replayed
      // staging object, but never delete the permanent object attached to a file.
      try {
        if (data.stagingObjectKey) await deleteObject(data.stagingObjectKey);
        await item.ref.update({
          stagingObjectKey: FieldValue.delete(),
          stagingCleanupComplete: true,
          stagingCleanupAt: FieldValue.serverTimestamp(),
          expiresAt: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
        });
      } catch (error) {
        // Leave expiresAt in the past so the next request retries cleanup.
        console.error('confirmed staging cleanup will retry', error);
      }
      continue;
    }

    if (!['rejected', 'duplicate', 'failed', 'expired'].includes(data.status)) continue;
    try {
      if (data.objectKey) await deleteObject(data.objectKey);
      await item.ref.update({
        objectKey: FieldValue.delete(),
        stagingObjectKey: FieldValue.delete(),
        stagingCleanupComplete: true,
        stagingCleanupAt: FieldValue.serverTimestamp(),
        expiresAt: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
      });
    } catch (error) {
      // Leave expiresAt in the past so the next request retries cleanup.
      console.error('expired staging cleanup will retry', error);
    }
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
