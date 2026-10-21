for (const p of ['AGENT_MEM_', 'CLAUDE_MEM_']) for (const k of Object.keys(process.env)) { const n = 'MEMINDEX_' + k.slice(p.length); if (k.startsWith(p) && process.env[n] === undefined) process.env[n] = process.env[k]; }
const { existsSync, readFileSync } = require('fs');
const { homedir } = require('os');
const { join } = require('path');

function expandHome(filePath, platform = process.platform, home = homedir()) {
  if (typeof filePath !== 'string' || filePath.length === 0) return filePath;
  if (filePath === '~') return home;
  if (filePath.startsWith('~/') || (platform === 'win32' && filePath.startsWith('~\\'))) {
    return join(home, filePath.slice(2));
  }
  return filePath;
}

function classifySettingsDocument(document) {
  const env = document.env;
  return env !== null && typeof env === 'object' && !Array.isArray(env)
    && Object.keys(env).some(key => key.startsWith('MEMINDEX_') || key.startsWith('AGENT_MEM_') || key.startsWith('CLAUDE_MEM_')) ? 'nested' : 'flat';
}

function settingsTarget(document) {
  return classifySettingsDocument(document) === 'nested' ? document.env : document;
}

function stripUtf8Bom(raw) {
  return raw.replace(/^\uFEFF/, '');
}

function parseJsonWithBom(raw) {
  return JSON.parse(stripUtf8Bom(raw));
}

function readJsonFileWithBom(filepath) {
  return parseJsonWithBom(readFileSync(filepath, 'utf-8'));
}

function resolveDataDir() {
  if (process.env.MEMINDEX_DATA_DIR) {
    return expandHome(process.env.MEMINDEX_DATA_DIR);
  }
  const defaultDataDir = join(homedir(), '.memindex');
  const settingsPath = join(defaultDataDir, 'settings.json');
  try {
    if (existsSync(settingsPath)) {
      const raw = readJsonFileWithBom(settingsPath);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return defaultDataDir;
      const settings = settingsTarget(raw);
      const configured = settings.MEMINDEX_DATA_DIR || settings.AGENT_MEM_DATA_DIR || settings.CLAUDE_MEM_DATA_DIR;
      if (typeof configured === 'string' && configured) {
        return expandHome(configured);
      }
    }
  } catch {
  }
  return defaultDataDir;
}

module.exports = { resolveDataDir, settingsTarget };
