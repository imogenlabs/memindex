import { existsSync } from 'fs';
import { join } from 'path';
import { getSupervisor } from '../../supervisor/index.js';
import { logger } from '../../utils/logger.js';
import {
  ensureTreeSitterCliBinary,
  isTreeSitterCliBinaryUsable,
} from '../smart-file-read/tree-sitter-cli-provision.js';
import { pinnedTreeSitterExecutableSha256 } from '../smart-file-read/tree-sitter-cli-checksums.js';

const TREE_SITTER_CLI_INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

export type TreeSitterCliProvisioningOutcome = 'no-package' | 'already-usable' | 'provisioned';

export async function provisionTreeSitterCliForPluginRoot(
  pluginRoot: string,
  pinnedSha256ForVersion: (version: string) => string | undefined = pinnedTreeSitterExecutableSha256,
): Promise<TreeSitterCliProvisioningOutcome> {
  if (!existsSync(join(pluginRoot, 'node_modules', 'tree-sitter-cli', 'install.js'))) return 'no-package';
  if (await isTreeSitterCliBinaryUsable(pluginRoot)) return 'already-usable';
  getSupervisor().assertCanSpawn('tree-sitter cli install');
  logger.info('SYSTEM', 'Downloading the tree-sitter CLI for smart_search, smart_outline and smart_unfold', { pluginRoot });
  await ensureTreeSitterCliBinary(pluginRoot, TREE_SITTER_CLI_INSTALL_TIMEOUT_MS, pinnedSha256ForVersion);
  logger.info('SYSTEM', 'tree-sitter CLI provisioned', { pluginRoot });
  return 'provisioned';
}
