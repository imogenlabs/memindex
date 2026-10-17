import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { OLD_PLUGIN_DB_FILENAME } from '../../services/import/old-plugin-location.js';

/**
 * At the end of an install, offer once to bring in the memory of the plugin
 * used before, when its data folder is on this machine (AMEM-69). "Once" is
 * remembered in MemIndex's data folder whatever the answer, so a later install
 * or update does not ask again; `memindex import` stays available any time.
 * Every path comes in from the caller so tests never look at a real home folder.
 */

export type ExistingMemoryOfferOutcome = 'not-found' | 'already-offered' | 'hinted' | 'accepted' | 'declined';

export interface ExistingMemoryOfferOptions {
  /** The old plugin's data folder, normally `~/.claude-mem` in the home folder. */
  oldDataDir: string;
  /** MemIndex's data folder, where the "already offered" note is kept. */
  memindexDataDir: string;
  interactive: boolean;
  /** Ask a yes/no question; anything but true counts as no. */
  confirm: (message: string) => Promise<unknown>;
  /** Run `memindex import`; true when it finished. */
  runImport: () => boolean;
  say: (message: string) => void;
}

export const IMPORT_COMMAND = 'npx memindex import';

export function existingMemoryOfferStatePath(memindexDataDir: string): string {
  return join(memindexDataDir, 'state', 'existing-memory-import-offer.json');
}

function rememberOffer(statePath: string, answer: string): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify({ offeredAt: new Date().toISOString(), answer }, null, 2)}\n`);
}

export async function offerExistingMemoryImport(options: ExistingMemoryOfferOptions): Promise<ExistingMemoryOfferOutcome> {
  if (resolve(options.oldDataDir) === resolve(options.memindexDataDir)) return 'not-found';
  if (!existsSync(join(options.oldDataDir, OLD_PLUGIN_DB_FILENAME))) return 'not-found';
  const statePath = existingMemoryOfferStatePath(options.memindexDataDir);
  if (existsSync(statePath)) return 'already-offered';

  if (!options.interactive) {
    rememberOffer(statePath, 'hinted');
    options.say(`Found your existing memory from the memory plugin you used before. Bring it into MemIndex with: ${IMPORT_COMMAND}`);
    return 'hinted';
  }

  const answer = await options.confirm('Found your existing memory from the memory plugin you used before. Bring it into MemIndex now?');
  if (answer !== true) {
    rememberOffer(statePath, 'declined');
    options.say(`No problem. You can bring it in any time with: ${IMPORT_COMMAND}`);
    return 'declined';
  }
  rememberOffer(statePath, 'accepted');
  if (!options.runImport()) {
    options.say(`The import did not finish. Run it again any time with: ${IMPORT_COMMAND}`);
  }
  return 'accepted';
}
