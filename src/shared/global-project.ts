/** Notes saved under this project name are recalled at the start of every session. */
export const GLOBAL_PROJECT = 'global';

/** Share of the injected observation slots global notes may take (a quarter). */
export const GLOBAL_NOTES_SHARE = 0.25;

export function globalNotesCap(totalObservationCount: number): number {
  if (totalObservationCount < 2) return 0;
  return Math.max(1, Math.floor(totalObservationCount * GLOBAL_NOTES_SHARE));
}
