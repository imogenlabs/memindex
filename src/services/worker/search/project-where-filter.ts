import type { SessionStore } from '../../sqlite/SessionStore.js';
import { scopedProjects } from '../../sqlite/project-read-keys.js';

export function projectReadKeysFor(
  sessionStore: Pick<SessionStore, 'getProjectReadKeys'>,
  project: unknown,
  projects: unknown
): string[] {
  const listed = typeof projects === 'string'
    ? projects.split(',')
    : Array.isArray(projects) ? projects.filter((entry): entry is string => typeof entry === 'string') : [];
  const requested = scopedProjects({ projects: [...(typeof project === 'string' ? [project] : []), ...listed] });
  return requested.length > 0 ? sessionStore.getProjectReadKeys(requested) : [];
}

export function buildProjectWhereFilter(readKeys: string[]): Record<string, unknown> {
  const match = readKeys.length === 1 ? readKeys[0] : { $in: readKeys };
  return {
    $or: [
      { project: match },
      { merged_into_project: match }
    ]
  };
}
