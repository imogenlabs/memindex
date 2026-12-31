import { describe, expect, it } from 'bun:test';
import { checkLatestRelease, describeReleaseCheck } from '../../src/npx-cli/commands/release-check.js';

const answer = (version: string) => async () => version;

describe('npx memindex status release check', () => {
  it('says the computer is behind, with the update command, when a newer release is out', async () => {
    const check = await checkLatestRelease('1.8.2', answer('1.8.10'));
    expect(check).toEqual({ state: 'behind', installed: '1.8.2', latest: '1.8.10' });
    expect(describeReleaseCheck(check)).toBe('MemIndex 1.8.10 is out; this computer has 1.8.2. Update with: npx memindex@latest update');
  });

  it('compares versions by number, not as text', async () => {
    expect((await checkLatestRelease('1.8.9', answer('1.8.10'))).state).toBe('behind');
    expect((await checkLatestRelease('1.10.0', answer('1.9.9'))).state).toBe('current');
    expect((await checkLatestRelease('1.8.10-beta.1', answer('1.8.10'))).state).toBe('behind');
  });

  it('prints nothing when the computer has the latest release, or a newer one', async () => {
    expect(describeReleaseCheck(await checkLatestRelease('1.8.10', answer('1.8.10')))).toBeNull();
    expect(describeReleaseCheck(await checkLatestRelease('1.9.0', answer('1.8.10')))).toBeNull();
  });

  it('reports a failed lookup as could not check, never as up to date or behind', async () => {
    const check = await checkLatestRelease('1.8.10', async () => { throw new Error('offline'); });
    expect(check.state).toBe('unknown');
    expect(describeReleaseCheck(check)).toBe('Could not check for a newer MemIndex release.');
    expect((await checkLatestRelease('1.8.10', answer('not-a-version'))).state).toBe('unknown');
  });

  it('rejects versions with trailing junk as unknown', async () => {
    expect((await checkLatestRelease('1.8.9junk', answer('1.8.10'))).state).toBe('unknown');
    expect((await checkLatestRelease('1.8.9', answer('1.8.10junk'))).state).toBe('unknown');
  });

  it('gives up within its time limit when the registry does not answer', async () => {
    const started = Date.now();
    const check = await checkLatestRelease('1.8.10', () => new Promise<string>(() => {}), 200);
    expect(check.state).toBe('unknown');
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
