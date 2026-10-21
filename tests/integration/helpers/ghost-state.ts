export type PostKillState =
  | { kind: 'ghost' }
  | { kind: 'runtime-capability-skip' }
  | {
      kind: 'malformed';
      reason: 'chain-died' | 'fixture-pid-alive' | 'ghost-shared-port' | 'foreign-owner';
    };

export interface PostKillObservation {
  fixturePid: number;
  fixtureAlive: boolean;
  portOwners: number[];
  chainSurvived: boolean;
}

export function classifyPostKillState(obs: PostKillObservation): PostKillState {
  const { fixturePid, fixtureAlive, portOwners, chainSurvived } = obs;

  if (fixtureAlive) return { kind: 'malformed', reason: 'fixture-pid-alive' };

  if (portOwners.length > 0 && portOwners.every(pid => pid === fixturePid)) {
    return { kind: 'ghost' };
  }

  if (portOwners.length === 0 && chainSurvived) {
    return { kind: 'runtime-capability-skip' };
  }

  if (portOwners.length === 0) {
    return { kind: 'malformed', reason: 'chain-died' };
  }
  return portOwners.some(pid => pid === fixturePid)
    ? { kind: 'malformed', reason: 'ghost-shared-port' }
    : { kind: 'malformed', reason: 'foreign-owner' };
}
