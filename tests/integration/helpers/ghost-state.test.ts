import { describe, expect, it } from 'bun:test';
import { classifyPostKillState } from './ghost-state.js';

const base = { fixturePid: 100, fixtureAlive: false, portOwners: [] as number[], chainSurvived: true };

describe('classifyPostKillState', () => {
  it('returns ghost when the port is bound only under the dead fixture pid', () => {
    expect(classifyPostKillState({ ...base, portOwners: [100], chainSurvived: true })).toEqual({ kind: 'ghost' });
    expect(classifyPostKillState({ ...base, portOwners: [100], chainSurvived: false })).toEqual({ kind: 'ghost' });
  });

  it('skips only when the port is free AND the sidecar chain survived', () => {
    expect(classifyPostKillState(base)).toEqual({ kind: 'runtime-capability-skip' });
  });

  it('fails if the fixture PID is alive even when its port is free', () => {
    expect(classifyPostKillState({ ...base, fixtureAlive: true })).toEqual({
      kind: 'malformed',
      reason: 'fixture-pid-alive',
    });
  });

  it('fails on a free port when the sidecar chain died with the worker', () => {
    expect(classifyPostKillState({ ...base, portOwners: [], chainSurvived: false })).toEqual({
      kind: 'malformed',
      reason: 'chain-died',
    });
  });

  it('fails when the dead fixture pid shares the port with other owners', () => {
    expect(classifyPostKillState({ ...base, portOwners: [100, 200] })).toEqual({
      kind: 'malformed',
      reason: 'ghost-shared-port',
    });
  });

  it('fails when the port is held only by processes that are not the fixture', () => {
    expect(classifyPostKillState({ ...base, portOwners: [200] })).toEqual({
      kind: 'malformed',
      reason: 'foreign-owner',
    });
    expect(classifyPostKillState({ ...base, portOwners: [200, 300] })).toEqual({
      kind: 'malformed',
      reason: 'foreign-owner',
    });
  });

  it('fails when the port is under the fixture pid but that pid is alive', () => {
    expect(classifyPostKillState({ ...base, fixtureAlive: true, portOwners: [100] })).toEqual({
      kind: 'malformed',
      reason: 'fixture-pid-alive',
    });
  });
});
