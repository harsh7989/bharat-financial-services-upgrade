import assert from 'node:assert/strict';
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { initializeApp as initializeClientApp, deleteApp as deleteClientApp } from 'firebase/app';
import {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  getDoc,
  setDoc,
} from 'firebase/firestore';

const projectId = process.env.GCLOUD_PROJECT || 'demo-bfs-rules';
const host = process.env.FIREBASE_EMULATOR_HOST || '127.0.0.1';
const adminApp = initializeAdminApp({ projectId }, 'bfs-rules-admin');
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp);
const clientApp = initializeClientApp({
  apiKey: 'fake-api-key',
  authDomain: 'localhost',
  projectId,
}, 'bfs-rules-client');
const clientAuth = getAuth(clientApp);
const clientDb = getFirestore(clientApp);
connectAuthEmulator(clientAuth, `http://${host}:9099`, { disableWarnings: true });
connectFirestoreEmulator(clientDb, host, 8080);

const users = {};
async function createFixtureUser(name, claims) {
  const email = `${name}@example.test`;
  const password = 'test-password-123';
  const record = await adminAuth.createUser({ email, password, emailVerified: true });
  await adminAuth.setCustomUserClaims(record.uid, claims);
  return { uid: record.uid, email, password };
}
async function signIn(user) {
  await signOut(clientAuth).catch(() => {});
  await signInWithEmailAndPassword(clientAuth, user.email, user.password);
  await clientAuth.currentUser.getIdToken(true);
}
async function read(path) {
  return getDoc(doc(clientDb, ...path.split('/')));
}
async function expectDenied(operation, label) {
  await assert.rejects(operation, error => error?.code === 'permission-denied', label);
}

try {
  users.owner = await createFixtureUser('owner', { role: 'admin' });
  users.agent = await createFixtureUser('agent', { role: 'agent', agentType: 'csc' });
  users.otherAgent = await createFixtureUser('other-agent', { role: 'agent', agentType: 'csc' });
  users.userSuspendedAgent = await createFixtureUser('user-suspended-agent', { role: 'agent', agentType: 'csc' });
  users.profileSuspendedAgent = await createFixtureUser('profile-suspended-agent', { role: 'agent', agentType: 'csc' });
  users.pendingAgent = await createFixtureUser('pending-agent', { role: 'agent', agentType: 'csc' });
  users.cscStaff = await createFixtureUser('csc-staff', { role: 'staff', staffRoleId: 'csc_reader' });
  users.salesStaff = await createFixtureUser('sales-staff', { role: 'staff', staffRoleId: 'sales_reader' });
  users.suspendedStaff = await createFixtureUser('suspended-staff', { role: 'staff', staffRoleId: 'csc_reader' });
  users.staleStaff = await createFixtureUser('stale-staff', { role: 'staff', staffRoleId: 'csc_reader' });

  await adminDb.collection('settings').doc('adminBootstrap').set({ uid: users.owner.uid });
  await adminDb.collection('settings').doc('leadInternalNotesMigration').set({ completed: true });
  await adminDb.collection('users').doc(users.userSuspendedAgent.uid).set({ status: 'suspended' });
  await adminDb.collection('agentProfiles').doc(users.profileSuspendedAgent.uid).set({ status: 'suspended' });
  await adminDb.collection('agentProfiles').doc(users.pendingAgent.uid).set({ authEnforcementPending: true });

  const validAfter = Math.floor(Date.now() / 1000) - 120;
  await adminDb.collection('staffAccess').doc(users.cscStaff.uid).set({
    active: true, roleId: 'csc_reader', validAfter,
  });
  await adminDb.collection('staffAccess').doc(users.salesStaff.uid).set({
    active: true, roleId: 'sales_reader', validAfter,
  });
  await adminDb.collection('staffAccess').doc(users.suspendedStaff.uid).set({
    active: false, roleId: 'csc_reader', validAfter,
  });
  await adminDb.collection('staffAccess').doc(users.staleStaff.uid).set({
    active: true, roleId: 'csc_reader', validAfter: Math.floor(Date.now() / 1000) + 3600,
  });
  await adminDb.collection('staffRoles').doc('csc_reader').set({
    active: true, agentTypeScope: 'csc',
    permissions: { 'leads.read_assigned': true },
  });
  await adminDb.collection('staffRoles').doc('sales_reader').set({
    active: true, agentTypeScope: 'sales',
    permissions: { 'leads.read_all': true },
  });

  await adminDb.collection('leads').doc('BFS-AGENT-OWNED').set({
    ownerUid: users.agent.uid, assignedStaffUids: [], agentType: 'csc',
  });
  await adminDb.collection('leads').doc('BFS-CSC-ASSIGNED').set({
    ownerUid: users.otherAgent.uid, assignedStaffUids: [users.cscStaff.uid], agentType: 'csc',
  });
  await adminDb.collection('leads').doc('BFS-CSC-UNASSIGNED').set({
    ownerUid: users.otherAgent.uid, assignedStaffUids: [], agentType: 'csc',
  });
  await adminDb.collection('leads').doc('BFS-USER-SUSPENDED-AGENT').set({ ownerUid: users.userSuspendedAgent.uid, assignedStaffUids: [], agentType: 'csc' });
  await adminDb.collection('leads').doc('BFS-PROFILE-SUSPENDED-AGENT').set({ ownerUid: users.profileSuspendedAgent.uid, assignedStaffUids: [], agentType: 'csc' });
  await adminDb.collection('leads').doc('BFS-PENDING-AGENT').set({ ownerUid: users.pendingAgent.uid, assignedStaffUids: [], agentType: 'csc' });
  await adminDb.collection('leads').doc('BFS-SALES-LEAD').set({
    ownerUid: users.otherAgent.uid, assignedStaffUids: [], agentType: 'sales',
  });
  await adminDb.collection('leads').doc('BFS-AGENT-OWNED')
    .collection('adminNotes').doc('current').set({ internal: 'private note' });
  await adminDb.collection('notifications').doc('for-agent').set({
    recipientUid: users.agent.uid, title: 'own notification',
  });
  await adminDb.collection('notifications').doc('for-other-agent').set({
    recipientUid: users.otherAgent.uid, title: 'other notification',
  });
  await adminDb.collection('notifications').doc('for-user-suspended-agent').set({ recipientUid: users.userSuspendedAgent.uid, title: 'suspended user notification' });
  await adminDb.collection('notifications').doc('for-profile-suspended-agent').set({ recipientUid: users.profileSuspendedAgent.uid, title: 'suspended profile notification' });
  await adminDb.collection('notifications').doc('for-pending-agent').set({ recipientUid: users.pendingAgent.uid, title: 'pending enforcement notification' });
  await adminDb.collection('leads').doc('BFS-AGENT-OWNED').collection('generatedFiles').doc('final-pdf').set({ objectKey: 'private/test.pdf' });
  await adminDb.collection('notifications').doc('for-admin').set({
    recipientRole: 'admin', recipientUid: null, title: 'admin notification',
  });

  // Applicant/agent rules: owner-only read, migration gate, and no direct writes.
  await signIn(users.agent);
  assert.equal((await read('leads/BFS-AGENT-OWNED')).exists(), true);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'agent must not read another agent\'s lead');
  await expectDenied(
    setDoc(doc(clientDb, 'leads', 'BFS-AGENT-OWNED'), { ownerUid: users.agent.uid, status: 'tampered' }),
    'agents must not write lead documents directly',
  );
  await adminDb.collection('settings').doc('leadInternalNotesMigration').set({ completed: false });
  await signIn(users.agent);
  await expectDenied(read('leads/BFS-AGENT-OWNED'), 'agent lead reads stay closed while migration is incomplete');
  await adminDb.collection('settings').doc('leadInternalNotesMigration').set({ completed: true });
  await signIn(users.agent);
  assert.equal((await read('leads/BFS-AGENT-OWNED')).exists(), true);


  // Agent suspension markers in either profile close direct lead and notification reads.
  await signIn(users.userSuspendedAgent);
  await expectDenied(read('leads/BFS-USER-SUSPENDED-AGENT'), 'suspended users profile blocks agent lead reads');
  await expectDenied(read('notifications/for-user-suspended-agent'), 'suspended users profile blocks agent notifications');
  await signIn(users.profileSuspendedAgent);
  await expectDenied(read('leads/BFS-PROFILE-SUSPENDED-AGENT'), 'suspended agent profile blocks lead reads');
  await expectDenied(read('notifications/for-profile-suspended-agent'), 'suspended agent profile blocks notifications');
  await signIn(users.pendingAgent);
  await expectDenied(read('leads/BFS-PENDING-AGENT'), 'pending auth enforcement blocks agent lead reads');
  await expectDenied(read('notifications/for-pending-agent'), 'pending auth enforcement blocks agent notifications');

  // Staff rules: current access record, fresh role and programme/assignment scopes.
  await signIn(users.cscStaff);
  assert.equal((await read('leads/BFS-CSC-ASSIGNED')).exists(), true);
  await expectDenied(read('leads/BFS-CSC-UNASSIGNED'), 'assigned-only staff must not read an unassigned lead');
  await expectDenied(read('leads/BFS-SALES-LEAD'), 'CSC staff must not read Sales leads');
  await expectDenied(read('leads/BFS-AGENT-OWNED/adminNotes/current'), 'staff must not read private admin notes');
  await expectDenied(read('leads/BFS-AGENT-OWNED/generatedFiles/final-pdf'), 'staff must not read generated final PDF metadata');

  await signIn(users.salesStaff);
  assert.equal((await read('leads/BFS-SALES-LEAD')).exists(), true);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'Sales-scoped staff must not read CSC leads');

  // Suspension, stale auth_time and disabled role templates immediately close reads.
  await signIn(users.suspendedStaff);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'suspended staff must not read leads');
  await signIn(users.staleStaff);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'staff tokens older than validAfter must not read leads');

  await adminDb.collection('staffAccess').doc(users.cscStaff.uid).update({ active: false });
  await signIn(users.cscStaff);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'suspending an active staff account invalidates its existing session');
  await adminDb.collection('staffAccess').doc(users.cscStaff.uid).update({ active: true });
  await adminDb.collection('staffRoles').doc('csc_reader').update({ active: false });
  await signIn(users.cscStaff);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'disabling a staff role immediately closes reads');
  await adminDb.collection('staffRoles').doc('csc_reader').update({ active: true });
  await adminDb.collection('staffAccess').doc(users.cscStaff.uid).update({ roleId: 'sales_reader' });
  await signIn(users.cscStaff);
  await expectDenied(read('leads/BFS-CSC-ASSIGNED'), 'a mismatched staff access role invalidates the session');
  await adminDb.collection('staffAccess').doc(users.cscStaff.uid).update({ roleId: 'csc_reader' });

  // Notifications stay recipient-specific; only the System Owner reads admin notifications.
  await signIn(users.agent);
  assert.equal((await read('notifications/for-agent')).exists(), true);
  await expectDenied(read('notifications/for-other-agent'), 'users must not read another user\'s notifications');
  await expectDenied(read('notifications/for-admin'), 'agents must not read admin notifications');

  await adminDb.collection('settings').doc('adminBootstrap').set({ uid: users.otherAgent.uid });
  await signIn(users.owner);
  await expectDenied(read('leads/BFS-CSC-UNASSIGNED'), 'an admin claim without the matching System Owner marker is not privileged');
  await adminDb.collection('settings').doc('adminBootstrap').set({ uid: users.owner.uid });
  await signIn(users.owner);
  assert.equal((await read('leads/BFS-CSC-UNASSIGNED')).exists(), true);
  await expectDenied(read('leads/BFS-AGENT-OWNED/adminNotes/current'), 'private notes stay backend-only even for client admin');
  await expectDenied(read('leads/BFS-AGENT-OWNED/generatedFiles/final-pdf'), 'generated final PDFs stay backend-only even for client admin');
  assert.equal((await read('notifications/for-admin')).exists(), true);
  await expectDenied(
    setDoc(doc(clientDb, 'leads', 'BFS-CSC-UNASSIGNED'), { ownerUid: users.owner.uid }),
    'System Owner still cannot write lead docs directly',
  );

  console.log('Firestore Emulator rules integration tests passed: owner, agent suspension, programme/assignment-scoped staff, migration gate, private notes, generated PDFs and notifications.');
} finally {
  await signOut(clientAuth).catch(() => {});
  await deleteClientApp(clientApp).catch(() => {});
  await deleteAdminApp(adminApp).catch(() => {});
}
