// Static literal import registry so Netlify's esbuild bundler discovers and
// bundles every Netlify function and shared helper while keeping Firebase Admin
// initialization lazy (preventing cold-start crashes when credentials are absent).

export type NetlifyFunctionModule = {
  default: (request: Request) => Promise<Response>;
};

export const FUNCTION_REGISTRY: Record<string, () => Promise<NetlifyFunctionModule>> = {
  'admin-agent-applications': () => import('../netlify/functions/admin-agent-applications.mjs'),
  'admin-create-agent-application': () => import('../netlify/functions/admin-create-agent-application.mjs'),
  'admin-dashboard-summary': () => import('../netlify/functions/admin-dashboard-summary.mjs'),
  'admin-list-agents': () => import('../netlify/functions/admin-list-agents.mjs'),
  'admin-manage-agent': () => import('../netlify/functions/admin-manage-agent.mjs'),
  'admin-payment-records': () => import('../netlify/functions/admin-payment-records.mjs'),
  'admin-reset-agent-claim-code': () => import('../netlify/functions/admin-reset-agent-claim-code.mjs'),
  'admin-staff-access': () => import('../netlify/functions/admin-staff-access.mjs'),
  'admin-upi-action': () => import('../netlify/functions/admin-upi-action.mjs'),
  'admin-upi-payments': () => import('../netlify/functions/admin-upi-payments.mjs'),
  'applicant-status': () => import('../netlify/functions/applicant-status.mjs'),
  'bootstrap-admin': () => import('../netlify/functions/bootstrap-admin.mjs'),
  'confirm-upload': () => import('../netlify/functions/confirm-upload.mjs'),
  'create-agent-application': () => import('../netlify/functions/create-agent-application.mjs'),
  'create-download-url': () => import('../netlify/functions/create-download-url.mjs'),
  'create-lead': () => import('../netlify/functions/create-lead.mjs'),
  'create-upload-url': () => import('../netlify/functions/create-upload-url.mjs'),
  'delete-lead-file': () => import('../netlify/functions/delete-lead-file.mjs'),
  'file-job-status': () => import('../netlify/functions/file-job-status.mjs'),
  'generate-loan-televerification-pdf': () => import('../netlify/functions/generate-loan-televerification-pdf.mjs'),
  'get-lead-internal-notes': () => import('../netlify/functions/get-lead-internal-notes.mjs'),
  'get-loan-televerification': () => import('../netlify/functions/get-loan-televerification.mjs'),
  'list-applicant-notifications': () => import('../netlify/functions/list-applicant-notifications.mjs'),
  'list-application-files': () => import('../netlify/functions/list-application-files.mjs'),
  'list-lead-files': () => import('../netlify/functions/list-lead-files.mjs'),
  'list-telephone-verifications': () => import('../netlify/functions/list-telephone-verifications.mjs'),
  'list-verification-questions': () => import('../netlify/functions/list-verification-questions.mjs'),
  'list-workspace-leads': () => import('../netlify/functions/list-workspace-leads.mjs'),
  'log-lead-share': () => import('../netlify/functions/log-lead-share.mjs'),
  'manage-lead-assignment': () => import('../netlify/functions/manage-lead-assignment.mjs'),
  'manage-verification-question': () => import('../netlify/functions/manage-verification-question.mjs'),
  'registration-fee': () => import('../netlify/functions/registration-fee.mjs'),
  'review-agent-application': () => import('../netlify/functions/review-agent-application.mjs'),
  'save-loan-televerification': () => import('../netlify/functions/save-loan-televerification.mjs'),
  'save-telephone-verification': () => import('../netlify/functions/save-telephone-verification.mjs'),
  'update-agent-application': () => import('../netlify/functions/update-agent-application.mjs'),
  'update-lead': () => import('../netlify/functions/update-lead.mjs'),
  'update-registration-fee': () => import('../netlify/functions/update-registration-fee.mjs'),
  'upi-create-order': () => import('../netlify/functions/upi-create-order.mjs'),
  'upi-create-payment-link': () => import('../netlify/functions/upi-create-payment-link.mjs'),
  'upi-public-checkout': () => import('../netlify/functions/upi-public-checkout.mjs'),
  'upi-webhook': () => import('../netlify/functions/upi-webhook.mjs'),
};

export async function loadSharedAdminSdk() {
  const [adminMod, staffAccessMod, agentAccessMod, staffSessionMod] = await Promise.all([
    import('../netlify/functions/shared/admin.mjs'),
    import('../netlify/functions/shared/staff-access.mjs'),
    import('../netlify/functions/shared/agent-access.mjs'),
    import('../netlify/functions/shared/staff-session.mjs'),
  ]);
  return {
    adminAuth: adminMod.adminAuth,
    db: adminMod.db,
    FieldValue: adminMod.FieldValue,
    getStaffRole: staffAccessMod.getStaffRole,
    isAgentSuspended: agentAccessMod.isAgentSuspended,
    staffAuthTimeIsFresh: staffSessionMod.staffAuthTimeIsFresh,
  };
}
