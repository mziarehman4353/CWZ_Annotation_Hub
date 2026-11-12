const ROLE_PERMISSIONS = {
  lead: ['manage', 'review', 'quality', 'reports', 'export', 'roles'],
  manager: ['manage', 'review', 'quality', 'reports', 'export'],
  annotator: ['annotate'],
  adjudicator: ['review', 'reports'],
  reviewer: ['quality', 'reports'],
  researcher: ['reports', 'finalExport'],
};
function permissionsFor(member, snapshot) {
  const change = snapshot?.events.filter(event => event.type === 'member_roles_changed' && event.member_id === member.id).at(-1);
  const roles = change?.roles || [member.role];
  const permissions = Object.fromEntries(['manage','review','quality','reports','export','finalExport','roles','annotate'].map(key => [key, roles.some(role => ROLE_PERMISSIONS[role]?.includes(key))]));
  if (member.role === 'lead') for (const key of ROLE_PERMISSIONS.lead) permissions[key] = true;
  return { ...member, roles, permissions };
}
module.exports = { ROLE_PERMISSIONS, permissionsFor };
