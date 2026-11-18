#!/usr/bin/env node
"use strict";

// src/build/qoder-hook-launcher.js
var { spawnSync } = require("child_process");
var fs = require("fs");
var { createRequire } = require("module");
var path = require("path");
var event = process.argv[2];
var allowed = /* @__PURE__ */ new Set(["context", "session-init", "file-context", "observation", "summarize"]);
if (!allowed.has(event)) {
  process.stderr.write("memindex: unknown Qoder hook event\n");
  process.exit(1);
}
var scripts = __dirname;
var pluginRoot = path.dirname(scripts);
var childEnv = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: pluginRoot,
  MEMINDEX_CODEX_HOOK: "1",
  MEMINDEX_QODER_HOOK: "1"
};
function dependencyClosureComplete(root) {
  try {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(root, "package.json"), "utf-8")
    );
    const dependencies = Object.keys(packageJson.dependencies || {});
    const nodeModules = path.join(root, "node_modules");
    for (const dependency of dependencies) {
      if (!fs.existsSync(path.join(nodeModules, ...dependency.split("/"), "package.json"))) {
        return false;
      }
    }
    if (dependencies.includes("zod")) {
      const requireFromPlugin = createRequire(path.join(nodeModules, "noop.js"));
      const zodRoot = fs.realpathSync(path.join(nodeModules, "zod"));
      for (const specifier of ["zod/v3", "zod/v4", "zod/v4-mini"]) {
        const resolved = fs.realpathSync(requireFromPlugin.resolve(specifier));
        const relative = path.relative(zodRoot, resolved);
        if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}
function emitNoop(reason) {
  process.stderr.write(`memindex: ${reason}; continuing without memory
`);
  const output = { continue: true, suppressOutput: true };
  if (event === "context") {
    output.hookSpecificOutput = {
      hookEventName: "SessionStart",
      additionalContext: ""
    };
  }
  process.stdout.write(JSON.stringify(output) + "\n");
}
if (event === "context") {
  const setup = spawnSync(
    process.execPath,
    [path.join(scripts, "version-check.js")],
    {
      stdio: ["ignore", "ignore", "inherit"],
      windowsHide: true,
      env: { ...childEnv, MEMINDEX_CODEX_HOOK: "0" }
    }
  );
  if (setup.error || setup.status != null && setup.status !== 0) {
    emitNoop("Qoder dependency setup failed");
    process.exit(0);
  }
}
if (!dependencyClosureComplete(pluginRoot)) {
  emitNoop("Qoder plugin dependencies remain incomplete");
  process.exit(0);
}
var result = spawnSync(
  process.execPath,
  [
    path.join(scripts, "bun-runner.js"),
    path.join(scripts, "hook-runner.cjs"),
    "hook",
    "codex",
    event
  ],
  {
    stdio: "inherit",
    windowsHide: true,
    env: childEnv
  }
);
if (result.error) {
  process.stderr.write(String(result.error.message || result.error) + "\n");
  process.exit(1);
}
process.exit(result.status == null ? 0 : result.status);
