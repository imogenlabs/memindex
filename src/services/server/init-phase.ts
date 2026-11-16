export type InitPhase = 'starting' | 'db_ready' | 'routes_ready' | 'ready' | 'failed';

export const TERMINAL_INIT_PHASES: readonly InitPhase[] = ['ready', 'failed'];

export interface InitPhaseState {
  phase: InitPhase;
  message?: string;
}

export type InitPhaseListener = (state: InitPhaseState) => void;

export interface InitPhaseSource {
  getInitPhase(): InitPhaseState;
  subscribeInitPhase(listener: InitPhaseListener): () => void;
}

export class InitPhaseTracker implements InitPhaseSource {
  private state: InitPhaseState = { phase: 'starting' };
  private readonly listeners = new Set<InitPhaseListener>();

  getInitPhase(): InitPhaseState {
    return this.state;
  }

  subscribeInitPhase(listener: InitPhaseListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  setInitPhase(phase: InitPhase, message?: string): void {
    this.state = message === undefined ? { phase } : { phase, message };
    for (const listener of [...this.listeners]) {
      try {
        listener(this.state);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
}
