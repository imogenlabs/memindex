import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { projectReadKeys } from '../../src/services/sqlite/project-read-keys.js';

// v64: projectReadKeys runs on every SessionStart render (context cache). Its
// merged-into lookups must be answered from an index, never by loading rows.
// Every table access in a plan is checked, not just one: a single
// `COVERING INDEX` in the combined plan can hide a count that reads table
// rows (#4789 review).

describe('projectReadKeys index use (v64)', () => {
  it('answers every lookup from a covering index', () => {
    const store = new SessionStore(':memory:');
    const lookups: Array<{ sql: string; params: string[] }> = [
      {
        sql: `SELECT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (?)`,
        params: ['app'],
      },
      {
        sql: `SELECT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (?)`,
        params: ['app'],
      },
      {
        sql: `SELECT project FROM observations WHERE project COLLATE NOCASE IN (?)`,
        params: ['app'],
      },
      {
        sql: `SELECT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (?)`,
        params: ['app'],
      },
      {
        sql: `SELECT project FROM session_summaries WHERE project COLLATE NOCASE IN (?)`,
        params: ['app'],
      },
      // #4782 — the wholesale-merge promotion branch: candidates, then a
      // stored-rows vs stamped-rows count per candidate, all index-answered.
      {
        sql: `SELECT candidates.key FROM (
          SELECT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (?)
          UNION
          SELECT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (?)
        ) candidates
        WHERE (
          (SELECT COUNT(*) FROM observations WHERE project COLLATE NOCASE = candidates.key)
          + (SELECT COUNT(*) FROM session_summaries WHERE project COLLATE NOCASE = candidates.key)
        ) = (
          (SELECT COUNT(*) FROM observations
            WHERE project COLLATE NOCASE = candidates.key AND merged_into_project COLLATE NOCASE IN (?))
          + (SELECT COUNT(*) FROM session_summaries
            WHERE project COLLATE NOCASE = candidates.key AND merged_into_project COLLATE NOCASE IN (?))
        )`,
        params: ['app', 'app', 'app', 'app'],
      },
    ];
    for (const { sql, params } of lookups) {
      const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
        .map(row => row.detail);
      const tableAccesses = plan.filter(line =>
        /\b(SCAN|SEARCH)\s+(observations|session_summaries|sdk_sessions)\b/.test(line)
      );
      expect(tableAccesses.length).toBeGreaterThan(0);
      for (const access of tableAccesses) {
        expect(access).toContain('USING COVERING INDEX');
      }
    }
  });

  // #7090: the compound UNION is evaluated by merge, which sorts each arm's
  // output. An arm that sorts its raw rows sorts one row per observation or
  // summary of the project, and on a large project that sort spills to SQLite
  // temp files on every call. Every arm that reads a table and is sorted
  // must first reduce its rows to distinct keys.
  it('never sorts every row of a project to find its keys (#7090)', () => {
    const store = new SessionStore(':memory:');
    const prepare = store.db.prepare;
    const queries: Array<{ sql: string; params: string[] }> = [];
    try {
      store.db.prepare = ((...args: Parameters<typeof prepare>) => {
        const stmt = prepare.apply(store.db, args);
        const origAll = stmt.all.bind(stmt);
        stmt.all = ((...callParams: unknown[]) => {
          queries.push({ sql: args[0], params: callParams as string[] });
          return origAll(...callParams);
        }) as typeof stmt.all;
        return stmt;
      }) as typeof prepare;
      try {
        for (const options of [{ includeStoredSpellings: true }, { includeStoredSpellings: false }]) {
          for (const projects of [['app'], ['app', 'Other']]) {
            projectReadKeys(store.db, projects, options);
          }
        }
      } finally {
        store.db.prepare = prepare;
      }
      expect(queries.length).toBeGreaterThan(0);
      let checkedDistinctArms = 0;
      for (const { sql, params } of queries) {
        for (const match of sql.matchAll(/SELECT\s+(DISTINCT\s+)?(?:project|merged_into_project)\b[^]*?\bFROM\s+(observations|session_summaries|sdk_sessions)\b/gi)) {
          checkedDistinctArms++;
          expect(match[1]?.trim().toUpperCase()).toBe('DISTINCT');
        }
        const plan = store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ parent: number; detail: string }>;
        const sortedArms = new Set(
          plan.filter(row => row.detail.startsWith('USE TEMP B-TREE FOR ORDER BY')).map(row => row.parent)
        );
        for (const arm of sortedArms) {
          const steps = plan.filter(row => row.parent === arm).map(row => row.detail);
          if (!steps.some(step => /\b(SCAN|SEARCH)\s+(observations|session_summaries|sdk_sessions)\b/.test(step))) continue;
          expect(steps).toContain('USE TEMP B-TREE FOR DISTINCT');
        }
      }
      // The stored-spelling lookups must have been inspected.
      expect(checkedDistinctArms).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });
});
