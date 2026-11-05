export interface DistillNote {
  id: string;
  type: string;
  title: string;
  text: string;
  epoch: number;
}

/** Fewest notes that make a pattern. Two notes can be a coincidence. */
export const MIN_NOTES = 3;
/** How many of a note's nearest notes count as "close to it". */
export const NEIGHBOURS = 6;

class Groups {
  private parent = new Map<string, string>();
  find(id: string): string {
    let root = this.parent.get(id) ?? id;
    while ((this.parent.get(root) ?? root) !== root) root = this.parent.get(root)!;
    this.parent.set(id, root);
    return root;
  }
  join(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
  collect(ids: string[]): string[][] {
    const out = new Map<string, string[]>();
    for (const id of ids) {
      const root = this.find(id);
      out.set(root, [...(out.get(root) ?? []), id]);
    }
    return [...out.values()];
  }
}

/**
 * Groups notes by meaning using the search the worker already has. Two notes belong together
 * only when each is among the other's nearest notes, so one broad note cannot pull strangers in.
 */
export function groupByNearest(ids: string[], nearest: Map<string, string[]>, minNotes = MIN_NOTES): string[][] {
  const groups = new Groups();
  const known = new Set(ids);
  for (const id of ids) {
    for (const other of nearest.get(id) ?? []) {
      if (other !== id && known.has(other) && (nearest.get(other) ?? []).includes(id)) groups.join(id, other);
    }
  }
  return groups.collect(ids).filter(group => group.length >= minNotes);
}

const STOP = new Set(('the a an and or but of to in on for with is are was were be been it this that these those as at by from we you i not no do does did use used using ' +
  'when then than so if into out up over has have had will would should can could may also just only more most all any each other').split(' '));

export function contentWords(note: Pick<DistillNote, 'title' | 'text'>): Set<string> {
  const words = `${note.title} ${note.text}`.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? [];
  return new Set(words.filter(word => !STOP.has(word)));
}

/** Groups by shared words. Used where the server only offers word search (MemIndex hosting). */
export function groupByWords(notes: DistillNote[], threshold = 0.3, minNotes = MIN_NOTES): string[][] {
  const words = new Map(notes.map(note => [note.id, contentWords(note)]));
  const groups = new Groups();
  for (let i = 0; i < notes.length; i++) {
    for (let j = i + 1; j < notes.length; j++) {
      const a = words.get(notes[i].id)!;
      const b = words.get(notes[j].id)!;
      if (a.size === 0 || b.size === 0) continue;
      let shared = 0;
      for (const word of a) if (b.has(word)) shared++;
      if (shared / (a.size + b.size - shared) >= threshold) groups.join(notes[i].id, notes[j].id);
    }
  }
  return groups.collect(notes.map(note => note.id)).filter(group => group.length >= minNotes);
}
