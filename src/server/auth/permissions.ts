export const TEAM_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type TeamRole = typeof TEAM_ROLES[number];

export const READ_SCOPE = 'memories:read';
export const WRITE_SCOPE = 'memories:write';

export interface PermissionRule {
  scope: typeof READ_SCOPE | typeof WRITE_SCOPE;
  roles: readonly TeamRole[];
  teamKeyOnly?: boolean;
}

const EVERYONE: readonly TeamRole[] = ['owner', 'admin', 'member', 'viewer'];
const WRITERS: readonly TeamRole[] = ['owner', 'admin', 'member'];
const ADMINS: readonly TeamRole[] = ['owner', 'admin'];
const OWNERS: readonly TeamRole[] = ['owner'];

export const PERMISSIONS = {
  'memory.read': { scope: READ_SCOPE, roles: EVERYONE },
  'memory.export': { scope: READ_SCOPE, roles: EVERYONE },
  'usage.read': { scope: READ_SCOPE, roles: EVERYONE },
  'memory.write': { scope: WRITE_SCOPE, roles: WRITERS },
  'memory.delete': { scope: WRITE_SCOPE, roles: WRITERS },
  'project.purge': { scope: WRITE_SCOPE, roles: ADMINS },
  'key.create': { scope: WRITE_SCOPE, roles: ADMINS },
  'key.read': { scope: READ_SCOPE, roles: ADMINS, teamKeyOnly: true },
  'key.revoke': { scope: WRITE_SCOPE, roles: ADMINS, teamKeyOnly: true },
  'member.read': { scope: READ_SCOPE, roles: ADMINS, teamKeyOnly: true },
  'member.manage': { scope: WRITE_SCOPE, roles: ADMINS, teamKeyOnly: true },
  'billing.manage': { scope: WRITE_SCOPE, roles: OWNERS, teamKeyOnly: true },
  'team.delete': { scope: WRITE_SCOPE, roles: OWNERS, teamKeyOnly: true },
} as const satisfies Record<string, PermissionRule>;

export type PermissionAction = keyof typeof PERMISSIONS;

export function isTeamRole(value: unknown): value is TeamRole {
  return typeof value === 'string' && (TEAM_ROLES as readonly string[]).includes(value);
}

export function roleRank(role: TeamRole): number {
  return TEAM_ROLES.length - TEAM_ROLES.indexOf(role);
}

export function roleAllows(role: TeamRole | null | undefined, action: PermissionAction): boolean {
  if (!isTeamRole(role)) return false;
  return (PERMISSIONS[action].roles as readonly TeamRole[]).includes(role);
}

export function scopesAllow(scopes: readonly string[], action: PermissionAction): boolean {
  return scopes.includes('*')
    || (scopes.includes(PERMISSIONS[action].scope)
      && (action !== 'key.create' || scopes.includes(READ_SCOPE)));
}

export type PermissionDenial = 'scope' | 'role' | 'team-key-only' | null;

export function checkPermission(input: {
  role: TeamRole | null | undefined;
  scopes: readonly string[];
  projectId: string | null;
  action: PermissionAction;
}): PermissionDenial {
  const rule: PermissionRule = PERMISSIONS[input.action];
  if (!scopesAllow(input.scopes, input.action)) return 'scope';
  if (!roleAllows(input.role, input.action)) return 'role';
  if (rule.teamKeyOnly && input.projectId) return 'team-key-only';
  return null;
}
