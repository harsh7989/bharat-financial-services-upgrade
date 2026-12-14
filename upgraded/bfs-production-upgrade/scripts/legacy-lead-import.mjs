import { createHash } from 'node:crypto';
import { prepareLegacyLeadRecord } from './legacy-lead-record.mjs';

const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LEAD_ID_PATTERN = /^BFS-[A-Z0-9-]{4,45}$/i;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateMappingEntry(entry) {
  if (!isPlainObject(entry) || Object.keys(entry).some(key => !['uid', 'email'].includes(key))) {
    throw new Error('Each legacy mapping must contain only uid and email.');
  }
  if (typeof entry.uid !== 'string' || !UID_PATTERN.test(entry.uid)) {
    throw new Error('Legacy mapping contains an invalid Firebase UID.');
  }
  if (typeof entry.email !== 'string' || !EMAIL_PATTERN.test(entry.email.trim())) {
    throw new Error('Legacy mapping must include the expected Firebase Auth email for every UID.');
  }
  return { uid: entry.uid, email: entry.email.trim().toLowerCase() };
}

export function buildLegacyLeadImportPlan(items, mapping, existingIds = new Set(), fallbackCreatedAt = new Date(0)) {
  if (!Array.isArray(items)) throw new TypeError('Legacy source items must be an array.');
  if (!isPlainObject(mapping) || Object.keys(mapping).length === 0) {
    throw new Error('LEGACY_AGENT_UID_MAP must be a non-empty JSON object.');
  }
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds || []);
  const counts = { sourceItems: items.length, skippedDemo: 0, skippedNoUid: 0, skippedInvalidId: 0, skippedExisting: 0 };
  const records = [];
  const seenIds = new Set();

  for (const old of items) {
    if (!old || typeof old !== 'object' || Array.isArray(old)) {
      counts.skippedInvalidId++;
      continue;
    }
    if (old.demo === true) {
      counts.skippedDemo++;
      continue;
    }
    const username = typeof old.username === 'string' ? old.username.trim() : '';
    const rawEntry = username && Object.hasOwn(mapping, username) ? mapping[username] : null;
    if (!rawEntry) {
      counts.skippedNoUid++;
      continue;
    }
    const entry = validateMappingEntry(rawEntry);
    const id = String(old.id || '');
    if (!LEAD_ID_PATTERN.test(id)) {
      counts.skippedInvalidId++;
      continue;
    }
    if (seenIds.has(id)) {
      throw new Error('Legacy source contains duplicate lead IDs; refusing to build an ambiguous import plan.');
    }
    seenIds.add(id);
    if (existing.has(id)) {
      counts.skippedExisting++;
      continue;
    }
    const prepared = prepareLegacyLeadRecord(old, entry.uid, fallbackCreatedAt);
    records.push({
      id,
      uid: entry.uid,
      expectedEmail: entry.email,
      lead: prepared.lead,
      internalNote: prepared.internalNote,
    });
  }
  return { records, counts };
}

export function validateLegacyImportAuthUsers(plan, authUsers) {
  const users = authUsers instanceof Map ? authUsers : new Map(Object.entries(authUsers || {}));
  for (const record of plan.records) {
    const user = users.get(record.uid);
    if (!user || user.disabled === true) {
      throw new Error('A mapped Firebase Auth account is missing or disabled; no leads were imported.');
    }
    const actualEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (!actualEmail || actualEmail !== record.expectedEmail) {
      throw new Error('A mapped Firebase Auth email does not match the approved legacy mapping; no leads were imported.');
    }
  }
  return true;
}

export function serializeFirestoreBackupValue(value) {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return { __type: 'Date', value: value.toISOString() };
  if (typeof value?.toDate === 'function' && typeof value?.toMillis === 'function') {
    return { __type: 'Timestamp', value: value.toDate().toISOString() };
  }
  if (typeof value?.path === 'string' && typeof value?.get === 'function') {
    return { __type: 'DocumentReference', path: value.path };
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return { __type: 'Bytes', base64: Buffer.from(value).toString('base64') };
  }
  if (Array.isArray(value)) return value.map(serializeFirestoreBackupValue);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, serializeFirestoreBackupValue(child)]),
    );
  }
  return value;
}

export function assertLegacyImportBackupMatchesSource(backup, sourceData, projectId) {
  if (!backup || typeof backup !== 'object' || backup.projectId !== projectId) {
    throw new Error('Pre-import backup belongs to a different Firebase project.');
  }
  const sourceRecord = backup.collections?.bfs_demo?.find(record => record.id === 'leads');
  if (!sourceRecord || !sourceRecord.data || !Array.isArray(sourceRecord.data.items)) {
    throw new Error('Pre-import backup does not contain bfs_demo/leads.');
  }
  const backedUpItems = JSON.stringify(serializeFirestoreBackupValue(sourceRecord.data.items));
  const currentItems = JSON.stringify(serializeFirestoreBackupValue(sourceData?.items ?? []));
  if (backedUpItems !== currentItems) {
    throw new Error('bfs_demo/leads changed after the pre-import backup; refusing to import.');
  }
  return true;
}

export function createLegacyImportPlanSha256(plan) {
  const canonical = [...plan.records]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(record => ({
      id: record.id,
      uid: record.uid,
      email: record.expectedEmail,
      agentType: record.lead.agentType,
      internalNoteSha256: record.internalNote
        ? createHash('sha256').update(record.internalNote, 'utf8').digest('hex')
        : '',
    }));
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}
