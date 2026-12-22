import { checkTreeSitterCliLoadable, resolveTreeSitterBinPathFor, TREE_SITTER_CLI_PATH_WORKAROUND } from '../../services/smart-file-read/tree-sitter-bin-path.js';
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, join } from 'path';
import { styleText } from 'node:util';
import { IS_WINDOWS, marketplaceDirectory, readPluginVersion } from '../utils/paths.js';
import { formatHostForUrl, getWorkerHost, getWorkerPort, resolvePluginRoot, type PluginRootResolution } from '../../shared/worker-utils.js';
import { readWorkerSecret, verifiedWorkerAuth, verifyWorkerIdentity } from '../../shared/worker-auth.js';
import { getBunVersion, getUvVersion, isInstallCurrent } from '../install/setup-runtime.js';
import { treeSitterCliBinaryPath } from '../../services/smart-file-read/tree-sitter-cli-provision.js';
import { USER_SETTINGS_PATH, resolveDataDir } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { usesBuiltInVectorSearch } from '../../services/sync/native-vector/backend.js';
import { windowsPortFallbackNotice, isTemporaryDataDir, matchWorkerDataDir } from '../../shared/worker-isolation.js';
import { paths } from '../../shared/paths.js';
import { findOrphanedChromaRoots, readProcessTablePosix } from '../../supervisor/orphan-chroma-sweep.js';
import { isPidAlive } from '../../supervisor/process-registry.js';
import { checkWindowsGitBash } from '../utils/windows-git-bash-preflight.js';
import type { DependencyStatus } from '../../shared/dependency-health.js';
import { gatherNoteWriterFacts, isWritableDirectory, judgeGrokBot, judgeNoteWriter, judgeQuotaFallback, judgeWorkerDependencies } from './doctor-note-writer.js';
import { checkCodexHookTrust } from '../../services/integrations/CodexHookTrust.js';
import { codexHookTrustCheck } from './codex.js';
import { findLegacyMemIndexAlias, type LegacyMemIndexAliasFile } from './uninstall.js';
import { builtInSearchCheck, readMeaningSearchStatus, runningMeaningSearchCheck, type WorkerMeaningSearchStatus } from './doctor-search.js';
import { detectInstalledIDEs } from './ide-detection.js';
import { commandExists } from '../../services/integrations/CodexCliInstaller.js';
import { inspectGrokBot } from '../../services/integrations/GrokBotInstaller.js';
import { detectIntegrationsNeedingRepair, findOutOfDateTools, shortPath, type ManualFix } from '../install/set-up-integrations.js';

type CheckStatus = 'ok' | 'warn' | 'fail';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
  required: boolean;
}

interface ChromaCrashState {
  count: number;
  lastExit: {
    timestamp: string;
    code: number | null;
    signal: string | null;
  } | null;
  chromaMcpVersion: string;
  dependencyOverrides: string[];
  prewarm?: {
    consecutiveFailures: number;
    state: 'ok' | 'paused' | 'stopped';
  };
  collectionDrop?: {
    collection: string;
    droppedAt: string;
    documentCount: number | null;
    error: string;
  } | null;
}

function probeVersion(bin: 'bun' | 'uv'): string | null {
  try {
    return bin === 'bun' ? getBunVersion() : getUvVersion();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn(`[doctor] Failed to probe \`${bin} --version\`:`, err);
    return null;
  }
}

function currentCommandVersion(): string | null {
  try {
    return readPluginVersion();
  } catch {
    return null;
  }
}

export async function probeWorkerHealth(workerHost: string, workerPort: string, expectedDataDir: string, commandVersion: string | null = currentCommandVersion()): Promise<{
  status: CheckStatus;
  detail: string;
  workerUrl: string;
  reachable: boolean;
  foreign: boolean;
  dependencies: DependencyStatus[] | null;
  meaningSearch: WorkerMeaningSearchStatus | null;
}> {
  const workerUrl = `http://${formatHostForUrl(workerHost)}:${workerPort}`;
  let res: Response;
  try {
    res = await fetch(`${workerUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
  } catch {
    return {
      status: 'fail', detail: `no response at ${workerUrl} — start with \`npx memindex start\``,
      workerUrl, reachable: false, foreign: false, dependencies: null, meaningSearch: null,
    };
  }
  if (!res.ok) {
    return { status: 'warn', detail: `reachable but unhealthy (HTTP ${res.status}) at ${workerUrl}`, workerUrl, reachable: true, foreign: false, dependencies: null, meaningSearch: null };
  }
  const body = await res.json().catch(() => null) as { dataDir?: unknown; pid?: unknown; version?: unknown; dependencies?: { statuses?: unknown }; meaningSearch?: unknown } | null;
  if (matchWorkerDataDir(body?.dataDir, expectedDataDir) === 'foreign') {
    const dataDir = String(body?.dataDir);
    const pid = String(body?.pid ?? 'unknown');
    const remedy = isTemporaryDataDir(dataDir)
      ? 'run `npx memindex restart` to replace it'
      : `if that is your data folder, set MEMINDEX_DATA_DIR=${dataDir} here; otherwise stop pid ${pid}, then run \`npx memindex restart\``;
    return {
      status: 'fail',
      detail: `foreign worker at ${workerUrl} (pid ${pid}, version ${String(body?.version ?? 'unknown')}) writes to ${dataDir}, not ${expectedDataDir}. `
        + `As with an unreachable worker, observations wait in the hook spool and prompts and context are not delivered; ${remedy}`,
      workerUrl,
      reachable: true,
      foreign: true,
      dependencies: null,
      meaningSearch: null,
    };
  }
  const identity = await workerProvesIdentity(workerUrl, expectedDataDir);
  if (identity === false) {
    // Nothing it reports about itself (pid, version) can be trusted, so none of it is repeated here.
    return {
      status: 'fail',
      detail: `the program answering at ${workerUrl} could not be verified as this install's worker: `
        + `it did not prove it holds the secret in ${expectedDataDir}, so MemIndex sends it nothing. `
        + `If you just updated, run \`npx memindex restart\`. If that does not fix it, another program is using port ${workerPort}: `
        + `stop it, or set MEMINDEX_WORKER_PORT to a free port`,
      workerUrl,
      reachable: true,
      foreign: true,
      dependencies: null,
      meaningSearch: null,
    };
  }
  // Public health omits dependency details. Read them only from the verified listener.
  let reported = body?.dependencies?.statuses;
  let meaningSearch = readMeaningSearchStatus(body?.meaningSearch);
  if (identity === true) {
    try {
      const url = `${workerUrl}/api/health`;
      const response = await fetch(url, await verifiedWorkerAuth(url, {
        signal: AbortSignal.timeout(3000),
      }, { dataDir: expectedDataDir, timeoutMs: 3000 }));
      if (response.ok) {
        const health = await response.json() as { dependencies?: { statuses?: unknown }; meaningSearch?: unknown } | null;
        reported = health?.dependencies?.statuses;
        meaningSearch = readMeaningSearchStatus(health?.meaningSearch);
      }
    } catch {
      // A missing report does not mean the worker failed its health check.
    }
  }
  const dependencies = Array.isArray(reported) ? reported as DependencyStatus[] : null;
  const workerVersion = typeof body?.version === 'string' ? body.version : null;
  if (workerVersion && commandVersion && workerVersion !== commandVersion) {
    return {
      status: 'warn',
      detail: `healthy at ${workerUrl}, but it is v${workerVersion} and this command is v${commandVersion}. Run \`npx memindex restart\`. An agent started before an update can be refused with "needs the install secret" until it is restarted too.`,
      workerUrl,
      reachable: true,
      foreign: false,
      dependencies,
      meaningSearch,
    };
  }
  const portNotice = windowsPortFallbackNotice(Number(workerPort));
  return { status: 'ok', detail: `healthy at ${workerUrl}${portNotice ? `; ${portNotice}` : ''}`, workerUrl, reachable: true, foreign: false, dependencies, meaningSearch };
}

/** null when this data folder has no readable secret yet, so there is nothing to prove against. */
async function workerProvesIdentity(workerUrl: string, dataDir: string): Promise<boolean | null> {
  try {
    readWorkerSecret(dataDir);
  } catch {
    return null;
  }
  return verifyWorkerIdentity(workerUrl, { dataDir, timeoutMs: 3000 }).catch(() => false);
}

function isChromaCrashState(value: unknown): value is ChromaCrashState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<ChromaCrashState>;
  return typeof state.count === 'number' && Number.isInteger(state.count) && state.count >= 0 && Array.isArray(state.dependencyOverrides)
    && typeof state.chromaMcpVersion === 'string'
    && (state.lastExit === null || (typeof state.lastExit === 'object' && state.lastExit !== null
      && typeof state.lastExit.timestamp === 'string'
      && (typeof state.lastExit.code === 'number' || state.lastExit.code === null)
      && (typeof state.lastExit.signal === 'string' || state.lastExit.signal === null)))
    && (state.prewarm === undefined || (typeof state.prewarm === 'object' && state.prewarm !== null
      && typeof state.prewarm.consecutiveFailures === 'number'
      && ['ok', 'paused', 'stopped'].includes(state.prewarm.state)))
    && (state.collectionDrop === undefined || state.collectionDrop === null
      || (typeof state.collectionDrop === 'object'
        && typeof state.collectionDrop.collection === 'string'
        && typeof state.collectionDrop.droppedAt === 'string'
        && (typeof state.collectionDrop.documentCount === 'number' || state.collectionDrop.documentCount === null)));
}

function describeChromaExit(lastExit: NonNullable<ChromaCrashState['lastExit']>): string {
  return lastExit.signal ? `signal ${lastExit.signal}` : `exit code ${lastExit.code ?? 'unknown'}`;
}

export async function probeChromaDiagnostics(workerUrl: string): Promise<CheckResult[]> {
  try {
    const url = `${workerUrl}/api/admin/doctor`;
    const response = await fetch(url, await verifiedWorkerAuth(url, {
      signal: AbortSignal.timeout(3000),
    }));
    if (!response.ok) {
      return [];
    }
    const diagnostics = await response.json() as { health?: { chroma?: unknown } };
    const chroma = diagnostics?.health?.chroma;
    return isChromaCrashState(chroma) ? chromaDiagnosticChecks(chroma) : [];
  } catch {
    return [];
  }
}

function chromaDiagnosticChecks(chroma: ChromaCrashState): CheckResult[] {
  const checks: CheckResult[] = [];
  if (chroma.count > 0 && chroma.lastExit) {
    checks.push({
      name: 'Chroma child exits',
      status: 'warn',
      detail: `${chroma.count} unexpected exit(s) since the worker started, last by ${describeChromaExit(chroma.lastExit)} at ${chroma.lastExit.timestamp}; chroma-mcp ${chroma.chromaMcpVersion}; overrides: ${chroma.dependencyOverrides.join(', ')}`,
      required: false,
    });
  }
  if (chroma.prewarm && chroma.prewarm.state !== 'ok') {
    checks.push({
      name: 'Chroma prewarm',
      status: 'warn',
      detail: chroma.prewarm.state === 'stopped'
        ? `stopped after ${chroma.prewarm.consecutiveFailures} consecutive uvx failures — fix uv or free disk space, then run \`npx memindex restart\``
        : `paused after ${chroma.prewarm.consecutiveFailures} consecutive uvx failures; retrying with a growing cooldown`,
      required: false,
    });
  }
  if (chroma.collectionDrop) {
    const drop = chroma.collectionDrop;
    checks.push({
      name: 'Chroma collection',
      status: 'warn',
      detail: `${drop.collection} had a corrupt HNSW segment and was dropped at ${drop.droppedAt} (${drop.documentCount ?? 'unknown'} documents); it is being rebuilt from SQLite, so semantic search results are incomplete until that finishes`,
      required: false,
    });
  }
  return checks;
}

async function probeChromaCensus(): Promise<CheckResult> {
  const name = 'Chroma processes';
  if (IS_WINDOWS) {
    return { name, status: 'ok', detail: 'not checked on Windows', required: false };
  }
  let registered = 0;
  try {
    const registryPath = paths.supervisorRegistry();
    if (existsSync(registryPath)) {
      const raw = JSON.parse(readFileSync(registryPath, 'utf-8')) as { processes?: Record<string, { type?: string }> };
      registered = Object.values(raw.processes ?? {}).filter((p) => p.type === 'chroma').length;
    }
  } catch {
  }
  try {
    const rows = await readProcessTablePosix();
    const { roots, orphans } = findOrphanedChromaRoots(rows, { isAlive: isPidAlive, selfPid: process.pid });
    const detail = `${roots.length} live chroma-mcp tree(s), ${registered} registered, ${orphans.length} orphaned`;
    if (orphans.length > 0) {
      return {
        name,
        status: 'warn',
        detail: `${detail} — orphans are reaped at the next worker start (memindex worker restart)`,
        required: false,
      };
    }
    return { name, status: 'ok', detail, required: false };
  } catch (error) {
    return {
      name,
      status: 'warn',
      detail: `could not read the process table: ${error instanceof Error ? error.message : String(error)}`,
      required: false,
    };
  }
}

const MISSING_DEPENDENCIES_SHOWN = 5;

export function legacyAliasCheck(aliasFiles: LegacyMemIndexAliasFile[]): CheckResult {
  const name = 'Legacy shell alias';
  if (aliasFiles.length === 0) {
    return { name, status: 'ok', detail: 'none', required: false };
  }
  // install strips only single-line definitions: deleting the first line of a
  // multiline one would break the shell rc, so those are removed by hand.
  const strippable = aliasFiles.filter((file) => !file.spansMultipleLines).map((file) => file.filePath);
  const byHand = aliasFiles.filter((file) => file.spansMultipleLines).map((file) => file.filePath);
  const fixes = [
    ...(strippable.length > 0
      ? [`run \`npx memindex install\` to remove it from ${strippable.join(', ')}`]
      : []),
    ...(byHand.length > 0
      ? [`remove it by hand from ${byHand.join(', ')} (it spans multiple lines, so install leaves it alone)`]
      : []),
  ];
  return {
    name,
    status: 'warn',
    detail: `alias memindex= in ${aliasFiles.map((file) => file.filePath).join(', ')} shadows the launcher — ${fixes.join('; ')}, then open a new shell`,
    required: false,
  };
}

/** Names each other agent tool whose MemIndex setup no longer works, and the command that repairs it. */
const EXTRA_LABELS: Record<string, string> = { 'gemini-cli': 'Gemini CLI' };

export function otherToolsCheck(
  outOfDate: string[],
  labels: { id: string; label: string }[],
  codexCommandFound = true,
  manual: ManualFix[] = [],
): CheckResult {
  const name = 'Other agent tools';
  const label = (id: string) => labels.find(ide => ide.id === id)?.label ?? EXTRA_LABELS[id] ?? id;
  const byHand = new Set(manual.map(item => item.id));
  const forUpdate = outOfDate.filter(id => !byHand.has(id));
  if (forUpdate.length === 0 && manual.length === 0) return { name, status: 'ok', detail: 'MemIndex is current in every tool doctor checks', required: false };
  const parts: string[] = [];
  if (forUpdate.length) {
    const names = forUpdate.map(label);
    parts.push(`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} set up for an older copy of MemIndex. Fix: npx memindex@latest update.`);
    if (forUpdate.includes('codex-cli')) {
      parts.push(codexCommandFound
        ? 'If update cannot refresh Codex, run codex plugin add memindex@memindex-local to see why.'
        : 'Codex: run update from a terminal where codex --version works.');
    }
  }
  for (const item of manual) parts.push(`${label(item.id)}: ${item.problem} (${shortPath(item.file)}). ${item.fix}`);
  return { name, status: 'warn', detail: parts.join('\n'), required: false };
}

export function pluginRootCheck(resolution: PluginRootResolution | null): CheckResult {
  const name = 'Plugin installed';
  if (!resolution) {
    return { name, status: 'fail', detail: 'run `npx memindex install`', required: true };
  }
  const where = resolution.version ? `${resolution.root} (v${resolution.version})` : resolution.root;
  const missing = resolution.missingDependencies;
  if (missing.length === 0) {
    return { name, status: 'ok', detail: where, required: true };
  }
  const shown = missing.slice(0, MISSING_DEPENDENCIES_SHOWN).join(', ');
  const more = missing.length > MISSING_DEPENDENCIES_SHOWN ? `, +${missing.length - MISSING_DEPENDENCIES_SHOWN} more` : '';
  return {
    name,
    status: 'fail',
    detail: `${where} — missing ${shown}${more} — run \`npx memindex repair\``,
    required: true,
  };
}

export async function treeSitterCliCheck(pluginRoot: string, searchPath: string = process.env.PATH ?? ''): Promise<CheckResult> {
  const name = 'tree-sitter CLI';
  const packageLocalBinPath = treeSitterCliBinaryPath(pluginRoot);
  const resolvedBinPath = resolveTreeSitterBinPathFor(packageLocalBinPath, searchPath);
  const check = checkTreeSitterCliLoadable(resolvedBinPath, searchPath);
  if (check.loadable) {
    return {
      name,
      status: 'ok',
      detail: isAbsolute(resolvedBinPath) ? resolvedBinPath : `${resolvedBinPath} on PATH`,
      required: false,
    };
  }
  const problem = check.present ? check.reason : `missing at ${packageLocalBinPath} and not on PATH`;
  return {
    name,
    status: 'warn',
    detail: `${problem} — smart_search/smart_outline disabled; run \`npx memindex repair\`, or ${TREE_SITTER_CLI_PATH_WORKAROUND}`,
    required: false,
  };
}

export function marketplaceManifestCheck(marketplaceDir: string): CheckResult {
  const manifestPath = join(marketplaceDir, '.claude-plugin', 'marketplace.json');
  return existsSync(manifestPath)
    ? { name: 'Marketplace manifest', status: 'ok', detail: manifestPath, required: false }
    : {
        name: 'Marketplace manifest',
        status: 'warn',
        detail: 'missing — Claude Code may not find the plugin; run `npx memindex install`',
        required: false,
      };
}

export function snapshotCheck(dataDir: string): CheckResult {
  const name = 'Memory snapshots';
  const file = join(dataDir, 'snapshot-skip.json');
  try {
    const status = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof status?.reason !== 'string' || typeof status?.skippedAt !== 'string') throw new Error('Invalid snapshot status');
    return { name, status: 'warn', detail: `${status.skippedAt}: ${status.reason}`, required: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { name, status: 'ok', detail: 'No low-space skips recorded.', required: false };
    }
    return { name, status: 'warn', detail: `Could not read snapshot status at ${file}.`, required: false };
  }
}

export async function runDoctorCommand(): Promise<number> {
  const checks: CheckResult[] = [];
  const dataDir = resolveDataDir();
  checks.push(snapshotCheck(dataDir));

  const bunVersion = probeVersion('bun');
  checks.push({
    name: 'Bun runtime',
    status: bunVersion ? 'ok' : 'fail',
    detail: bunVersion ? `v${bunVersion.replace(/^v/, '')}` : 'not found on PATH — install: https://bun.sh',
    required: true,
  });

  const builtInSearch = usesBuiltInVectorSearch(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }));
  let uvVersion: string | null = null;
  if (!builtInSearch) {
    uvVersion = probeVersion('uv');
    checks.push({
      name: 'uv (vector search)',
      status: uvVersion ? 'ok' : 'warn',
      detail: uvVersion ? uvVersion : 'not found — vector/semantic search disabled until installed',
      required: false,
    });
  }

  const pluginRoot = resolvePluginRoot();
  const installed = pluginRoot !== null;
  checks.push(pluginRootCheck(pluginRoot));
  checks.push(legacyAliasCheck(findLegacyMemIndexAlias()));
  checks.push(otherToolsCheck(detectIntegrationsNeedingRepair(), detectInstalledIDEs(), commandExists('codex'), findOutOfDateTools().manual));

  if (pluginRoot) checks.push(await treeSitterCliCheck(pluginRoot.root));

  const marketplaceBase = marketplaceDirectory();
  const marketplaceDir = join(marketplaceBase, 'plugin');
  const marketplaceIsActiveRoot = pluginRoot?.root === marketplaceDir;
  const marketplaceNodeModules = join(marketplaceDir, 'node_modules');
  const marketplaceMarker = join(marketplaceDir, '.install-version');
  const depsPresent = existsSync(marketplaceNodeModules);
  const markerPresent = existsSync(marketplaceMarker);
  const marketplaceCurrent = installed && isInstallCurrent(marketplaceDir, readPluginVersion());
  const marketplaceDetail = marketplaceCurrent
    ? 'node_modules and install marker present'
    : !depsPresent
      ? 'node_modules missing — run `npx memindex repair`'
      : !markerPresent
        ? 'node_modules present; no npx install marker (normal for marketplace/dev installs)'
        : 'install marker stale — run `npx memindex repair`';
  const marketplaceStatus: CheckStatus = !installed
    ? 'warn'
    : marketplaceCurrent
      ? 'ok'
      : (depsPresent && !markerPresent) || !marketplaceIsActiveRoot
        ? 'warn'
        : 'fail';
  checks.push({
    name: 'Marketplace runtime',
    status: marketplaceStatus,
    detail: marketplaceDetail,
    required: marketplaceIsActiveRoot,
  });

  checks.push(marketplaceManifestCheck(marketplaceBase));

  const workerHost = getWorkerHost({ readOnly: true });
  let workerPort = 'invalid';
  let portError: string | null = null;
  try { workerPort = String(getWorkerPort({ readOnly: true })); }
  catch (error) { portError = error instanceof Error ? error.message : String(error); }
  let workerStatus: CheckStatus = 'fail';
  let workerDetail = `no response at http://${formatHostForUrl(workerHost)}:${workerPort} — start with \`npx memindex start\``;
  if (portError) workerDetail = portError;
  let workerForeign = false;
  let chromaChecks: CheckResult[] = [];
  let reportedDependencies: DependencyStatus[] | null = null;
  let workerReachable = false;
  let reportedMeaningSearch: WorkerMeaningSearchStatus | null = null;
  try {
    if (portError) throw new Error(portError);
    const worker = await probeWorkerHealth(workerHost, workerPort, dataDir);
    reportedDependencies = worker.dependencies;
    workerReachable = worker.reachable;
    reportedMeaningSearch = worker.meaningSearch;
    workerStatus = worker.status;
    workerDetail = worker.detail;
    workerForeign = worker.foreign;
    if (!worker.foreign) chromaChecks = await probeChromaDiagnostics(worker.workerUrl);
  } catch {
  }
  checks.push({
    name: 'Worker daemon',
    status: workerStatus,
    detail: workerDetail,
    required: workerForeign,
  });
  checks.push(...chromaChecks);
  if (builtInSearch) {
    if (workerReachable && !workerForeign) checks.push(runningMeaningSearchCheck(reportedMeaningSearch));
    else if (!workerReachable && pluginRoot) checks.push(builtInSearchCheck(pluginRoot.root, dataDir));
  }

  const noteWriterFacts = await gatherNoteWriterFacts();
  checks.push(judgeNoteWriter(noteWriterFacts));
  const grokBot = judgeGrokBot(inspectGrokBot());
  if (grokBot) checks.push(grokBot);
  const quotaFallback = judgeQuotaFallback(noteWriterFacts);
  if (quotaFallback) checks.push(quotaFallback);
  checks.push(judgeWorkerDependencies({
    bunVersion,
    uvVersion,
    needsUv: !builtInSearch,
    treeSitterUsable: pluginRoot ? checks.find((c) => c.name === 'tree-sitter CLI')?.status === 'ok' : null,
    dataDir,
    dataDirWritable: isWritableDirectory(dataDir),
    workerReachable,
    reportedByWorker: reportedDependencies,
  }));

  if (IS_WINDOWS) {
    const gitBash = checkWindowsGitBash();
    checks.push({
      name: 'Git Bash (Windows)',
      status: gitBash.ok ? 'ok' : 'fail',
      detail: gitBash.detail,
      required: true,
    });
  }

  const lastErrorPath = join(dataDir, 'last-install-error.json');
  if (existsSync(lastErrorPath)) {
    let detail = `present at ${lastErrorPath}`;
    try {
      const record = JSON.parse(readFileSync(lastErrorPath, 'utf-8'));
      if (record && typeof record === 'object') {
        detail = `${record.categoryId ?? 'error'}: ${record.remediation ?? detail}`;
      }
    } catch {
    }
    checks.push({
      name: 'Last install error',
      status: 'warn',
      detail,
      required: false,
    });
  }

  const icon = (s: CheckStatus): string =>
    s === 'ok' ? styleText('green', '✓') : s === 'warn' ? styleText('yellow', '!') : styleText('red', '✗');

  checks.push(await probeChromaCensus());
  checks.push(codexHookTrustCheck(await checkCodexHookTrust()));

  console.log(styleText('bold', '\nmemindex doctor\n'));
  for (const c of checks) {
    console.log(`  ${icon(c.status)} ${c.name.padEnd(22)} ${styleText('dim', c.detail)}`);
  }

  const hardFailures = checks.filter((c) => c.required && c.status === 'fail');
  console.log('');
  if (hardFailures.length === 0) {
    console.log(styleText('green', 'All required checks passed.'));
    return 0;
  }
  console.log(styleText('red', `${hardFailures.length} required check(s) failed — see remediation above.`));
  return 1;
}
