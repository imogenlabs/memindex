import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, parse, resolve, sep } from 'node:path';

function expandLeadingTilde(filePath: string): string {
  if (filePath === '~') return homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return join(homedir(), filePath.slice(2));
  }
  return filePath;
}

export async function resolveWithinWorkspace(
  filePath: string,
  workspaceCwd: string = process.cwd(),
): Promise<string> {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new Error('file_path is required');
  }

  const root = await realpath(resolve(workspaceCwd));
  // A workspace at the filesystem root (/ or C:\) is no project: a stdio MCP
  // server whose client launched it from / and sent no roots ends up here.
  // Accepting it would let these tools read every file on the disk (#3861).
  if (root === parse(root).root) {
    throw new Error(
      `MCP file tools are off because this MCP server's workspace is the filesystem root (${root}). ` +
      'Start the MCP client from a project directory, or have it send MCP roots (or the X-Memindex-Cwd header over HTTP).',
    );
  }
  const lexicallyResolved = resolve(root, expandLeadingTilde(filePath));
  let resolved: string;
  try {
    resolved = await realpath(lexicallyResolved);
  } catch {
    resolved = lexicallyResolved;
  }

  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw new Error(
      `Access denied: "${filePath}" resolves outside the workspace (${root}). ` +
      'MCP file tools can only read files within the current project.',
    );
  }

  return resolved;
}
