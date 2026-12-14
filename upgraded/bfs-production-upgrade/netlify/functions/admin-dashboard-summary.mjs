import { db, AggregateField } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { registrationFeeFromSettings } from './shared/agent-types.mjs';
import { hasStaffPermission } from './shared/staff-access.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const count = async q => {
  const result = await q.count().get();
  return result.data().count;
};
const currentEnvironment = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','staff']);

    const canReadPayments = user.role === 'admin' || hasStaffPermission(user, 'payments.read');
    const settings = await db.collection('settings').doc('registration').get();
    const configuration = settings.data() || {};
    const cscRegistrationFee = registrationFeeFromSettings(configuration, 'csc');
    const salesRegistrationFee = registrationFeeFromSettings(configuration, 'sales');
    // Scoped or assigned-only staff may see the payment forms' fee settings,
    // but must not receive company-wide lead, application or revenue totals.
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
    const payments = db.collection('payments');
    const externalLinks = db.collection('externalPaymentLinks');
    const currentEnvironmentPayments = payments
      .where('status', '==', 'SUCCESS')
      .where('environment', '==', currentEnvironment);
    const currentEnvironmentExternal = externalLinks.where('environment', '==', currentEnvironment);
    const currentEnvironmentAgentExternal = currentEnvironmentExternal.where('targetType', '==', 'application');

    const [
      totalLeads,newLeads,contacted,processing,approved,rejected,
      totalAgents,totalSalesAgents,totalApplications,
      approvedApplications,rejectedApplications,paidPayments,
      externalLinkCount,
    ] = await Promise.all([
      count(leads),
      count(leads.where('status','==','New')),
      count(leads.where('status','==','Contacted')),
      count(leads.where('status','==','Processing')),
      count(leads.where('status','==','Approved')),
      count(leads.where('status','==','Rejected')),
      count(agents),
      count(agents.where('agentType','==','sales')),
      count(apps),
      count(apps.where('status','==','approved')),
      count(apps.where('status','==','rejected')),
      canReadPayments ? count(currentEnvironmentPayments) : Promise.resolve(null),
      canReadPayments ? count(currentEnvironmentExternal) : Promise.resolve(null),
    ]);

    const [revenueSnap,externalRevenueSnap] = canReadPayments ? await Promise.all([
      currentEnvironmentPayments.aggregate({revenue:AggregateField.sum('amount')}).get(),
      currentEnvironmentAgentExternal.aggregate({revenue:AggregateField.sum('amountPaid')}).get(),
    ]) : [null, null];
        // Older agent profiles may not have an agentType field. Since Banking Sales
    // is the only second programme, count unlabelled legacy profiles as CSC.
    const totalCscAgents=Math.max(0,totalAgents-totalSalesAgents);
    const pendingApplications=Math.max(0,totalApplications-approvedApplications-rejectedApplications);
    const internalRevenue=canReadPayments ? Number(revenueSnap.data().revenue||0) : null;
    const externalRevenue=canReadPayments ? Number(externalRevenueSnap.data().revenue||0) : null;

    return json(200,{
      environment:currentEnvironment,
      totalLeads,newLeads,contacted,processing,approved,rejected,
      totalAgents,totalCscAgents,totalSalesAgents,totalApplications,pendingApplications,
      approvedApplications,rejectedApplications,
      paymentsStatsAvailable: canReadPayments,
      ...(canReadPayments ? {
        paidPayments,externalLinkCount,
        internalRegistrationRevenue:internalRevenue,
        externalRegistrationRevenue:externalRevenue,
        totalRegistrationRevenue:internalRevenue+externalRevenue,
        registrationFee:cscRegistrationFee,
        cscRegistrationFee,
        salesRegistrationFee,
      } : {}),
    });
  }catch(error){
    console.error('admin-dashboard-summary',error);
    return json(errorStatus(error),{error:error.message||'Could not load dashboard statistics.'});
  }
};
