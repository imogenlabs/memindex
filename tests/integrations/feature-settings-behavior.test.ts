import { afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../src/shared/SettingsDefaultsManager.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { loadRulesWalkerConfig, walkRules } from '../../src/services/integrations/CcsAlignRulesWalker.js';
import {
  landObservationsInMiddleCache, loadCcsAlignConfig, observationMatchesCcsAlignNeedle, readMiddleCache,
} from '../../src/services/integrations/CcsAlignMiddleCache.js';
import {
  loadGrokBotIndexConfig, notifyGrokBotIndex, refreshSeatIndex, resetGrokBotIndexWriterForTests,
} from '../../src/services/integrations/GrokBotIndexWriter.js';
import { injectLogPath } from '../../src/services/integrations/grok-bot-index-format.js';
import { queryObservationsNewest } from '../../src/services/context/ObservationCompiler.js';
import type { ContextConfig } from '../../src/services/context/types.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

const roots: string[] = [];
const AGENT = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-09-16T12:00:00.000Z');
beforeAll(() => { ModeManager.getInstance().loadMode('code'); });

afterEach(() => {
  resetGrokBotIndexWriterForTests();
  for (const root of roots.splice(0)) removeTree(root, process.cwd());
});

function fixture(overrides: Partial<SettingsDefaults> = {}) {
  const root = mkdtempSync(path.join(process.cwd(), '.amem140-settings-'));
  roots.push(root);
  const settingsPath = path.join(root, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify(overrides));
  return { root, settingsPath };
}

describe('CCS Align settings reach cache and rules consumers', () => {
  it('MEMINDEX_CCS_ALIGN_PATCH_SHADOWS defaults to reporting and enables duplicate removal when overridden', () => {
    for (const patch of [undefined, 'true']) {
      const { root, settingsPath } = fixture(patch ? { MEMINDEX_CCS_ALIGN_PATCH_SHADOWS: patch } : {});
      const house = path.join(root, 'house.md');
      const seat = path.join(root, 'rules.md');
      writeFileSync(house, 'Preserve every observation.');
      writeFileSync(seat, 'Preserve every observation.\nLocal rule.');
      const config = loadRulesWalkerConfig(settingsPath, { MEMINDEX_DATA_DIR: root });
      expect(config.patchShadows).toBe(patch === 'true');
      const result = walkRules({ ...config, housePaths: [house], seatPaths: [seat] }, NOW);
      expect(result.conflicts.some(conflict => conflict.code === 'SHADOW_HOUSE')).toBe(true);
      expect(result.patchesApplied).toBe(patch ? 1 : 0);
      expect(readFileSync(seat, 'utf8')).toBe(patch ? 'Local rule.' : 'Preserve every observation.\nLocal rule.');
      expect(readFileSync(house, 'utf8')).toBe('Preserve every observation.');
    }
  });

  it('MEMINDEX_CCS_ALIGN_VIEWER_IDS selects default and overridden report destinations', () => {
    for (const [value, viewer] of [[undefined, 'ccs-align'], ['review-seat,other-seat', 'review-seat']] as const) {
      const { root, settingsPath } = fixture(value ? { MEMINDEX_CCS_ALIGN_VIEWER_IDS: value } : {});
      const config = loadRulesWalkerConfig(settingsPath, { MEMINDEX_DATA_DIR: root });
      const result = walkRules(config, NOW);
      expect(result.reportPath).toBe(path.join(root, 'ccs-align', viewer, 'rules-report.md'));
      expect(readFileSync(result.reportPath, 'utf8')).toContain('CCS Align');
    }
  });

  it('MEMINDEX_CCS_ALIGN_TRIGGER_TYPES defaults to needle types and overrides which observations land', () => {
    for (const [value, expected] of [[undefined, [1, 2, 3, 4]], ['discovery', [5]]] as const) {
      const { root, settingsPath } = fixture(value ? { MEMINDEX_CCS_ALIGN_TRIGGER_TYPES: value } : {});
      const config = loadCcsAlignConfig(settingsPath, { MEMINDEX_DATA_DIR: root });
      const observations = ['decision', 'bugfix', 'security_alert', 'sensitive', 'discovery'].map((type, index) => ({
        id: index + 1, type, title: `Record ${index + 1}`, project: 'test', created_at: NOW.toISOString(),
      }));
      const selected = observations.filter(obs => observationMatchesCcsAlignNeedle(obs, config.triggerTypes, config.triggerConcepts));
      const result = landObservationsInMiddleCache({ viewerId: config.viewerIds[0], dataRoot: config.dataRoot, observations: selected, now: NOW });
      expect(readMiddleCache(result.cachePath).map(record => record.id)).toEqual([...expected]);
    }
  });
});

describe('Grok Bot settings reach the index writer', () => {
  function render(overrides: Partial<SettingsDefaults> = {}) {
    const { root, settingsPath } = fixture(overrides);
    mkdirSync(path.join(root, 'agents', AGENT), { recursive: true });
    const cfg = loadGrokBotIndexConfig(settingsPath, { GROK_BOT_AGENT_DATA: root });
    const sources: Array<string | undefined> = [];
    const result = refreshSeatIndex(cfg, { id: AGENT, name: 'Test', projects: ['test'] }, {
      querySeat: (_projects, _limit, source) => {
        sources.push(source);
        return [{ id: 42, type: 'discovery', title: 'A'.repeat(400), created_at: NOW.toISOString(), created_at_epoch: NOW.getTime() }];
      },
      queryHouse: (_limit, source) => { sources.push(source); return []; },
    }, NOW);
    expect(result.status).toBe('written');
    return { contents: readFileSync(result.filePath!, 'utf8'), sources };
  }

  it('MEMINDEX_GROK_BOT_INJECT_TIER emits episode facts by default and note facts when overridden', () => {
    const defaults = render().contents;
    expect(defaults).toContain('[episode] [memindex] 42');
    const custom = render({ MEMINDEX_GROK_BOT_INJECT_TIER: 'note' }).contents;
    expect(custom).toContain('[note] [memindex] 42');
    expect(custom.split('\n').find(line => line.includes('[memindex] 42 '))).not.toContain('[episode]');
  });

  it('MEMINDEX_GROK_BOT_INJECT_MAX_LINE_CHARS limits written observation lines to 160 by default and to an override', () => {
    for (const [overrides, limit] of [[{}, 160], [{ MEMINDEX_GROK_BOT_INJECT_MAX_LINE_CHARS: '96' }, 96]] as const) {
      const line = render(overrides).contents.split('\n').find(line => line.includes('[memindex] 42 '))!;
      expect(Array.from(line)).toHaveLength(limit);
      expect(line).toContain('…');
    }
  });

  it('MEMINDEX_GROK_BOT_INJECT_PLATFORM_SOURCE writes all platforms by default and filters both seat and house under an override', () => {
    for (const source of [undefined, 'grok-bot']) {
      const { root, settingsPath } = fixture(source ? { MEMINDEX_GROK_BOT_INJECT_PLATFORM_SOURCE: source } : {});
      mkdirSync(path.join(root, 'agents', AGENT), { recursive: true });
      const db = new Database(path.join(root, 'observations.db'));
      try {
        db.run('CREATE TABLE sdk_sessions (memory_session_id TEXT, platform_source TEXT, content_session_id TEXT)');
        db.run(`CREATE TABLE observations (
          id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT,
          narrative TEXT, facts TEXT, concepts TEXT, files_read TEXT, files_modified TEXT,
          discovery_tokens INTEGER, created_at TEXT, created_at_epoch INTEGER, project TEXT, merged_into_project TEXT)`);
        db.run("INSERT INTO sdk_sessions VALUES ('grok', 'grok-bot', 'grok-host'), ('claude', 'claude', 'claude-host')");
        const insert = db.prepare(`INSERT INTO observations
          (id, memory_session_id, type, title, concepts, created_at, created_at_epoch, project)
          VALUES (?, ?, 'discovery', ?, '["how-it-works"]', ?, ?, ?)`);
        insert.run(1, 'grok', 'Grok seat detail', NOW.toISOString(), 1, 'test');
        insert.run(2, 'claude', 'Claude seat detail', NOW.toISOString(), 2, 'test');
        insert.run(3, 'grok', 'Grok house detail', NOW.toISOString(), 3, 'house');
        insert.run(4, 'claude', 'Claude house detail', NOW.toISOString(), 4, 'house');
        const config = { observationTypes: new Set(['discovery']), observationConcepts: new Set(['how-it-works']) } as ContextConfig;
        const cfg = loadGrokBotIndexConfig(settingsPath, { GROK_BOT_AGENT_DATA: root });
        const result = refreshSeatIndex(cfg, { id: AGENT, name: 'Test', projects: ['test'] }, {
          querySeat: (projects, limit, platformSource) => queryObservationsNewest({ db }, config, { projects, limit, platformSource }),
          queryHouse: (limit, platformSource) => queryObservationsNewest({ db }, config, { limit, platformSource }),
        }, NOW);
        const contents = readFileSync(result.filePath!, 'utf8');
        expect(contents).toContain('Grok seat detail');
        expect(contents).toContain('Grok house detail');
        if (source) {
          expect(contents).not.toContain('Claude seat detail');
          expect(contents).not.toContain('Claude house detail');
        } else {
          expect(contents).toContain('Claude seat detail');
          expect(contents).toContain('Claude house detail');
        }
      } finally {
        db.close();
      }
    }
  });

  it('MEMINDEX_GROK_BOT_INJECT_DEBOUNCE_MS schedules the refresh at 1500ms by default and at an override', () => {
    const settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
    const schedule = spyOn(globalThis, 'setTimeout');
    const originalRoot = process.env.GROK_BOT_AGENT_DATA;
    try {
      for (const override of [undefined, '25']) {
        resetGrokBotIndexWriterForTests();
        const { root } = fixture();
        process.env.GROK_BOT_AGENT_DATA = root;
        mkdirSync(path.join(root, 'agents', AGENT), { recursive: true });
        writeFileSync(path.join(root, 'agents', AGENT, 'profile.json'), JSON.stringify({ name: 'Test' }));
        settingsSpy.mockReturnValue({
          ...SettingsDefaultsManager.getAllDefaults(),
          MEMINDEX_GROK_BOT_INJECT_ENABLED: 'true',
          ...(override ? { MEMINDEX_GROK_BOT_INJECT_DEBOUNCE_MS: override } : {}),
        });
        let refresh: (() => void) | undefined;
        schedule.mockImplementation(((callback: () => void) => {
          refresh = callback;
          return 1;
        }) as unknown as typeof setTimeout);
        notifyGrokBotIndex();
        expect(schedule.mock.calls.at(-1)?.[1]).toBe(override ? 25 : 1500);
        expect(existsSync(injectLogPath(root, AGENT))).toBe(false);
        refresh!();
        expect(readFileSync(injectLogPath(root, AGENT), 'utf8')).toContain('MemIndex timeline index');
      }
    } finally {
      resetGrokBotIndexWriterForTests();
      schedule.mockRestore();
      settingsSpy.mockRestore();
      if (originalRoot === undefined) delete process.env.GROK_BOT_AGENT_DATA;
      else process.env.GROK_BOT_AGENT_DATA = originalRoot;
    }
  });
});
