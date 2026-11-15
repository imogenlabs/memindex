import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface ImportedTicket {
  id: string;
  updated: string;
  noteFormat?: number;
  /** Older notes for this ticket that could not be deleted yet; retried on the next run. */
  superseded?: string[];
}

type Tickets = Record<string, ImportedTicket>;

interface StateFile {
  version: 1;
  targets: Record<string, Tickets>;
}

export const IMPORT_NOTE_FORMAT = 2;

export const STATE_FILE_NAME = 'jira-import-state.json';

/**
 * Remembers which note holds each ticket and the `updated` time it was written
 * from, for one place memory goes to (a local worker address, or one hosted
 * project) and one Jira site. Changes are held in memory and written together
 * by flush(), as a temp file renamed into place, so a crash leaves the old file.
 */
export class JiraImportState {
  private dirty = false;

  private constructor(private readonly file: string, private readonly data: StateFile, private readonly target: string) {}

  static open(dataDir: string, target: string, fileName: string = STATE_FILE_NAME): JiraImportState {
    const file = join(dataDir, fileName);
    let data: StateFile = { version: 1, targets: {} };
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as StateFile;
        if (parsed && parsed.version === 1 && typeof parsed.targets === 'object' && parsed.targets) data = parsed;
      } catch {
        // A damaged file only means everything is looked at again; notes are matched by ticket, never duplicated.
      }
    }
    return new JiraImportState(file, data, target);
  }

  get(key: string): ImportedTicket | undefined {
    return this.data.targets[this.target]?.[key];
  }

  entries(): Array<[string, ImportedTicket]> {
    return Object.entries(this.data.targets[this.target] ?? {});
  }

  set(key: string, ticket: ImportedTicket): void {
    (this.data.targets[this.target] ??= {})[key] = ticket;
    this.dirty = true;
  }

  forget(key: string): void {
    const tickets = this.data.targets[this.target];
    if (tickets && key in tickets) {
      delete tickets[key];
      this.dirty = true;
    }
  }

  flush(): void {
    if (!this.dirty) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const partial = `${this.file}.${process.pid}.tmp`;
    writeFileSync(partial, JSON.stringify(this.data), { mode: 0o600 });
    chmodSync(partial, 0o600);
    const fd = openSync(partial, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(partial, this.file);
    this.dirty = false;
  }
}
