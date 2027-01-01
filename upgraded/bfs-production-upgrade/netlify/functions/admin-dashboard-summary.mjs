import { db, AggregateField } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { registrationFeeFromSettings } from './shared/agent-types.mjs';
import { hasStaffPermission } from './shared/staff-access.mjs';
import { getDirectUpiConfig } from './shared/direct-upi.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const count = async q => {
  const result = await q.count().get();
  return result.data().count;
};

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const cfg = getDirectUpiConfig();
    const currentEnvironment = cfg.mode === 'live' ? 'production' : 'sandbox';

    const canReadPayments = user.role === 'admin' || hasStaffPermission(user, 'payments.read');
    const settings = await db.collection('settings').doc('registration').get();
    const configuration = settings.data() || {};
    const cscRegistrationFee = registrationFeeFromSettings(configuration, 'csc');
    const salesRegistrationFee = registrationFeeFromSettings(configuration, 'sales');

    if (user.role === 'staff' &&
        (user.agentTypeScope !== 'all' || user.staffRole?.permissions?.['leads.read_all'] !== true)) {
      const scope = user.agentTypeScope || 'all';
      return json(200, {
        environment: currentEnvironment,
        paymentsStatsAvailable: false,
        ...(canReadPayments ? (scope === 'csc'
          ? { registrationFee: cscRegistrationFee, cscRegistrationFee }
          : scope === 'sales'
            ? { registrationFee: salesRegistrationFee, salesRegistrationFee }
            : { cscRegistrationFee, salesRegistrationFee }) : {}),
      });
    }

    const leads = db.collection('leads');
    const apps = db.collection('agentApplications');
    const agents = db.collection('agentProfiles');
    const upiOrders = db.collection('upiOrders');
    const paidUpiOrders = upiOrders.where('status', '==', 'PAID_VERIFIED');
    const openUnmatched = db.collection('upiUnmatchedCredits').where('status', '==', 'OPEN');

    const [
      totalLeads, newLeads, contacted, processing, approved, rejected,
      totalAgents, totalSalesAgents, totalApplications,
      approvedApplications, rejectedApplications, paidPayments, unmatchedCredits,
    ] = await Promise.all([
      count(leads),
      count(leads.where('status', '==', 'New')),
      count(leads.where('status', '==', 'Contacted')),
      count(leads.where('status', '==', 'Processing')),
      count(leads.where('status', '==', 'Approved')),
      count(leads.where('status', '==', 'Rejected')),
      count(agents),
      count(agents.where('agentType', '==', 'sales')),
      count(apps),
      count(apps.where('status', '==', 'approved')),
      count(apps.where('status', '==', 'rejected')),
      canReadPayments ? count(paidUpiOrders) : Promise.resolve(null),
      canReadPayments ? count(openUnmatched) : Promise.resolve(null),
    ]);

    const revenueSnap = canReadPayments
      ? await paidUpiOrders.aggregate({ revenue: AggregateField.sum('amountPaid') }).get()
      : null;

    const totalCscAgents = Math.max(0, totalAgents - totalSalesAgents);
    const pendingApplications = Math.max(0, totalApplications - approvedApplications - rejectedApplications);
    const totalRevenue = canReadPayments ? Number(revenueSnap.data().revenue || 0) : null;

    return json(200, {
      environment: currentEnvironment,
      upiMode: cfg.mode,
      totalLeads, newLeads, contacted, processing, approved, rejected,
      totalAgents, totalCscAgents, totalSalesAgents, totalApplications, pendingApplications,
      approvedApplications, rejectedApplications,
      paymentsStatsAvailable: canReadPayments,
      ...(canReadPayments ? {
        paidPayments,
        unmatchedCredits,
        totalRegistrationRevenue: totalRevenue,
        totalRevenue,
        registrationFee: cscRegistrationFee,
        cscRegistrationFee,
        salesRegistrationFee,
      } : {}),
    });
  } catch (error) {
    console.error('admin-dashboard-summary', error);
    return json(errorStatus(error), { error: error.message || 'Could not load dashboard statistics.' });
  }
};
