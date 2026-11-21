import { styleText } from 'node:util';
import { pluginCacheRootDirectory } from '../utils/paths.js';
import {
  DEFAULT_CACHE_RETENTION,
  describePrunedVersion,
  planPluginCachePrune,
  prunePluginCacheSafely,
  resolvePruneProtection,
} from '../utils/prune-cache.js';

const USAGE = 'Usage: npx memindex prune [--dry-run] [--keep <n>]';

interface PruneArgs {
  dryRun: boolean;
  keepCount: number;
}

function parseArgs(argv: string[]): PruneArgs {
  let dryRun = false;
  let keepCount = DEFAULT_CACHE_RETENTION;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--keep') {
      const raw = argv[++i];
      if (raw === undefined || !/^\d+$/.test(raw) || Number.parseInt(raw, 10) < 1) {
        console.error(styleText('red', `Invalid --keep value: ${raw ?? '(missing)'}. Use a whole positive integer.`));
        console.error(USAGE);
        process.exit(1);
      }
      keepCount = Number.parseInt(raw, 10);
    } else {
      console.error(styleText('red', `Unknown argument: ${arg}`));
      console.error(USAGE);
      process.exit(1);
    }
  }

  return { dryRun, keepCount };
}

export async function runPruneCommand(argv: string[] = []): Promise<void> {
  const { dryRun, keepCount } = parseArgs(argv);
  const root = pluginCacheRootDirectory();

  console.log(styleText('bold', '\nmemindex prune\n'));
  console.log(`  ${styleText('dim', 'Cache root:')} ${root}`);
  console.log(`  ${styleText('dim', 'Keeping:')}   newest ${keepCount} usable version(s)`);

  if (dryRun) {
    const { protectedVersions, retainAll } = await resolvePruneProtection();
    if (retainAll) {
      console.log(`  ${styleText('yellow', 'Would remove:')} (none — a worker is running but its version could not be read)`);
      console.log(styleText('dim', '\nDry run — nothing was deleted.'));
      return;
    }
    const plan = planPluginCachePrune(root, keepCount, protectedVersions);
    const { keep, prune } = plan;
    if (protectedVersions.length > 0) {
      console.log(`  ${styleText('dim', 'Protected:')} ${protectedVersions.join(', ')} (live worker / registered install)`);
    }
    console.log(`  ${styleText('dim', 'Keep:')}      ${keep.length > 0 ? keep.join(', ') : '(none)'}`);
    console.log(`  ${styleText('yellow', 'Would remove:')} ${prune.length > 0 ? prune.map(version => describePrunedVersion(version, plan)).join(', ') : '(none)'}`);
    console.log(styleText('dim', '\nDry run — nothing was deleted.'));
    return;
  }

  const result = await prunePluginCacheSafely({ cacheRoot: root, keepCount });
  if (result.retainedForLiveWorker) {
    console.log(styleText('yellow', '\nA worker is running but its version could not be read — retained all versions.'));
    return;
  }
  console.log(`  ${styleText('dim', 'Kept:')}      ${result.kept.length > 0 ? result.kept.join(', ') : '(none)'}`);
  if (result.removed.length > 0) {
    console.log(`  ${styleText('green', 'Removed:')}   ${result.removed.map(version => describePrunedVersion(version, result)).join(', ')}`);
  } else {
    console.log(`  ${styleText('dim', 'Removed:')}   (none)`);
  }
  for (const failure of result.failed) {
    console.log(`  ${styleText('yellow', '!')} Could not remove ${failure.version}: ${failure.reason}`);
  }
  console.log('');
  console.log(styleText('green', `Pruned ${result.removed.length} stale version(s).`));
}
