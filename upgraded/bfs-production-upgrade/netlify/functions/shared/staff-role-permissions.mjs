const BUILT_IN_PERMISSION_GRANTS = Object.freeze({
  operations_manager: Object.freeze(['leads.assign_staff','televerification.read','televerification.create','televerification.update','televerification.outcome_update','televerification.export']),
  business_admin: Object.freeze(['leads.assign_staff','televerification.read','televerification.create','televerification.update','televerification.outcome_update','televerification.export']),
  lead_manager: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  loan_officer: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  csc_manager: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  csc_coordinator: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  support_executive: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  sales_manager: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  verification_officer: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
  finance_officer: Object.freeze(['televerification.read','televerification.outcome_update']),
  auditor: Object.freeze(['televerification.read']),
  telecaller: Object.freeze(['televerification.read','televerification.create','televerification.update','televerification.export']),
});

/**
 * Resolve policy grants for trusted built-in roles without mutating Firestore.
 * Custom roles and role documents not explicitly marked builtIn are untouched.
 */
export function withEffectiveStaffPermissions(role) {
  if (!role || role.builtIn !== true) return role;
  const grants = BUILT_IN_PERMISSION_GRANTS[role.id] || [];
  if (!grants.length) return role;

  const permissions = { ...(role.permissions || {}) };
  let changed = false;
  for (const permission of grants) {
    if (permissions[permission] !== true) {
      permissions[permission] = true;
      changed = true;
    }
  }
  return changed ? { ...role, permissions } : role;
}

/** Apply the same effective-permission policy to role-list API responses. */
export function withEffectiveStaffPermissionsForList(roles) {
  return Array.isArray(roles) ? roles.map(withEffectiveStaffPermissions) : [];
}
