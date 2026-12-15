import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { filterWorkspaceLeads } from './shared/workspace-leads.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');

  try {
    const user = await requireUser(request, ['admin', 'staff', 'agent']);
    const leadsRef = db.collection('leads');
    let snapshots = [];

    if (user.role === 'admin' ||
        (user.role === 'staff' && user.staffRole?.permissions?.['leads.read_all'] === true)) {
      const snapshot = await leadsRef.get();
      snapshots = snapshot.docs;
    } else if (user.role === 'agent') {
      const snapshot = await leadsRef.where('ownerUid', '==', user.uid).get();
      snapshots = snapshot.docs;
    } else if (user.role === 'staff' &&
               user.staffRole?.permissions?.['leads.read_assigned'] === true) {
      // Admin SDK queries avoid client Firestore rules' inability to return a
      // record that has not been positively authorised by its query shape.
      // Every merged record is still checked again by isWorkspaceLeadVisible.
      const [owned, assigned] = await Promise.all([
        leadsRef.where('ownerUid', '==', user.uid).get(),
        leadsRef.where('assignedStaffUids', 'array-contains', user.uid).get(),
      ]);
      const byId = new Map();
      for (const snapshot of [...owned.docs, ...assigned.docs]) byId.set(snapshot.id, snapshot);
      snapshots = [...byId.values()];
    } else {
      throw Object.assign(new Error('You do not have permission to view customer leads.'), { status: 403 });
    }

    const documents = snapshots.map(snapshot => ({
      id: snapshot.id,
      data: snapshot.data(),
    }));
    const leads = filterWorkspaceLeads(user, documents);
    return json(200, { ok: true, leads });
  } catch (error) {
    console.error('list-workspace-leads', error);
    return json(errorStatus(error), {
      error: error.message || 'Could not load your customer leads.',
    });
  }
};
