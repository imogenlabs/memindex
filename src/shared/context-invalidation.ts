export type ContextInvalidationScope = { projects: string[] } | 'all';

export type ContextInvalidationKind = 'additive' | 'removal';

export interface ContextInvalidation {
  scope: ContextInvalidationScope;
  reason: string;
  kind: ContextInvalidationKind;
}

type ContextInvalidationListener = (invalidation: ContextInvalidation) => void;

const listeners = new Set<ContextInvalidationListener>();

export function onContextInvalidation(listener: ContextInvalidationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitContextInvalidation(
  scope: ContextInvalidationScope,
  reason: string,
  kind: ContextInvalidationKind = 'additive',
): void {
  for (const listener of listeners) {
    listener({ scope, reason, kind });
  }
}

let userSettingsSaveCount = 0;

export function noteUserSettingsSaved(): void {
  userSettingsSaveCount++;
}

export function currentUserSettingsSaveCount(): number {
  return userSettingsSaveCount;
}
