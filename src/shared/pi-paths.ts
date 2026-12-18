import { homedir } from 'node:os';
import { join } from 'node:path';

/** Pi's own override for its agent folder is PI_CODING_AGENT_DIR. */
export function piExtensionDirectory(): string {
  return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent'), 'extensions', 'memindex');
}
