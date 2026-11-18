import type { SessionStore } from '../../src/services/sqlite/SessionStore.js';

/** Pin fixture time without expanding the production prompt writer's API. */
export function savePromptAt(
  store: SessionStore, contentSessionId: string, promptNumber: number, text: string,
  sessionDbId: number | undefined, nativePromptId: string | undefined,
  nativePromptHash: string | undefined, epoch: number,
): number {
  const id = store.saveUserPrompt(contentSessionId, promptNumber, text, sessionDbId, nativePromptId, nativePromptHash);
  store.db.prepare('UPDATE user_prompts SET created_at = ?, created_at_epoch = ? WHERE id = ?')
    .run(new Date(epoch).toISOString(), epoch, id);
  return id;
}
