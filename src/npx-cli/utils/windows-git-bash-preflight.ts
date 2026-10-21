import { existsSync } from 'fs';
import { win32 } from 'path';
import { lookupWindowsCommandCandidates } from '../../shared/spawn.js';

export const STANDARD_GIT_BASH_PATHS = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
];

export const GIT_BASH_REMEDIATION =
  'Git Bash not found. memindex hooks require bash, and Claude Code resolves it via Git for ' +
  'Windows on Windows. Install Git for Windows (https://git-scm.com/download/win), or if bash is ' +
  'installed somewhere non-standard, set CLAUDE_CODE_GIT_BASH_PATH to the full path of bash.exe.';

export interface GitBashProbe {
  fileExists: (path: string) => boolean;
  lookupGitCandidates: () => string[];
}

const defaultProbe: GitBashProbe = {
  fileExists: existsSync,
  lookupGitCandidates: () => lookupWindowsCommandCandidates('git'),
};

export interface GitBashPreflightResult {
  ok: boolean;
  resolvedPath?: string;
  detail: string;
}

export function checkWindowsGitBash(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  probe: GitBashProbe = defaultProbe,
): GitBashPreflightResult {
  if (platform !== 'win32') {
    return { ok: true, detail: 'not applicable (non-Windows)' };
  }

  const override = env.CLAUDE_CODE_GIT_BASH_PATH;
  if (override && probe.fileExists(override)) {
    return { ok: true, resolvedPath: override, detail: `CLAUDE_CODE_GIT_BASH_PATH=${override}` };
  }

  for (const candidate of STANDARD_GIT_BASH_PATHS) {
    if (probe.fileExists(candidate)) {
      return { ok: true, resolvedPath: candidate, detail: candidate };
    }
  }

  for (const gitOnPath of probe.lookupGitCandidates()) {
    const candidate = win32.join(gitOnPath, '..', '..', 'bin', 'bash.exe');
    if (probe.fileExists(candidate)) {
      return { ok: true, resolvedPath: candidate, detail: candidate };
    }
  }

  return { ok: false, detail: GIT_BASH_REMEDIATION };
}
