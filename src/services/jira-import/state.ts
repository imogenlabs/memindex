import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface ImportedTicket {
  id: string;
  updated: string;
}

type Tickets = Record<string, ImportedTicket>;

interface StateFile {
  version: 1;
  targets: Record<string, Tickets>;
}

export const STATE_FILE_NAME = 'jira-import-state.json';

/**
 * Remembers which note holds each ticket and the `updated` time it was written
 * from, for one place memory goes to (a local worker or one hosted project).
 * Lets a re-run skip what has not changed and replace what has, by key.
 */
export class JiraImportState {
  private constructor(private readonly file: string, private readonly data: StateFile, private readonly target: string) {}

  static open(dataDir: string, target: string): JiraImportState {
    const file = join(dataDir, STATE_FILE_NAME);
    let data: StateFile = { version: 1, targets: {} };
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as StateFile;
        if (parsed && parsed.version === 1 && typeof parsed.targets === 'object' && parsed.targets) data = parsed;
      } catch {
        // A damaged file only means everything is looked at again; notes are never duplicated.
      }
    }
    return new JiraImportState(file, data, target);
  }

  get(key: string): ImportedTicket | undefined {
    return this.data.targets[this.target]?.[key];
  }

  set(key: string, ticket: ImportedTicket): void {
    (this.data.targets[this.target] ??= {})[key] = ticket;
    this.save();
  }

  forget(key: string): void {
    const tickets = this.data.targets[this.target];
    if (tickets && key in tickets) {
      delete tickets[key];
      this.save();
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const partial = `${this.file}.${process.pid}.tmp`;
    writeFileSync(partial, JSON.stringify(this.data), { mode: 0o600 });
    chmodSync(partial, 0o600);
    renameSync(partial, this.file);
  }
}
