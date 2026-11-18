import { authenticatedViewerUrl, verifiedViewerLink } from '../../shared/worker-auth.js';
import { workerRestartUrl } from '../../shared/observer-health.js';
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import {
  executeWithWorkerFallback,
  isWorkerFallback,
  getWorkerPort,
  getViewerBaseUrl,
  getViewerSshTunnelHint,
} from '../../shared/worker-utils.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { projectsQueryString } from '../../shared/project-list.js';
import { getProjectContext } from '../../utils/project-name.js';

export const userMessageHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const cwd = input.cwd ?? process.cwd();
    if (!shouldTrackProject(cwd)) {
      return { exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const port = getWorkerPort();
    const context = getProjectContext(cwd);
    const projectsQuery = projectsQueryString(context.allProjects);
    const colorsParam = input.platform === 'claude-code' ? '&colors=true' : '';
    const platformSourceParam = input.platform
      ? `&platformSource=${encodeURIComponent(normalizePlatformSource(input.platform))}`
      : '';

    const result = await executeWithWorkerFallback<string>(
      `/api/context/inject?${projectsQuery}${colorsParam}${platformSourceParam}`,
      'GET',
    );

    if (isWorkerFallback(result)) {
      return { exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const output = typeof result === 'string' ? result : '';
    const tunnelHint = getViewerSshTunnelHint(port);
    const viewerLink = await verifiedViewerLink(getViewerBaseUrl(port));
    const restartLink = authenticatedViewerUrl(workerRestartUrl());
    const bannerText =
      "\n\n" + String.fromCodePoint(0x1F4DD) + " MemIndex Context Loaded\n\n" +
      output.replace(workerRestartUrl(), restartLink) +
      "\n\n" + String.fromCodePoint(0x1F4A1) + " Wrap any message with <private> ... </private> to prevent storing sensitive information.\n" +
      "\n" + String.fromCodePoint(0x1F4AC) + " Community https://discord.gg/QPnuBhjDsp" +
      `\n` + String.fromCodePoint(0x1F4FA) + ` Watch live in browser ${viewerLink}\n` +
      (tunnelHint ? `   ${tunnelHint}\n` : '');

    return { exitCode: HOOK_EXIT_CODES.SUCCESS, systemMessage: bannerText };
  },
};
