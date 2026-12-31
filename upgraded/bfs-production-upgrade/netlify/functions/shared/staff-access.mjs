import { db, FieldValue } from './admin.mjs';
import { withEffectiveStaffPermissions } from './staff-role-permissions.mjs';

export const PERMISSION_CATALOG = [
  { id: 'dashboard.read', group: 'Workspace', label: 'View dashboard', description: 'View permitted dashboard metrics and summaries.' },
  { id: 'leads.read_all', group: 'Customer leads', label: 'View all leads', description: 'Read all customer leads in the company.' },
  { id: 'leads.read_assigned', group: 'Customer leads', label: 'View assigned leads', description: 'Read only leads assigned to this employee or created by them.' },
  { id: 'leads.create', group: 'Customer leads', label: 'Create leads', description: 'Create customer lead records.' },
  { id: 'leads.update_all', group: 'Customer leads', label: 'Update all leads', description: 'Update status and permitted fields on all leads.' },
  { id: 'leads.assign_staff', group: 'Customer leads', label: 'Assign leads to employees', description: 'Assign and reassign accessible customer leads to active employees within programme scope.' },
  { id: 'leads.update_assigned', group: 'Customer leads', label: 'Update assigned leads', description: 'Update status and permitted fields only on assigned leads.' },
  { id: 'applications.read', group: 'Agent applications', label: 'View agent applications', description: 'View applications within the assigned programme scope.' },
  { id: 'applications.create', group: 'Agent applications', label: 'Create candidate records', description: 'Create a manual candidate application.' },
  { id: 'applications.review', group: 'Agent applications', label: 'Review applications', description: 'Request information, reject or approve eligible applications.' },
  { id: 'applications.invitations', group: 'Agent applications', label: 'Manage invitations', description: 'Issue or reset candidate invitation codes.' },
  { id: 'payments.read', group: 'Payments', label: 'View payments', description: 'View Direct UPI orders, payment links and revenue summaries.' },
  { id: 'payments.attach_external', group: 'Payments', label: 'Create & manage UPI links', description: 'Create custom Direct UPI payment links for leads and applications.' },
  { id: 'payments.manage_fees', group: 'Payments', label: 'Manage application fees', description: 'Change Freelance Agent and Freelance Sales Representative application fees.' },
  { id: 'verification.read', group: 'Telephone verification', label: 'View verification history', description: 'Read telephone verification history for accessible leads.' },
  { id: 'verification.create', group: 'Telephone verification', label: 'Record telephone verification', description: 'Submit completed telephone verification records.' },
  { id: 'verification.manage_questions', group: 'Telephone verification', label: 'Manage verification questions', description: 'Create, edit or disable verification questions.' },
  { id: 'televerification.read', group: 'Loan tele-verification form', label: 'View application form', description: 'View the structured loan tele-verification form and its history on permitted leads.' },
  { id: 'televerification.create', group: 'Loan tele-verification form', label: 'Create application form', description: 'Create and complete the structured customer application capture on permitted leads.' },
  { id: 'televerification.update', group: 'Loan tele-verification form', label: 'Update application form', description: 'Edit draft and call-verification fields on permitted leads.' },
  { id: 'televerification.outcome_update', group: 'Loan tele-verification form', label: 'Update sanction and disbursement', description: 'Record lender-reported sanction, fee and disbursement outcome fields.' },
  { id: 'televerification.export', group: 'Loan tele-verification form', label: 'Export tele-verification PDF', description: 'Generate and download the standalone form PDF without supporting attachments.' },
  { id: 'files.read', group: 'Documents', label: 'View documents', description: 'List and download documents on accessible records.' },
  { id: 'files.upload', group: 'Documents', label: 'Upload documents', description: 'Upload supporting documents to accessible records.' },
  { id: 'files.delete', group: 'Documents', label: 'Delete documents', description: 'Delete documents from accessible records.' },
  { id: 'staff.read', group: 'Staff access', label: 'View staff accounts', description: 'View employee accounts and their assigned roles.' },
  { id: 'staff.manage', group: 'Staff access', label: 'Manage staff accounts', description: 'Invite employees, assign roles, suspend and revoke staff access.' },
  { id: 'roles.manage', group: 'Staff access', label: 'Manage role templates', description: 'Create and edit permission templates within your own authority.' },
];

const PERMISSION_IDS = new Set(PERMISSION_CATALOG.map(item => item.id));
const all = (...ids) => Object.fromEntries(ids.map(id => [id, true]));
const DEFAULT_STAFF_ROLES = [
  {
    id: 'business_admin', name: 'Business Administrator',
    description: 'The main day-to-day business administrator role. Manages staff and business operations, but cannot claim or replace the separate System Owner account.',
    agentTypeScope: 'all', leadScope: 'all', systemRole: true,
    permissions: all(...PERMISSION_IDS),
  },
  {
    id: 'operations_manager', name: 'Operations Manager',
    description: 'Oversees lead operations, agent onboarding, application reviews and day-to-day verification across the company.',
    agentTypeScope: 'all', leadScope: 'all',
    permissions: all('dashboard.read','leads.read_all','leads.create','leads.update_all','leads.assign_staff','applications.read','applications.create','applications.review','applications.invitations','payments.read','verification.read','verification.create','files.read','files.upload','files.delete'),
  },
  {
    id: 'lead_manager', name: 'Lead Manager',
    description: 'Manages and monitors the full customer lead pipeline across the company.',
    agentTypeScope: 'all', leadScope: 'all',
    permissions: all('dashboard.read','leads.read_all','leads.create','leads.update_all','files.read','files.upload','verification.read','verification.create'),
  },
  {
    id: 'loan_officer', name: 'Loan Officer / Processor',
    description: 'Works on assigned customer leads, updates progress and uploads relevant documents.',
    agentTypeScope: 'all', leadScope: 'assigned',
    permissions: all('leads.read_assigned','leads.create','leads.update_assigned','files.read','files.upload','verification.create'),
  },
  {
    id: 'csc_coordinator', name: 'Freelance Agent Coordinator',
    description: 'Handles Freelance Agent applications and related documents only.',
    agentTypeScope: 'csc', leadScope: 'assigned',
    permissions: all('applications.read','applications.create','applications.review','applications.invitations','payments.read','payments.attach_external','files.read','files.upload','files.delete'),
  },
  {
    id: 'csc_manager', name: 'Freelance Agent Manager',
    description: 'Oversees the Freelance Agent programme, applications and customer lead pipeline.',
    agentTypeScope: 'csc', leadScope: 'all',
    permissions: all('dashboard.read','leads.read_all','leads.create','leads.update_all','applications.read','applications.create','applications.review','applications.invitations','payments.read','payments.attach_external','files.read','files.upload','files.delete','verification.read','verification.create'),
  },
  {
    id: 'support_executive', name: 'Customer Support Executive',
    description: 'Handles customer follow-ups on assigned leads and records verification outcomes without access to private notes or finance settings.',
    agentTypeScope: 'all', leadScope: 'assigned',
    permissions: all('leads.read_assigned','leads.create','leads.update_assigned','files.read','files.upload','verification.read','verification.create'),
  },
  {
    id: 'sales_manager', name: 'Freelance Sales Representative Manager',
    description: 'Manages the Freelance Sales Representative programme and its customer lead pipeline.',
    agentTypeScope: 'sales', leadScope: 'all',
    permissions: all('dashboard.read','leads.read_all','leads.create','leads.update_all','applications.read','applications.create','applications.review','applications.invitations','payments.read','payments.attach_external','files.read','files.upload','verification.read','verification.create'),
  },
  {
    id: 'finance_officer', name: 'Finance & Payments Officer',
    description: 'Views verified Direct UPI payments and creates payment links. Fee changes and manual UTR overrides remain owner-only.',
    agentTypeScope: 'all', leadScope: 'assigned',
    permissions: all('applications.read','payments.read','payments.attach_external'),
  },
  {
    id: 'verification_officer', name: 'Verification Officer',
    description: 'Performs telephone verification on assigned customer records and views their verification history.',
    agentTypeScope: 'all', leadScope: 'assigned',
    permissions: all('leads.read_assigned','verification.read','verification.create','files.read'),
  },
  {
    id: 'telecaller', name: 'Telecaller / Customer Relationship Executive',
    description: 'Creates and follows up assigned leads. Cannot see private notes, payments or employee settings.',
    agentTypeScope: 'all', leadScope: 'assigned',
    permissions: all('leads.read_assigned','leads.create','leads.update_assigned'),
  },
  {
    id: 'auditor', name: 'Read-only Auditor',
    description: 'Read-only review access to business records and payment reconciliation without editing them.',
    agentTypeScope: 'all', leadScope: 'all',
    permissions: all('dashboard.read','leads.read_all','applications.read','payments.read','verification.read','files.read'),
  },
];

export async function ensureDefaultStaffRoles() {
  const refs = DEFAULT_STAFF_ROLES.map(role => db.collection('staffRoles').doc(role.id));
  const snapshots = await Promise.all(refs.map(ref => ref.get()));
  const batch = db.batch();
  let changed = false;
  snapshots.forEach((snap, index) => {
    if (!snap.exists) {
      batch.create(refs[index], {
        ...DEFAULT_STAFF_ROLES[index],
        active: true,
        builtIn: true,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      changed = true;
      return;
    }

  });
  if (changed) await batch.commit();
}

export async function getStaffRole(roleId) {
  if (!/^[a-z][a-z0-9_-]{1,49}$/.test(String(roleId || ''))) return null;
  const snap = await db.collection('staffRoles').doc(roleId).get();
  if (!snap.exists || snap.data().active === false) return null;

  const role = { id: snap.id, ...snap.data() };
  // Apply the built-in permission policy in memory. Existing authorization
  // documents are never mutated during login or ordinary role loading.
  return withEffectiveStaffPermissions(role);
}

export function hasStaffPermission(user, permission) {
  return user?.role === 'admin' || (
    user?.role === 'staff' &&
    user.staffRole?.active !== false &&
    user.staffRole?.permissions?.[permission] === true
  );
}

export function canAssignStaffRole(actor, targetRole) {
  if (!targetRole || targetRole.active === false) return false;
  if (actor?.role === 'admin') return targetRole.id !== 'system_owner';
  if (actor?.role !== 'staff' || !hasStaffPermission(actor, 'staff.manage')) return false;
  const actorPermissions = actor.staffRole?.permissions || {};
  for (const [permission, enabled] of Object.entries(targetRole.permissions || {})) {
    if (enabled === true && actorPermissions[permission] !== true) return false;
  }
  if (actor.staffRole?.agentTypeScope !== 'all' && targetRole.agentTypeScope !== actor.staffRole?.agentTypeScope) return false;
  if (targetRole.leadScope === 'all' && actor.staffRole?.leadScope !== 'all') return false;
  return targetRole.id !== 'system_owner';
}

export function validateRoleDefinition(body, actor) {
  const id = String(body?.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  const name = String(body?.name || '').trim().slice(0, 80);
  const description = String(body?.description || '').trim().slice(0, 300);
  const agentTypeScope = ['all', 'csc', 'sales'].includes(body?.agentTypeScope) ? body.agentTypeScope : 'all';
  const leadScope = body?.leadScope === 'assigned' ? 'assigned' : 'all';
  const requested = Array.isArray(body?.permissions) ? [...new Set(body.permissions)] : [];
  if (!/^[a-z][a-z0-9_-]{1,49}$/.test(id) || name.length < 2 || !description) {
    throw Object.assign(new Error('Enter a valid role ID, name and description.'), { status: 400 });
  }
  if (requested.some(permission => !PERMISSION_IDS.has(permission))) {
    throw Object.assign(new Error('The role includes an unknown permission.'), { status: 400 });
  }
  if (requested.includes('leads.update_all') && !requested.includes('leads.read_all')) {
    throw Object.assign(new Error('Updating all leads also requires permission to read all leads.'), { status: 400 });
  }
  if (requested.includes('leads.update_assigned') && !requested.includes('leads.read_assigned')) {
    throw Object.assign(new Error('Updating assigned leads also requires permission to read assigned leads.'), { status: 400 });
  }
  if (requested.includes('system.manage')) {
    throw Object.assign(new Error('System Owner permissions cannot be assigned to staff roles.'), { status: 403 });
  }
  const permissions = Object.fromEntries(requested.map(permission => [permission, true]));
  if (actor?.role === 'staff') {
    const actorPermissions = actor.staffRole?.permissions || {};
    for (const permission of requested) {
      if (actorPermissions[permission] !== true) {
        throw Object.assign(new Error('You cannot create a role with permissions you do not have.'), { status: 403 });
      }
    }
    if (actor.staffRole?.agentTypeScope !== 'all' && agentTypeScope !== actor.staffRole?.agentTypeScope) {
      throw Object.assign(new Error('You cannot grant a wider agent-programme scope than your own.'), { status: 403 });
    }
    if (leadScope === 'all' && actor.staffRole?.leadScope !== 'all') {
      throw Object.assign(new Error('You cannot grant company-wide lead access from an assigned-only role.'), { status: 403 });
    }
  } else if (actor?.role !== 'admin') {
    throw Object.assign(new Error('Only an authorized administrator can define roles.'), { status: 403 });
  }
  return { id, name, description, agentTypeScope, leadScope, permissions };
}

export async function assertApplicationTypeAccess(user, agentType) {
  if (user?.role === 'admin') return true;
  if (user?.role !== 'staff') {
    throw Object.assign(new Error('You do not have permission to access agent applications.'), { status: 403 });
  }
  const scope = user.staffRole?.agentTypeScope || 'none';
  if (scope !== 'all' && scope !== agentType) {
    throw Object.assign(new Error('This staff role is limited to a different agent programme.'), { status: 403 });
  }
  return true;
}

export { DEFAULT_STAFF_ROLES };
