const BUILT_IN_PERMISSION_GRANTS = Object.freeze({
  business_admin: Object.freeze(['leads.assign_staff']),
  operations_manager: Object.freeze(['leads.assign_staff']),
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
