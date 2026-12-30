import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { filterWorkspaceLeads, searchWorkspaceLeads } from './shared/workspace-leads.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin', 'staff', 'agent']);
    const url = new URL(request.url);
    const searchQuery = String(url.searchParams.get('q') || '').trim();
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
    const visibleLeads = filterWorkspaceLeads(user, documents);

    // Enrich missing Agent ID / uploader email / assigned staff names for comprehensive search.
    const agentUidsToFetch = new Set();
    const userUidsToFetch = new Set();
    for (const lead of visibleLeads) {
      if (!lead.agentId && lead.ownerUid && lead.submittedByRole === 'agent') agentUidsToFetch.add(lead.ownerUid);
      if (!lead.ownerEmail && lead.ownerUid) userUidsToFetch.add(lead.ownerUid);
      if (Array.isArray(lead.assignedStaffUids)) {
        for (const uid of lead.assignedStaffUids) userUidsToFetch.add(uid);
      }
    }

    const agentMap = new Map();
    const userMap = new Map();
    await Promise.all([
      ...[...agentUidsToFetch].map(async uid => {
        const snap = await db.collection('agentProfiles').doc(uid).get().catch(() => null);
        if (snap?.exists) agentMap.set(uid, snap.data());
      }),
      ...[...userUidsToFetch].map(async uid => {
        const snap = await db.collection('users').doc(uid).get().catch(() => null);
        if (snap?.exists) userMap.set(uid, snap.data());
      }),
    ]);

    const enrichedLeads = visibleLeads.map(lead => {
      const agentProfile = agentMap.get(lead.ownerUid);
      const userProfile = userMap.get(lead.ownerUid);
      const assignedStaffNames = Array.isArray(lead.assignedStaffUids)
        ? lead.assignedStaffUids
            .map(uid => userMap.get(uid)?.displayName || userMap.get(uid)?.email || '')
            .filter(Boolean)
        : [];
      return {
        ...lead,
        agentId: lead.agentId || agentProfile?.agentId || '',
        ownerEmail: lead.ownerEmail || lead.username || userProfile?.email || '',
        ...(assignedStaffNames.length ? { assignedStaffNames } : {}),
      };
    });

    const leads = searchQuery
      ? searchWorkspaceLeads(enrichedLeads, searchQuery, { includeInternalNotes: false })
      : enrichedLeads;

    return json(200, { ok: true, leads, totalVisible: enrichedLeads.length });
  } catch (error) {
    console.error('list-workspace-leads', error);
    return json(errorStatus(error), {
      error: error.message || 'Could not load your customer leads.',
    });
  }
};
