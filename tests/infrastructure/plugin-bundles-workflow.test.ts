import { describe, it, expect } from 'bun:test';
import { Glob, YAML } from 'bun';
import { execFileSync, spawnSync } from 'child_process';
import path from 'path';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { removeTree } from '../../src/shared/safe-remove.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function run(script: string, args: string[]) {
  return spawnSync('node', [path.join('scripts', script), ...args], { cwd: projectRoot, encoding: 'utf-8' });
}

describe('Built plugin files have one writer', () => {
  it('the bundle guard tells built files from sources', () => {
    const result = run('plugin-bundles.cjs', ['--self-test']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('every built path the guard names exists after the build', () => {
    const named = run('plugin-bundles.cjs', ['paths']).stdout.split('\n').filter(Boolean);
    // A new build target is first committed by the bundles workflow after merge.
    const missing = named.filter(spec => !existsSync(path.join(projectRoot, spec)));
    expect(missing).toEqual([]);
  });

  it('the changelog fragment assembler behaves', () => {
    const result = run('changelog-fragments.cjs', ['--self-test']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('every changelog fragment waiting for a release is well formed', () => {
    const result = run('changelog-fragments.cjs', ['check']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

type PushFilter = { branches: string[]; paths?: string[]; 'paths-ignore'?: string[] };
const workflow = YAML.parse(readFileSync(path.join(projectRoot, '.github/workflows/plugin-bundles.yml'), 'utf8')) as {
  on: { push: PushFilter };
  jobs: { rebuild: { steps: { name?: string; run?: string }[] } };
};

// Evaluate the workflow's push filters so the reproduction includes whether a successor run exists.
function schedulesMainPush(files: string[]): boolean {
  const push = workflow.on.push;
  return push.branches.some(pattern => new Glob(pattern).match('main'))
    && (!push.paths || files.some(file => push.paths!.some(pattern => new Glob(pattern).match(file))))
    && !files.every(file => push['paths-ignore']?.some(pattern => new Glob(pattern).match(file)));
}

function withBundleRepository(check: (repo: {
  pushFile: (file: string, contents: string) => string;
  checkout: () => string;
  publish: (checkout: string) => void;
  git: (...args: string[]) => string;
}) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'plugin-bundles-race-'));
  const origin = path.join(root, 'origin.git');
  const author = path.join(root, 'author');
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Bundle test', GIT_AUTHOR_EMAIL: 'bundles@example.com',
    GIT_COMMITTER_NAME: 'Bundle test', GIT_COMMITTER_EMAIL: 'bundles@example.com',
  };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file: string, contents: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  let runs = 0;
  try {
    git(root, 'init', '-q', '--bare', '--initial-branch=main', origin);
    git(root, 'clone', '-q', origin, author);
    write(path.join(author, 'scripts/plugin-bundles.cjs'), readFileSync(path.join(projectRoot, 'scripts/plugin-bundles.cjs'), 'utf8'));
    for (const spec of run('plugin-bundles.cjs', ['paths']).stdout.trim().split('\n')) {
      const file = ['plugin/sqlite', 'plugin/ui'].includes(spec) ? `${spec}/fixture.js` : spec;
      write(path.join(author, file), 'initial bundle\n');
    }
    write(path.join(author, 'source.js'), 'initial bundle\n');
    git(author, 'add', '.');
    git(author, 'commit', '-qm', 'Initial source and bundles');
    git(author, 'push', '-q', 'origin', 'main');
    check({
      git: (...args) => git(origin, ...args),
      pushFile(file, contents) {
        write(path.join(author, file), contents);
        git(author, 'add', '--', file);
        git(author, 'commit', '-qm', `Update ${file}`);
        git(author, 'push', '-q', 'origin', 'main');
        return git(author, 'rev-parse', 'HEAD');
      },
      checkout() {
        const checkout = path.join(root, `run-${++runs}`);
        git(root, 'clone', '-q', origin, checkout);
        // A deterministic stand-in for compilation; publishing uses the actual workflow shell.
        copyFileSync(path.join(checkout, 'source.js'), path.join(checkout, 'plugin/scripts/worker-service.cjs'));
        return checkout;
      },
      publish(checkout) {
        const step = workflow.jobs.rebuild.steps.find(step => step.name === 'Commit the bundles, if they changed');
        if (!step?.run) throw new Error('Missing bundle commit step');
        // macOS ships Bash 3; supply only the mapfile invocation this Linux workflow needs.
        // Linux runners use their native builtin. All Git operations run unchanged on both.
        const compatibility = `
          if ! type mapfile >/dev/null 2>&1; then
            mapfile() {
              [[ "$*" == "-t built" ]] || return 2
              built=()
              while IFS= read -r line; do built+=("$line"); done
            }
          fi
        `;
        const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', compatibility + step.run], {
          cwd: checkout, encoding: 'utf8', env: { ...env, BRANCH: 'main', GITHUB_SHA: git(checkout, 'rev-parse', 'HEAD') },
        });
        if (result.status !== 0) throw new Error(`Bundle publication failed: ${result.stdout}\n${result.stderr}`, { cause: result.error });
      },
    });
  } finally {
    removeTree(root, tmpdir());
  }
}

describe('Plugin bundle reconciliation', () => {
  it('publishes bundles after a code push', () => {
    withBundleRepository(repo => {
      const code = repo.pushFile('source.js', 'updated code\n');
      if (schedulesMainPush(['source.js'])) repo.publish(repo.checkout());
      expect(repo.git('show', 'main:plugin/scripts/worker-service.cjs')).toBe('updated code');
      expect(repo.git('rev-parse', 'main^')).toBe(code);
    });
  });

  it.each(['README.md', 'docs/ci.md'])('reconciles bundles when %s is pushed during a code build', doc => {
    withBundleRepository(repo => {
      repo.pushFile('source.js', 'updated code\n');
      expect(schedulesMainPush(['source.js'])).toBe(true);
      const olderBuild = repo.checkout();
      const docs = repo.pushFile(doc, 'updated documentation\n');
      repo.publish(olderBuild);
      // The older build must never overwrite the intervening push.
      expect(repo.git('rev-parse', 'main')).toBe(docs);
      if (schedulesMainPush([doc])) repo.publish(repo.checkout());
      expect(repo.git('show', 'main:plugin/scripts/worker-service.cjs')).toBe('updated code');
      expect(repo.git('show', `main:${doc}`)).toBe('updated documentation');
      expect(repo.git('rev-parse', 'main^')).toBe(docs);
    });
  });

  it('does not create a commit when bundles already match', () => {
    withBundleRepository(repo => {
      const before = repo.git('rev-parse', 'main');
      repo.publish(repo.checkout());
      expect(repo.git('rev-parse', 'main')).toBe(before);
    });
  });
});
