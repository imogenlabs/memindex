import { Schema as Settings } from './vendor/sdk.mjs';
import type { Context as Host } from './sdk-contract.js';
import { WorkerClient as Memory } from './worker.js';
import { applyMemoryHooks as attachEvents } from './hooks.js';
import { applyMemoryTools as registerTools } from './tools.js';
import { memSearchSkill as recallGuide } from './skill.js';
import { resolveHarnessWorkerUrl as localAddress } from '../harness-worker.js';

export const name = 'memindex';
export const inject = ['tools', 'skills'];

export type Config = Partial<{
  project: string;
  platformSource: string;
  baseUrl: string;
  timeoutMs: number;
  dedupe: boolean;
  injectContext: boolean;
  ingest: boolean;
  summarize: boolean;
  toolFilter: { names?: string[] };
}>;

const observedTools = ['read', 'write', 'edit', 'bash'];

export const Config: Settings<Config> = Settings.object({
  project: Settings.string().default(''),
  platformSource: Settings.string().default(''),
  baseUrl: Settings.string().default(''),
  timeoutMs: Settings.number().default(30000),
  dedupe: Settings.boolean().default(true),
  injectContext: Settings.boolean().default(true),
  ingest: Settings.boolean().default(false),
  summarize: Settings.boolean().default(false),
  toolFilter: Settings.object({ names: Settings.array(Settings.string()).default(observedTools) })
    .default({ names: observedTools }),
});

export function apply(host: Host, options: Config = {}): void {
  const timeoutMs = options.timeoutMs ?? 30000;
  if (!(Number.isSafeInteger(timeoutMs) && timeoutMs > 0)) {
    throw new Error('MemIndex timeoutMs must be a positive whole number.');
  }
  const fallback = localAddress();
  const address = options.baseUrl || process.env.DSH_MEM_BASE_URL || fallback;
  const endpoint = address.replace(/\/+$/, '');
  const memory = new Memory({ baseUrl: endpoint, timeoutMs, dedupe: options.dedupe ?? true });
  host.skills.register(recallGuide);
  registerTools(host, memory, { timeoutMs });
  attachEvents(host, memory, {
    injectContext: options.injectContext ?? true,
    ingest: options.ingest ?? false,
    summarize: options.summarize ?? false,
    project: options.project ?? '',
    platformSource: options.platformSource ?? '',
    startLocalWorker: endpoint === fallback.replace(/\/+$/, ''),
    toolFilter: { names: options.toolFilter?.names ?? [...observedTools] },
  });
}
