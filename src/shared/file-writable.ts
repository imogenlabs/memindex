// SPDX-License-Identifier: Apache-2.0
import { accessSync, constants as fsConstants, existsSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Whether update may write `file`: it writes a new file beside the real file and renames it over it,
 * so the real file's folder must be writable, and a file the owner marked read-only is left alone.
 */
export function fileIsWritable(file: string): boolean {
  try {
    const real = existsSync(file) ? realpathSync(file) : file;
    accessSync(dirname(real), fsConstants.W_OK);
    if (existsSync(real)) accessSync(real, fsConstants.W_OK);
    return true;
  } catch { return false; }
}
