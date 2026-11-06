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
export const NEIGHBOURS = 4;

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
 * only when each is among the other's nearest notes (and they share some wording), so one broad note cannot pull strangers in.
 */
export function groupByNearest(ids: string[], nearest: Map<string, string[]>, minNotes = MIN_NOTES, alsoRelated: (a: string, b: string) => boolean = () => true): string[][] {
  const known = new Set(ids);
  const links = new Map<string, Set<string>>(ids.map(id => [id, new Set<string>()]));
  for (const id of ids) {
    for (const other of nearest.get(id) ?? []) {
      if (other !== id && known.has(other) && (nearest.get(other) ?? []).includes(id) && alsoRelated(id, other)) {
        links.get(id)!.add(other);
        links.get(other)!.add(id);
      }
    }
  }
  return tightGroups(links, minNotes);
}

/** Drops notes linked to fewer than (minNotes - 1) others, over and over, then returns what still holds together. */
function tightGroups(links: Map<string, Set<string>>, minNotes: number): string[][] {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, near] of links) {
      if (near.size < minNotes - 1) {
        for (const other of near) links.get(other)?.delete(id);
        links.delete(id);
        changed = true;
      }
    }
  }
  const groups = new Groups();
  for (const [id, near] of links) for (const other of near) groups.join(id, other);
  return groups.collect([...links.keys()]).filter(group => group.length >= minNotes);
}

const STOP = new Set(('the a an and or but of to in on for with is are was were be been it this that these those as at by from we you i not no do does did use used using ' +
  'when then than so if into out up over has have had will would should can could may also just only more most all any each other').split(' '));

export function contentWords(note: Pick<DistillNote, 'title' | 'text'>): Set<string> {
  const words = `${note.title} ${note.text}`.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? [];
  return new Set(words.filter(word => !STOP.has(word)));
}

/** True when two notes use at least two of the same meaningful words. Search always returns its nearest notes, even loose ones; this keeps a loose match from becoming a rule. */
export function shareWording(a: Pick<DistillNote, 'title' | 'text'>, b: Pick<DistillNote, 'title' | 'text'>): boolean {
  const other = contentWords(b);
  let shared = 0;
  for (const word of contentWords(a)) if (other.has(word) && ++shared >= 2) return true;
  return false;
}

/** Groups by shared words. Used where the server only offers word search (MemIndex hosting). */
export function groupByWords(notes: DistillNote[], threshold = 0.2, minNotes = MIN_NOTES): string[][] {
  const words = new Map(notes.map(note => [note.id, contentWords(note)]));
  const links = new Map<string, Set<string>>(notes.map(note => [note.id, new Set<string>()]));
  for (let i = 0; i < notes.length; i++) {
    for (let j = i + 1; j < notes.length; j++) {
      const a = words.get(notes[i].id)!;
      const b = words.get(notes[j].id)!;
      if (a.size === 0 || b.size === 0) continue;
      let shared = 0;
      for (const word of a) if (b.has(word)) shared++;
      if (shared / (a.size + b.size - shared) >= threshold) {
        links.get(notes[i].id)!.add(notes[j].id);
        links.get(notes[j].id)!.add(notes[i].id);
      }
    }
  }
  return tightGroups(links, minNotes);
}
