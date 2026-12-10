import { readFile } from 'node:fs/promises';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

function usage() {
  console.log(`Usage:
  node scripts/restore-firestore-backup.mjs <file.json> --project-id <id>
    [--collections a,b] [--apply] [--overwrite] [--restore-claims]

Default behaviour is a dry run. --overwrite only permits replacing documents
that already exist; it does not delete documents absent from the backup.`);
}

function parseArgs(argv) {
  const options = {
    file: null,
    projectId: null,
    collections: null,
    apply: false,
    overwrite: false,
    restoreClaims: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--apply') options.apply = true;
    else if (arg === '--overwrite') options.overwrite = true;
    else if (arg === '--restore-claims') options.restoreClaims = true;
    else if (arg === '--project-id' || arg === '--collections') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value.`);
      index += 1;
      if (arg === '--project-id') options.projectId = value;
      else options.collections = value.split(',').map(item => item.trim()).filter(Boolean);
    } else if (arg.startsWith('--project-id=')) {
      options.projectId = arg.slice('--project-id='.length);
    } else if (arg.startsWith('--collections=')) {
      options.collections = arg.slice('--collections='.length).split(',').map(item => item.trim()).filter(Boolean);
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!options.file) {
      options.file = arg;
    } else {
      throw new Error('Only one backup JSON file may be supplied.');
    }
  }

  if (!options.file) throw new Error('A backup JSON file is required.');
  if (!options.projectId) throw new Error('--project-id is required.');
  if (options.collections && options.collections.length === 0) {
    throw new Error('--collections must contain at least one collection name.');
  }
  return options;
}

function loadServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is required.');

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(raw);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
  }

  if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error('Firebase service account JSON is missing required fields.');
  }
  serviceAccount.private_key = String(serviceAccount.private_key).replace(/\\n/g, '\n');
  return serviceAccount;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodeValue(value, db) {
  if (Array.isArray(value)) return value.map(item => decodeValue(item, db));
  if (!isPlainObject(value)) return value;

  const keys = Object.keys(value);
  if (value.__type === 'Date' && keys.length === 2 && typeof value.value === 'string') {
    const date = new Date(value.value);
    if (Number.isNaN(date.getTime())) throw new Error('Backup contains an invalid Date value.');
    return date;
  }
  if (value.__type === 'Timestamp' && keys.length === 2 && typeof value.value === 'string') {
    const date = new Date(value.value);
    if (Number.isNaN(date.getTime())) throw new Error('Backup contains an invalid Timestamp value.');
    return Timestamp.fromDate(date);
  }
  if (value.__type === 'Bytes' && keys.length === 2 && typeof value.base64 === 'string') {
    return Buffer.from(value.base64, 'base64');
  }
  if (value.__type === 'DocumentReference' && keys.length === 2 && typeof value.path === 'string') {
    return db.doc(value.path);
  }

  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decodeValue(child, db)]));
}

function assertCollectionName(name) {
  if (typeof name !== 'string' || !name || name.includes('/')) {
    throw new Error('Backup contains an invalid collection name.');
  }
}

function assertDocumentId(id) {
  if (typeof id !== 'string' || !id || id.includes('/')) {
    throw new Error('Backup contains an invalid document ID.');
  }
}

function buildRestorePlan(collections, db) {
  const documents = [];
  const collectionStats = [];

  function visit(collectionPath, label, records) {
    if (!Array.isArray(records)) throw new Error('Backup contains an invalid collection record list.');
    collectionStats.push({ path: collectionPath, label, expected: records.length });

    for (const record of records) {
      if (!isPlainObject(record)) throw new Error('Backup contains an invalid document record.');
      assertDocumentId(record.id);
      if (!isPlainObject(record.data)) throw new Error('Backup contains an invalid document data object.');

      const ref = db.collection(collectionPath).doc(record.id);
      documents.push({ ref, data: decodeValue(record.data, db) });

      const subcollections = record.subcollections || {};
      if (!isPlainObject(subcollections)) throw new Error('Backup contains invalid subcollection metadata.');
      for (const [childName, childRecords] of Object.entries(subcollections)) {
        assertCollectionName(childName);
        visit(`${ref.path}/${childName}`, `${label}/{docId}/${childName}`, childRecords);
      }
    }
  }

  for (const [name, records] of Object.entries(collections)) {
    assertCollectionName(name);
    visit(name, name, records);
  }

  return { documents, collectionStats };
}

async function countCollection(path) {
  const snapshot = await db.collection(path).count().get();
  return snapshot.data().count;
}

async function getExistingDocuments(documents) {
  const existing = new Set();
  const chunkSize = 100;
  for (let offset = 0; offset < documents.length; offset += chunkSize) {
    const chunk = documents.slice(offset, offset + chunkSize);
    const snapshots = await db.getAll(...chunk.map(item => item.ref));
    snapshots.forEach((snapshot, index) => {
      if (snapshot.exists) existing.add(chunk[index].ref.path);
    });
  }
  return existing;
}

async function findExistingAuthUser(record) {
  try {
    return await adminAuth.getUser(record.uid);
  } catch (error) {
    if (error?.code !== 'auth/user-not-found') throw error;
  }

  if (record.email) {
    try {
      return await adminAuth.getUserByEmail(record.email);
    } catch (error) {
      if (error?.code !== 'auth/user-not-found') throw error;
    }
  }
  return null;
}

async function planClaims(authUsers) {
  const matches = [];
  let unmatched = 0;
  for (const record of authUsers) {
    if (!record || typeof record.uid !== 'string' || !record.uid) {
      unmatched += 1;
      continue;
    }
    const user = await findExistingAuthUser(record);
    if (!user) {
      unmatched += 1;
      continue;
    }
    matches.push({ uid: user.uid, customClaims: isPlainObject(record.customClaims) ? record.customClaims : {} });
  }
  return { matches, unmatched };
}

async function writeFirestore(documents, existingPaths, overwrite) {
  const writer = db.bulkWriter();
  writer.onWriteError(error => error.failedAttempts < 5);

  const pending = documents.map(({ ref, data }) => (
    overwrite ? writer.set(ref, data) : writer.create(ref, data)
  ));
  const outcomes = await Promise.allSettled(pending);
  await writer.close();

  const failed = outcomes.filter(result => result.status === 'rejected').length;
  if (failed) {
    throw new Error(`${failed} Firestore write(s) failed. A partial restore may have occurred; inspect the destination before retrying.`);
  }
  return {
    created: documents.length - existingPaths.size,
    replaced: overwrite ? existingPaths.size : 0,
  };
}

async function applyClaims(matches) {
  let restored = 0;
  for (const match of matches) {
    await adminAuth.setCustomUserClaims(match.uid, match.customClaims);
    restored += 1;
  }
  return restored;
}

let db;
let adminAuth;

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const serviceAccount = loadServiceAccount();
  if (options.projectId !== serviceAccount.project_id) {
    throw new Error('--project-id does not match the project_id in FIREBASE_SERVICE_ACCOUNT_JSON. No restore was attempted.');
  }

  const app = getApps()[0] || initializeApp({
    credential: cert(serviceAccount),
    projectId: serviceAccount.project_id,
  });
  db = getFirestore(app);
  adminAuth = getAuth(app);

  let backup;
  try {
    backup = JSON.parse(await readFile(options.file, 'utf8'));
  } catch {
    throw new Error('Could not read or parse the backup JSON file.');
  }
  if (!isPlainObject(backup) || !isPlainObject(backup.collections)) {
    throw new Error('Backup file does not contain a valid collections object.');
  }

  const availableNames = Object.keys(backup.collections);
  const selectedNames = options.collections || availableNames;
  const unknownNames = selectedNames.filter(name => !Object.hasOwn(backup.collections, name));
  if (unknownNames.length) throw new Error('--collections includes a name not found in this backup.');

  const selectedCollections = Object.fromEntries(selectedNames.map(name => [name, backup.collections[name]]));
  const { documents, collectionStats } = buildRestorePlan(selectedCollections, db);
  const existingPaths = await getExistingDocuments(documents);
  const targetCounts = new Map();
  for (const stat of collectionStats) targetCounts.set(stat.path, await countCollection(stat.path));

  console.log(`Backup timestamp: ${backup.exportedAt || 'not recorded'}`);
  console.log(`Backup source project: ${backup.projectId || 'not recorded'}`);
  console.log(`Restore destination project: ${options.projectId}`);
  console.log(`Mode: ${options.apply ? 'APPLY' : 'DRY RUN'}${options.overwrite ? ' (overwrite enabled)' : ''}`);
  const collisionsByCollection = new Map();
  for (const item of documents) {
    if (!existingPaths.has(item.ref.path)) continue;
    const collectionPath = item.ref.parent.path;
    collisionsByCollection.set(collectionPath, (collisionsByCollection.get(collectionPath) || 0) + 1);
  }
  const groupedStats = new Map();
  for (const stat of collectionStats) {
    const row = groupedStats.get(stat.label) || { expected: 0, destination: 0, collisions: 0 };
    row.expected += stat.expected;
    row.destination += targetCounts.get(stat.path) || 0;
    row.collisions += collisionsByCollection.get(stat.path) || 0;
    groupedStats.set(stat.label, row);
  }
  console.log('Firestore document counts (backup / destination collection / exact path collisions):');
  for (const [label, row] of groupedStats) {
    console.log(`- ${label}: ${row.expected} / ${row.destination} / ${row.collisions}`);
  }
  const plannedReplacements = options.overwrite ? existingPaths.size : 0;
  const blockingCollisions = existingPaths.size - plannedReplacements;
  console.log(`Planned Firestore writes: ${documents.length - existingPaths.size} create, ${plannedReplacements} replace, ${blockingCollisions} blocking collision(s).`);

  let claimsPlan = { matches: [], unmatched: 0 };
  if (options.restoreClaims) {
    if (!Array.isArray(backup.authUsers)) throw new Error('Backup does not contain an Auth user metadata array.');
    claimsPlan = await planClaims(backup.authUsers);
    console.log(`Auth claims: ${claimsPlan.matches.length} existing user(s) matched; ${claimsPlan.unmatched} backup user(s) have no existing match.`);
    console.log('Auth restoration is limited to customClaims on existing users; no Auth users are created or deleted.');
  }

  if (!options.apply) {
    if (existingPaths.size && !options.overwrite) {
      console.log('DRY RUN NOTICE: --apply will refuse to write because exact document paths already exist. Use --overwrite only when replacement is intentional.');
    }
    console.log('Dry run complete. No Firestore documents or Auth claims were changed.');
    return;
  }

  if (existingPaths.size && !options.overwrite) {
    throw new Error(`Restore refused: ${existingPaths.size} backup document path(s) already exist. Re-run with --overwrite only if replacement is intentional.`);
  }

  const writeSummary = await writeFirestore(documents, existingPaths, options.overwrite);
  console.log(`Firestore writes completed: ${writeSummary.created} created, ${writeSummary.replaced} replaced.`);

  if (options.restoreClaims) {
    const restoredClaims = await applyClaims(claimsPlan.matches);
    console.log(`Auth custom claims restored for ${restoredClaims} existing user(s).`);
  }

  const verifiedStats = new Map();
  for (const stat of collectionStats) {
    const actual = await countCollection(stat.path);
    const row = verifiedStats.get(stat.label) || { expected: 0, actual: 0 };
    row.expected += stat.expected;
    row.actual += actual;
    verifiedStats.set(stat.label, row);
  }
  console.log('Post-restore collection counts (backup / destination):');
  for (const [label, row] of verifiedStats) {
    const status = row.actual === row.expected ? 'MATCH' : 'DIFF';
    console.log(`- ${label}: ${row.expected} / ${row.actual} [${status}]`);
  }
}

main().catch(error => {
  console.error(`Restore failed: ${error?.message || 'unknown error'}`);
  process.exitCode = 1;
});
