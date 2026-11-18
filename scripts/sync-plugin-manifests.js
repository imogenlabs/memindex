#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const packageJsonPath = path.join(rootDir, 'package.json');
const codexPluginPath = path.join(rootDir, '.codex-plugin', 'plugin.json');
const bundledCodexPluginPath = path.join(rootDir, 'plugin', '.codex-plugin', 'plugin.json');
const qoderPluginPath = path.join(rootDir, '.qoder-plugin', 'plugin.json');
const bundledQoderPluginPath = path.join(rootDir, 'plugin', '.qoder-plugin', 'plugin.json');
const claudePluginPath = path.join(rootDir, '.claude-plugin', 'plugin.json');
const bundledClaudePluginPath = path.join(rootDir, 'plugin', '.claude-plugin', 'plugin.json');
const claudeMarketplacePath = path.join(rootDir, '.claude-plugin', 'marketplace.json');
const grokPluginPath = path.join(rootDir, '.grok-plugin', 'plugin.json');
const dshPackagePath = path.join(rootDir, 'integrations', 'dsh', 'package.json');
const openClawPluginPath = path.join(rootDir, 'integrations', 'openclaw', 'openclaw.plugin.json');
const cursorPluginPaths = [
  path.join(rootDir, 'integrations', 'cursor', '.cursor-plugin', 'plugin.json'),
  path.join(rootDir, 'integrations', 'grok-bot', '.cursor-plugin', 'plugin.json'),
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n');
}

function syncCodexPlugin(plugin, pkg) {
  const author =
    typeof plugin.author === 'object' && plugin.author ? plugin.author : {};

  return {
    ...plugin,
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    homepage: pkg.homepage,
    repository: normalizeRepositoryUrl(pkg.repository),
    license: pkg.license,
    keywords: pkg.keywords,
    author: {
      ...author,
      name: normalizeAuthorName(pkg.author),
    },
    interface: {
      ...plugin.interface,
      developerName: normalizeAuthorName(pkg.author),
      websiteURL: normalizeRepositoryUrl(pkg.repository),
    },
  };
}

function syncClaudePlugin(plugin, pkg) {
  return {
    ...plugin,
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    homepage: pkg.homepage,
    repository: normalizeRepositoryUrl(pkg.repository),
    license: pkg.license,
    keywords: pkg.keywords,
    author: {
      ...(typeof plugin.author === 'object' && plugin.author ? plugin.author : {}),
      name: normalizeAuthorName(pkg.author),
    },
  };
}

function syncVersionOnly(manifest, pkg) {
  return {
    ...manifest,
    version: pkg.version,
  };
}

function syncClaudeMarketplace(marketplace, pkg) {
  return {
    ...marketplace,
    plugins: marketplace.plugins.map((plugin) =>
      plugin.name === pkg.name ? { ...plugin, version: pkg.version } : plugin,
    ),
  };
}

function normalizeAuthorName(author) {
  if (typeof author === 'string') return author;
  if (author && typeof author === 'object' && typeof author.name === 'string') return author.name;
  return '';
}

function syncCursorPlugin(plugin, pkg) {
  return {
    ...plugin,
    version: pkg.version,
    description: plugin.description ?? pkg.description,
    homepage: plugin.homepage ?? pkg.homepage,
    repository: normalizeRepositoryUrl(pkg.repository),
    license: pkg.license,
    author: {
      ...(typeof plugin.author === 'object' && plugin.author ? plugin.author : {}),
      name: normalizeAuthorName(pkg.author),
    },
  };
}

function normalizeRepositoryUrl(repository) {
  if (typeof repository === 'string') return repository.replace(/\.git$/, '');
  if (repository && typeof repository === 'object' && typeof repository.url === 'string')
    return repository.url.replace(/\.git$/, '');
  return '';
}

function syncAntigravityPlugin(pkg) {
  const pluginDir = path.join(rootDir, 'plugin');
  writeJson(path.join(pluginDir, 'plugin.json'), {
    name: pkg.name,
    description: pkg.description,
  });

  // Native plugins do not expand ${extensionPath}. Resolve the installed root
  // at launch, independently of the user's working directory.
  const root = `require("node:path").join(require("node:os").homedir(),".gemini","config","plugins",${JSON.stringify(pkg.name)})`;
  const mcp = `require(require("node:path").join(${root},"scripts","mcp-server.cjs"))`;
  writeJson(path.join(pluginDir, 'mcp_config.json'), {
    mcpServers: { 'mcp-search': { command: 'node', args: ['-e', mcp] } },
  });

  const events = {
    PreInvocation: 'session-init-context',
    PostToolUse: 'observation',
    PostInvocation: 'observation',
    Stop: 'summarize',
  };
  const hooks = {};
  for (const [event, internal] of Object.entries(events)) {
    const injectsContext = internal === 'session-init-context';
    // agy 1.2.7 tokenizes on spaces. Keep the Node expression as one argument;
    // shell quoting here would be passed literally to Node.
    const env = '{...process.env,CLAUDE_PLUGIN_ROOT:r,MEMINDEX_WORKER_SCRIPT_PATH:p.join(r,"scripts","worker-service.cjs")}';
    const script = '((p,s,r)=>{' +
      (injectsContext
        ? `s(process.execPath,[p.join(r,"scripts","version-check.js")],{env:${env},stdio:["ignore","ignore","inherit"]});`
        : '') +
      `process.exit(s(process.execPath,[p.join(r,"scripts","bun-runner.js"),p.join(r,"scripts","hook-runner.cjs"),"hook","antigravity-cli","${internal}"],{env:${env},stdio:"inherit"}).status??1);` +
      `})(require("node:path"),require("node:child_process").spawnSync,${root})`;
    const handler = { type: 'command', command: `node -e ${script}`, timeout: injectsContext ? 180 : 30 };
    hooks[event] = event.endsWith('ToolUse')
      ? [{ matcher: '*', hooks: [handler] }]
      : [handler];
  }
  writeJson(path.join(pluginDir, 'hooks.json'), { [pkg.name]: hooks });
}

function main() {
  for (const filePath of [
    packageJsonPath,
    codexPluginPath,
    bundledCodexPluginPath,
    qoderPluginPath,
    bundledQoderPluginPath,
    claudePluginPath,
    bundledClaudePluginPath,
    claudeMarketplacePath,
    grokPluginPath,
    dshPackagePath,
    openClawPluginPath,
    ...cursorPluginPaths,
  ]) {
    if (!fs.existsSync(filePath)) {
      console.error(`Missing required file: ${filePath}`);
      process.exit(1);
    }
  }

  const pkg = readJson(packageJsonPath);
  const codexPlugin = readJson(codexPluginPath);
  const bundledCodexPlugin = readJson(bundledCodexPluginPath);
  const qoderPlugin = readJson(qoderPluginPath);
  const bundledQoderPlugin = readJson(bundledQoderPluginPath);
  const claudePlugin = readJson(claudePluginPath);
  const bundledClaudePlugin = readJson(bundledClaudePluginPath);
  const claudeMarketplace = readJson(claudeMarketplacePath);
  const grokPlugin = readJson(grokPluginPath);
  const dshPackage = readJson(dshPackagePath);
  const openClawPlugin = readJson(openClawPluginPath);
  const cursorPlugins = cursorPluginPaths.map(readJson);

  writeJson(codexPluginPath, syncCodexPlugin(codexPlugin, pkg));
  writeJson(bundledCodexPluginPath, syncCodexPlugin(bundledCodexPlugin, pkg));
  writeJson(qoderPluginPath, syncCursorPlugin(qoderPlugin, pkg));
  writeJson(bundledQoderPluginPath, syncCursorPlugin(bundledQoderPlugin, pkg));
  writeJson(claudePluginPath, syncClaudePlugin(claudePlugin, pkg));
  writeJson(bundledClaudePluginPath, syncClaudePlugin(bundledClaudePlugin, pkg));
  writeJson(claudeMarketplacePath, syncClaudeMarketplace(claudeMarketplace, pkg));
  writeJson(grokPluginPath, syncVersionOnly(grokPlugin, pkg));
  writeJson(dshPackagePath, syncVersionOnly(dshPackage, pkg));
  writeJson(openClawPluginPath, syncVersionOnly(openClawPlugin, pkg));
  cursorPluginPaths.forEach((filePath, index) => writeJson(filePath, syncCursorPlugin(cursorPlugins[index], pkg)));
  syncAntigravityPlugin(pkg);

  console.log('✓ Synced plugin manifests from package.json');
}

main();
