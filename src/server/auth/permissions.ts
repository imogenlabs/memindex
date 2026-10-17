// SPDX-License-Identifier: Apache-2.0
//
// AMEM-63: the one permission table. Every authenticated server route names
// the action it needs, and the auth guard answers "may this key do it?" from
// here and nowhere else.
//
// A request is allowed only when BOTH hold:
//   - the key's member has a role that the action lists, read live from
//     team_members on every request (a role change or removal applies to the
//     very next request; nothing is cached), and
//   - the key's own scopes include the action's scope class.
// So a key can never do more than its member's role, and a member's key can
// be narrower than the member (a read key held by an owner stays a read key).
//
// Keys only carry memories:read / memories:write, so those are the two scope
// classes: anything that only looks is read-class, anything that changes
// something is write-class.
//
// Decisions recorded here so the table, not a reader's memory, is the rule:
//   - 'viewer' is the stored value of the role the product calls "read-only".
//   - Members may delete a single memory (part of writing memory); purging a
//     whole project's memory is admin and up.
//   - Creating and revoking keys is admin and up (AC4: admins manage keys).
//     Every member gets their first key when they accept their invite.
//   - Managing members and keys needs a team-wide key: a key limited to one
//     project cannot manage the team.
//   - billing.manage and team.delete are owner-only and have no route yet
//     (billing is AMEM-62); they are here so the rule exists before the route.

export const TEAM_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type TeamRole = typeof TEAM_ROLES[number];

export const READ_SCOPE = 'memories:read';
export const WRITE_SCOPE = 'memories:write';

export interface PermissionRule {
  scope: typeof READ_SCOPE | typeof WRITE_SCOPE;
  roles: readonly TeamRole[];
  /** A project-limited key is refused even when the role allows it. */
  teamKeyOnly?: boolean;
}

const EVERYONE: readonly TeamRole[] = ['owner', 'admin', 'member', 'viewer'];
const WRITERS: readonly TeamRole[] = ['owner', 'admin', 'member'];
const ADMINS: readonly TeamRole[] = ['owner', 'admin'];
const OWNERS: readonly TeamRole[] = ['owner'];

export const PERMISSIONS = {
  'memory.read': { scope: READ_SCOPE, roles: EVERYONE },
  // AMEM-70: download everything the key may read. Anyone who can read
  // memory can take it out; a project-limited key exports only its project.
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

/** Higher number = more power. Used for "you may only grant or touch roles up to your own". */
export function roleRank(role: TeamRole): number {
  return TEAM_ROLES.length - TEAM_ROLES.indexOf(role);
}

export function roleAllows(role: TeamRole | null | undefined, action: PermissionAction): boolean {
  if (!isTeamRole(role)) return false;
  return (PERMISSIONS[action].roles as readonly TeamRole[]).includes(role);
}

export function scopesAllow(scopes: readonly string[], action: PermissionAction): boolean {
  return scopes.includes('*') || scopes.includes(PERMISSIONS[action].scope);
}

export type PermissionDenial = 'scope' | 'role' | 'team-key-only' | null;

/** Why a key may not do `action`, or null when it may. */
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
