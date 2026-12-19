/**
 * The short memory list a Codex user sees on screen at session start.
 *
 * Codex prints a SessionStart systemMessage in full under the first prompt.
 * The rendered context the model reads is about 70 lines (instructions for
 * the model, a legend, stats, notes and a last-session write-up), which buries
 * the notes. The screen gets only the project, the newest notes one per line,
 * and how many more there are. The model's context is not changed.
 */

const PANEL_HEADER = /^#\s*\[memindex\] recent context · (.+)$/;
const PLAIN_HEADER = /^#\s*\[(.+?)\] recent context, /;
const DAY_HEADING = /^###\s+([A-Z][a-z]{2}) (\d{1,2}), \d{4}\s*$/;
// Full-observation rows bold the id and title: **123** 4:05p ● **Title**
const NOTE_LINE = /^\*{0,2}(\d+)\*{0,2} (\S+) \S+ (.+)$/;
// The summary time reads "Dec 16 at 1:29 PM" or, from Intl, "Dec 16, 1:29 PM".
const SESSION_LINE = /^S\d+ (.+?) \(([A-Z][a-z]{2} \d{1,2})(?:,| at) (\d{1,2}:\d{2})\s?([AP]M)\)\s*$/;
const BRANCH_SUFFIX = /\s+⎇\s+\S+\s*$/;
const TITLE_MAX = 90;

export const CODEX_SCREEN_LIST_LIMIT = 8;

interface ListedNote {
  day: string;
  time: string;
  title: string;
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…` : flat;
}

function headerLabel(lines: string[]): string | null {
  for (const line of lines) {
    const panel = PANEL_HEADER.exec(line.trim());
    if (panel) {
      // "[branch ·] project · time": the time is last, the project just before it.
      const parts = panel[1].split(' · ').map(part => part.trim()).filter(Boolean);
      if (parts.length < 2) return null;
      const project = parts[parts.length - 2];
      const branch = parts.length >= 3 ? parts[parts.length - 3] : null;
      return branch ? `${project} (${branch})` : project;
    }
    const plain = PLAIN_HEADER.exec(line.trim());
    if (plain) return plain[1];
  }
  return null;
}

function listedNotes(lines: string[]): ListedNote[] {
  const notes: ListedNote[] = [];
  let day = '';
  let lastTime = '';
  for (const raw of lines) {
    const line = raw.trim();
    const heading = DAY_HEADING.exec(line);
    if (heading) {
      day = `${heading[1]} ${heading[2]}`;
      lastTime = '';
      continue;
    }
    const session = SESSION_LINE.exec(line);
    if (session) {
      const time = `${session[3]}${session[4] === 'AM' ? 'a' : 'p'}`;
      notes.push({ day: session[2], time, title: shorten(session[1]) });
      continue;
    }
    const note = NOTE_LINE.exec(line);
    if (note && day) {
      const time = note[2] === '"' ? lastTime : note[2];
      lastTime = time;
      notes.push({ day, time, title: shorten(note[3].replace(BRANCH_SUFFIX, '').replace(/\*\*/g, '')) });
    }
  }
  return notes;
}

/**
 * Builds the on-screen list from the plain rendered context. Returns null
 * when the text holds no recognisable list (nothing to show).
 */
export function codexScreenList(rendered: string, limit: number = CODEX_SCREEN_LIST_LIMIT): string | null {
  const lines = rendered.replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const label = headerLabel(lines);
  if (!label) return null;
  const notes = listedNotes(lines);
  if (notes.length === 0) return `MemIndex · ${label} · no notes yet`;
  const newest = notes.slice(-limit).reverse();
  const rows = newest.map(note => `  ${`${note.day} ${note.time}`.padEnd(13)} ${note.title}`);
  const more = notes.length - newest.length;
  const title = `MemIndex · ${label} · newest notes`;
  return [title, ...rows, ...(more > 0 ? [`  …and ${more} more. Ask Codex to search memory for anything older.`] : [])].join('\n');
}
