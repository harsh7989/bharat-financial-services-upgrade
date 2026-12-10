import { chmod, writeFile } from 'node:fs/promises';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON in your local shell. Never commit it.');

let key;
try {
  key = JSON.parse(raw);
} catch {
  throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
}
if (!key.project_id || !key.client_email || !key.private_key) {
  throw new Error('Firebase service account JSON is missing required fields.');
}
key.private_key = String(key.private_key).replace(/\\n/g, '\n');

const app = getApps()[0] || initializeApp({ credential: cert(key) });
const db = getFirestore(app);
const adminAuth = getAuth(app);

function serialise(value) {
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
  if (Array.isArray(value)) return value.map(serialise);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serialise(v)]));
  }
  return value;
}

async function exportCollection(collectionRef) {
  const snapshot = await collectionRef.get();
  const records = [];
  for (const doc of snapshot.docs) {
    const subcollections = {};
    for (const child of await doc.ref.listCollections()) {
      subcollections[child.id] = await exportCollection(child);
    }
    records.push({ id: doc.id, data: serialise(doc.data()), subcollections });
  }
  return records;
}

async function exportAuthUsers() {
  const users = [];
  let pageToken;
  do {
    const page = await adminAuth.listUsers(1000, pageToken);
    for (const user of page.users) {
      users.push({
        uid: user.uid,
        email: user.email || null,
        emailVerified: Boolean(user.emailVerified),
        disabled: Boolean(user.disabled),
        customClaims: user.customClaims || {},
        displayName: user.displayName || null,
        creationTime: user.metadata?.creationTime || null,
      });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

function countDocuments(records) {
  return records.reduce((total, record) => {
    const children = Object.values(record.subcollections || {}).reduce(
      (sum, childRecords) => sum + countDocuments(childRecords),
      0,
    );
    return total + 1 + children;
  }, 0);
}

const exported = {};
for (const collectionRef of await db.listCollections()) {
  exported[collectionRef.id] = await exportCollection(collectionRef);
}
const authUsers = await exportAuthUsers();

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = `firestore-backup-${stamp}.json`;
const payload = {
  exportedAt: new Date().toISOString(),
  projectId: key.project_id,
  collections: exported,
  authUsers,
};

await writeFile(file, JSON.stringify(payload, null, 2), { mode: 0o600, flag: 'wx' });
await chmod(file, 0o600);

const collectionNames = Object.keys(exported);
const firestoreDocumentCount = collectionNames.reduce(
  (sum, name) => sum + countDocuments(exported[name]),
  0,
);
console.log(`Export complete: ${file}`);
console.log(`Exported ${firestoreDocumentCount} Firestore documents across ${collectionNames.length} top-level collections and ${authUsers.length} Auth users.`);
console.log('Private document objects are backed up separately by the GitHub Actions backup workflow.');
