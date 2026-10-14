#!/usr/bin/env bun
// Older AGENT_MEM_* and upstream CLAUDE_MEM_* variables keep working: MEMINDEX_* wins, then AGENT_MEM_*, then CLAUDE_MEM_*.
for (const p of ['AGENT_MEM_', 'CLAUDE_MEM_']) for (const k of Object.keys(process.env)) { const n = 'MEMINDEX_' + k.slice(p.length); if (k.startsWith(p) && process.env[n] === undefined) process.env[n] = process.env[k]; }
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join, basename } from "path";

const cwd = process.argv[2] || process.env.CLAUDE_CWD || process.cwd();
const project = basename(cwd);

try {
  let dataDir = process.env.MEMINDEX_DATA_DIR || join(homedir(), ".memindex");
  if (!process.env.MEMINDEX_DATA_DIR) {
    const settingsPath = join(dataDir, "settings.json");
    if (existsSync(settingsPath)) {
      try {
        const settings = JSON.parse(readFileSync(settingsPath, "utf-8"));
        const configured = settings.MEMINDEX_DATA_DIR || settings.CLAUDE_MEM_DATA_DIR;
        if (configured) dataDir = configured;
      } catch { /* use default */ }
    }
  }

  const dbPath = join(dataDir, "memindex.db");
  if (!existsSync(dbPath)) {
    console.log(JSON.stringify({ observations: 0, prompts: 0, project }));
    process.exit(0);
  }

  const db = new Database(dbPath, { readonly: true });

  const obs = db.query("SELECT COUNT(*) as c FROM observations WHERE project = ?").get(project);
  const prompts = db.query(
    `SELECT COUNT(*) as c FROM user_prompts up
     JOIN sdk_sessions s ON s.content_session_id = up.content_session_id
     WHERE s.project = ?`
  ).get(project);
  console.log(JSON.stringify({ observations: obs.c, prompts: prompts.c, project }));
  db.close();
} catch (e) {
  console.log(JSON.stringify({ observations: 0, prompts: 0, project, error: e.message }));
}
