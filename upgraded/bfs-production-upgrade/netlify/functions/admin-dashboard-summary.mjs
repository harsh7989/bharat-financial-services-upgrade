import { db, AggregateField } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const count = async q => {
  const result = await q.count().get();
  return result.data().count;
};
const currentEnvironment = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    await requireUser(request, ['admin']);

    const leads = db.collection('leads');
    const apps = db.collection('agentApplications');
    const agents = db.collection('agentProfiles');
    const payments = db.collection('payments');
    const currentEnvironmentPayments = payments
      .where('status', '==', 'SUCCESS')
      .where('environment', '==', currentEnvironment);

    const [
      totalLeads, newLeads, contacted, processing, approved, rejected,
      totalAgents, totalApplications, approvedApplications, rejectedApplications,
      paidPayments, settings,
    ] = await Promise.all([
      count(leads),
      count(leads.where('status', '==', 'New')),
      count(leads.where('status', '==', 'Contacted')),
      count(leads.where('status', '==', 'Processing')),
      count(leads.where('status', '==', 'Approved')),
      count(leads.where('status', '==', 'Rejected')),
      count(agents.where('status', '==', 'active')),
      count(apps),
      count(apps.where('status', '==', 'approved')),
      count(apps.where('status', '==', 'rejected')),
      count(currentEnvironmentPayments),
      db.collection('settings').doc('registration').get(),
    ]);

    const revenueSnap = await currentEnvironmentPayments
      .aggregate({ revenue: AggregateField.sum('amount') })
      .get();

    const pendingApplications = Math.max(
      0, totalApplications - approvedApplications - rejectedApplications
    );

    return json(200, {
      environment: currentEnvironment,
      totalLeads, newLeads, contacted, processing, approved, rejected,
      totalAgents, totalApplications, pendingApplications,
      approvedApplications, rejectedApplications, paidPayments,
      totalRegistrationRevenue: Number(revenueSnap.data().revenue || 0),
      registrationFee: settings.data()?.fee ?? 499,
    });
  } catch (error) {
    console.error('admin-dashboard-summary', error);
    return json(errorStatus(error), { error: error.message || 'Could not load dashboard statistics.' });
  }
};
