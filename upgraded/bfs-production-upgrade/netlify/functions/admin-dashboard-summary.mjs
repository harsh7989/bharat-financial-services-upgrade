import { db, AggregateField } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { registrationFeeFromSettings } from './shared/agent-types.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const count = async q => {
  const result = await q.count().get();
  return result.data().count;
};
const currentEnvironment = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    await requireUser(request, ['admin']);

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
      approvedApplications,rejectedApplications,paidPayments,settings,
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
      count(currentEnvironmentPayments),
      db.collection('settings').doc('registration').get(),
      count(currentEnvironmentExternal),
    ]);

    const [revenueSnap,externalRevenueSnap] = await Promise.all([
      currentEnvironmentPayments.aggregate({revenue:AggregateField.sum('amount')}).get(),
      currentEnvironmentAgentExternal.aggregate({revenue:AggregateField.sum('amountPaid')}).get(),
    ]);
    const configuration=settings.data()||{};
    // Older agent profiles may not have an agentType field. Since Banking Sales
    // is the only second programme, count unlabelled legacy profiles as CSC.
    const totalCscAgents=Math.max(0,totalAgents-totalSalesAgents);
    const pendingApplications=Math.max(0,totalApplications-approvedApplications-rejectedApplications);
    const cscRegistrationFee=registrationFeeFromSettings(configuration,'csc');
    const salesRegistrationFee=registrationFeeFromSettings(configuration,'sales');
    const internalRevenue=Number(revenueSnap.data().revenue||0);
    const externalRevenue=Number(externalRevenueSnap.data().revenue||0);

    return json(200,{
      environment:currentEnvironment,
      totalLeads,newLeads,contacted,processing,approved,rejected,
      totalAgents,totalCscAgents,totalSalesAgents,totalApplications,pendingApplications,
      approvedApplications,rejectedApplications,paidPayments,externalLinkCount,
      internalRegistrationRevenue:internalRevenue,
      externalRegistrationRevenue:externalRevenue,
      totalRegistrationRevenue:internalRevenue+externalRevenue,
      registrationFee:cscRegistrationFee,
      cscRegistrationFee,
      salesRegistrationFee,
    });
  }catch(error){
    console.error('admin-dashboard-summary',error);
    return json(errorStatus(error),{error:error.message||'Could not load dashboard statistics.'});
  }
};
