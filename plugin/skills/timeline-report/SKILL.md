---
name: timeline-report
description: Generate a "Journey Into [Project]" narrative report analyzing a project's entire development history from memindex's timeline. Use when asked for a timeline report, project history analysis, development journey, or full project report.
---

# Timeline Report

Generate a comprehensive narrative analysis of a project's entire development history using memindex's persistent memory timeline.

## When to Use

Use when users ask for:

- "Write a timeline report"
- "Journey into [project]"
- "Analyze my project history"
- "Full project report"
- "Summarize the entire development history"
- "What's the story of this project?"

## Prerequisites

The memindex worker must be running. The project must have memindex observations recorded.

**Resolve the worker port and active database** (do this once at the start and reuse `$WORKER_PORT` and `$TIMELINE_DB_PATH` below):

```bash
TIMELINE_INSTALL="$(node -e '

  const fs = require("node:fs"), path = require("node:path");
  const home = require("node:os").homedir();
  const windows = process.platform === "win32";
  const expandHome = (p) => p === "~" ? home : (p.startsWith("~/") || (windows && p.startsWith("~\\"))) ? path.join(home, p.slice(2)) : p;
  const readSettings = (dir) => {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8").replace(/^\uFEFF/, ""));
      const env = doc?.env;
      const known = (key) => key.startsWith("MEMINDEX_") || key.startsWith("AGENT_MEM_");
      const raw = env && typeof env === "object" && !Array.isArray(env)
        && Object.keys(env).some(known) ? env : doc;
      const out = { ...raw };
      for (const key of Object.keys(raw || {})) {
        if (key.startsWith("AGENT_MEM_") && out["MEMINDEX_" + key.slice(10)] === undefined) out["MEMINDEX_" + key.slice(10)] = raw[key];
      }
      return out;
    } catch { return null; }
  };
  const defaultDir = path.join(home, ".memindex");
  const rawEnvDir = process.env.MEMINDEX_DATA_DIR ?? process.env.AGENT_MEM_DATA_DIR;
  const configured = readSettings(defaultDir)?.MEMINDEX_DATA_DIR;
  const dataDir = expandHome(rawEnvDir || (typeof configured === "string" && configured) || defaultDir);
  const isAbsolute = (p) => windows ? path.win32.isAbsolute(p) : path.isAbsolute(p);
  // The worker and hooks read the port from MEMINDEX_DATA_DIR or ~/.memindex, without the redirect.
  const settingsDir = expandHome(rawEnvDir || defaultDir);
  let port = (process.env.MEMINDEX_WORKER_PORT ?? process.env.AGENT_MEM_WORKER_PORT) || (isAbsolute(settingsDir) ? readSettings(settingsDir)?.MEMINDEX_WORKER_PORT : null);
  const isIsolatedHome = () => {
    if (process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR) return true;
    const normalize = (p) => {
      const absolute = path.resolve(p), missing = [];
      let current = absolute;
      for (;;) {
        try { return path.join(fs.realpathSync.native(current), ...missing.reverse()); }
        catch {
          const parent = path.dirname(current);
          if (parent === current) return absolute;
          missing.push(path.basename(current));
          current = parent;
        }
      }
    };
    const root = normalize(require("node:os").tmpdir());
    const active = normalize(dataDir);
    return root !== normalize(home) && (active === root || active.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
  };
  // Non-isolated Windows workers ignore the home pin unless active settings or environment pin a port.
  if (windows && !isIsolatedHome() && isAbsolute(dataDir) && process.env.MEMINDEX_WORKER_PORT === undefined
      && process.env.AGENT_MEM_WORKER_PORT === undefined && readSettings(dataDir)?.MEMINDEX_WORKER_PORT === undefined) port = null;
  if (!port && isAbsolute(dataDir)) {
    if (windows) {
      const digest = require("node:crypto").createHash("sha256").update(path.win32.resolve(home).toLowerCase()).digest();
      port = 39000 + digest.readUInt32BE(0) % 500;
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "state", "worker-port.json"), "utf8").replace(/^\uFEFF/, ""));
        if (saved.defaultPort === port && Number.isInteger(saved.port) && saved.port >= 49000 && saved.port <= 65535) port = saved.port;
      } catch {}
    } else {
      const uid = typeof process.getuid === "function" ? process.getuid() : 77;
      port = 38700 + (((uid % 100) + 100) % 100);
    }
  }
  const database = isAbsolute(dataDir) ? path.resolve(dataDir, "memindex.db") : "-";
  process.stdout.write(String(port || "") + "\n" + database + "\n" + dataDir);
' 2>/dev/null)"
WORKER_PORT="${TIMELINE_INSTALL%%$'\n'*}"
TIMELINE_PATHS="${TIMELINE_INSTALL#*$'\n'}"
TIMELINE_DB_PATH="${TIMELINE_PATHS%%$'\n'*}"
WORKER_DATA_DIR="${TIMELINE_PATHS#*$'\n'}"
# Set MEMINDEX_SKILL_DIR to the absolute directory containing this SKILL.md.
# The helper checks the worker's identity before sending the install secret.
memcurl() { env ${WORKER_DATA_DIR:+MEMINDEX_DATA_DIR="$WORKER_DATA_DIR"} node "${MEMINDEX_SKILL_DIR:?Set the installed skill directory}/../worker-request.mjs" "$@"; }
```

The worker port comes from `MEMINDEX_WORKER_PORT`, then `settings.json` in `MEMINDEX_DATA_DIR` or `~/.memindex`, then the per-user default (including the saved Windows fallback port). The database comes from `MEMINDEX_DATA_DIR`, then the redirect in `~/.memindex/settings.json`, then `~/.memindex`. The database path is absolute so the report agent does not have to resolve it again in another working directory. If the data directory is relative, `TIMELINE_DB_PATH` is `-`: skip Token Economics. If `WORKER_PORT` is empty (a relative `MEMINDEX_DATA_DIR` and no `MEMINDEX_WORKER_PORT`), ask for the active worker port before fetching the timeline; do not guess another installation.

## Workflow

### Step 1: Determine the Project Name

Ask the user which project to analyze if not obvious from context. The project name is typically the directory name of the project (e.g., "tokyo", "my-app"). If the user says "this project", use the current working directory's basename.

**Worktree Detection:** Before using the directory basename, check if the current directory is a git worktree. In a worktree, the data source is the **parent project**, not the worktree directory itself. Run:

```bash
git_dir=$(git rev-parse --git-dir 2>/dev/null)
git_common_dir=$(git rev-parse --git-common-dir 2>/dev/null)
if [ "$git_dir" != "$git_common_dir" ]; then
  # We're in a worktree — resolve the parent project name
  parent_project=$(basename "$(dirname "$git_common_dir")")
  echo "Worktree detected. Parent project: $parent_project"
else
  parent_project=$(basename "$PWD")
fi
echo "$parent_project"
```

If a worktree is detected, use `$parent_project` (the basename of the parent repo) as the project name for all API calls. Inform the user: "Detected git worktree. Using parent project '[name]' as the data source."

### Step 2: Fetch the Full Timeline

Use Bash to fetch the complete timeline from the memindex worker API:

```bash
memcurl "http://localhost:${WORKER_PORT}/api/context/inject?project=PROJECT_NAME&full=true"
```

This returns the entire compressed timeline -- every observation, session boundary, and summary across the project's full history. The response is pre-formatted markdown optimized for LLM consumption.

**Token estimates:** The full timeline size depends on the project's history:
- Small project (< 1,000 observations): ~20-50K tokens
- Medium project (1,000-10,000 observations): ~50-300K tokens
- Large project (10,000-35,000 observations): ~300-750K tokens

If the response is empty or returns an error, the worker may not be running or the project name may be wrong. Try `memcurl "http://localhost:${WORKER_PORT}/api/search?query=*&limit=1"` to verify the worker is healthy.

### Step 3: Estimate Token Count

Before proceeding, estimate the token count of the fetched timeline (roughly 1 token per 4 characters). Report this to the user:

```
Timeline fetched: ~X observations, estimated ~Yk tokens.
This analysis will consume approximately Yk input tokens + ~5-10k output tokens.
Proceed? (y/n)
```

Wait for user confirmation before continuing if the timeline exceeds 100K tokens.

### Step 4: Analyze with a Subagent

Deploy an Agent (using the Task tool) with the full timeline and the following analysis prompt. Pass the ENTIRE timeline as context to the agent. For Token Economics, replace `[TIMELINE_DB_PATH]` in the prompt with the exact absolute path resolved above. If that path is `-` or that database is missing or unreadable, mark those metrics unavailable; do not fall back to another database.

**Agent prompt:**

```
You are a technical historian analyzing a software project's complete development timeline from memindex's persistent memory system. The timeline below contains every observation, session boundary, and summary recorded across the project's entire history.

The SQLite database for this report is [TIMELINE_DB_PATH]. Use it to run queries for the Token Economics & Memory ROI section. The database has an "observations" table with columns: id, memory_session_id, project, text, type, title, subtitle, facts, narrative, concepts, files_read, files_modified, prompt_number, discovery_tokens, created_at, created_at_epoch, content_hash, generated_by_model, relevance_count, merged_into_project, agent_type, agent_id, metadata.

Write a comprehensive narrative report titled "Journey Into [PROJECT_NAME]" that covers:

## Required Sections

1. **Project Genesis** -- When and how the project started. What were the first commits, the initial vision, the founding technical decisions? What problem was being solved?

2. **Architectural Evolution** -- How did the architecture change over time? What were the major pivots? Why did they happen? Trace the evolution from initial design through each significant restructuring.

3. **Key Breakthroughs** -- Identify the "aha" moments: when a difficult problem was finally solved, when a new approach unlocked progress, when a prototype first worked. These are the observations where the tone shifts from investigation to resolution.

4. **Work Patterns** -- Analyze the rhythm of development. Identify debugging cycles (clusters of bug fixes), feature sprints (rapid observation sequences), refactoring phases (architectural changes without new features), and exploration phases (many discoveries without changes).

5. **Technical Debt** -- Track where shortcuts were taken and when they were paid back. Identify patterns of accumulation (rapid feature work) and resolution (dedicated refactoring sessions).

6. **Challenges and Debugging Sagas** -- The hardest problems encountered. Multi-session debugging efforts, architectural dead-ends that required backtracking, platform-specific issues that took days to resolve.

7. **Memory and Continuity** -- How did persistent memory (memindex itself, if applicable) affect the development process? Look for documented examples of recalled context from prior sessions; distinguish those examples from assumptions about time or work avoided.

8. **Token Economics & Estimated Memory Value** -- Compare recorded work tokens and estimated read tokens without claiming measured savings:
   - Query the database directly for these metrics using `sqlite3 -readonly "$TIMELINE_DB_PATH"`; set `TIMELINE_DB_PATH` to the supplied absolute path using shell-safe quoting before running the command
   - Count total discovery_tokens across all observations (recorded work tokens, not a measured bill)
   - Count sessions that had context injection available (sessions after the first)
   - Calculate the compression ratio: average discovery_tokens vs average read_tokens per observation
   - Identify observations with the highest recorded discovery_tokens, without assuming that their work was avoided later
   - Identify explicit recall events (observations where narrative mentions "recalled", "from memory", "previous session")
   - If showing a hypothetical passive-recall estimate, state its assumptions in one sentence: estimated savings assume 50 observations per session, 30% relevance, and that each relevant note replaces repeating its recorded work. Estimate = sessions_with_context × avg_discovery_value_of_50_obs_window × 0.30; these assumptions are not measured reuse or avoided work
   - If showing a hypothetical explicit-recall estimate, state its assumption in one sentence: estimated savings assume that each explicit recall query replaces 10,000 tokens of repeated work. A narrative mention of recall does not establish that this work was avoided
   - Label total_estimated_savings / total_estimated_read_tokens as a hypothetical ratio, not net ROI; it excludes capture, summarizing, retrieval and injected-context costs
   - Present estimates as a table with a monthly breakdown and their assumption sentences
   - Highlight the top 5 observations by recorded discovery_tokens as examples of work represented in memory, not proven savings

   Use these SQL queries as a starting point:
   ```sql
   -- Total discovery tokens
   SELECT SUM(discovery_tokens) FROM observations WHERE project = 'PROJECT_NAME';

   -- Sessions with context available (not the first session)
   SELECT COUNT(DISTINCT memory_session_id) FROM observations WHERE project = 'PROJECT_NAME';

   -- Average tokens per observation
   SELECT AVG(discovery_tokens) as avg_discovery, AVG(LENGTH(title || COALESCE(subtitle,'') || COALESCE(narrative,'') || COALESCE(facts,'')) / 4) as avg_read FROM observations WHERE project = 'PROJECT_NAME' AND discovery_tokens > 0;

   -- Top 5 most expensive observations (highest-value memories)
   SELECT id, title, discovery_tokens FROM observations WHERE project = 'PROJECT_NAME' ORDER BY discovery_tokens DESC LIMIT 5;

   -- Monthly breakdown
   SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as obs, SUM(discovery_tokens) as total_discovery, COUNT(DISTINCT memory_session_id) as sessions FROM observations WHERE project = 'PROJECT_NAME' GROUP BY month ORDER BY month;

   -- Explicit recall events
   SELECT COUNT(*) FROM observations WHERE project = 'PROJECT_NAME' AND (narrative LIKE '%recalled%' OR narrative LIKE '%from memory%' OR narrative LIKE '%previous session%');
   ```

9. **Timeline Statistics** -- Quantitative summary:
   - Date range (first observation to last)
   - Total observations and sessions
   - Breakdown by observation type (features, bug fixes, discoveries, decisions, changes)
   - Most active days/weeks
   - Longest debugging sessions

10. **Lessons and Meta-Observations** -- What patterns emerge from the full history? What would a new developer learn about this codebase from reading the timeline? What recurring themes or principles guided development?

## Writing Style

- Write as a technical narrative, not a list of bullet points
- Use specific observation IDs and timestamps when referencing events (e.g., "On Dec 14 (#26766), the root cause was finally identified...")
- Connect events across time -- show how early decisions created later consequences
- Be honest about struggles and dead ends, not just successes
- Target 3,000-6,000 words depending on project size
- Use markdown formatting with headers, emphasis, and code references where appropriate

## Important

- Analyze the ENTIRE timeline chronologically -- do not skip early history
- Look for narrative arcs: problem -> investigation -> solution
- Identify turning points where the project's direction fundamentally changed
- Note any observations about the development process itself (tooling, workflow, collaboration patterns)

Here is the complete project timeline:

[TIMELINE CONTENT GOES HERE]
```

### Step 5: Save the Report

Save the agent's output as a markdown file. Default location:

```
./journey-into-PROJECT_NAME.md
```

Or if the user specified a different output path, use that instead.

### Step 6: Report Completion

Tell the user:
- Where the report was saved
- The approximate token cost (input timeline + output report)
- The date range covered
- Number of observations analyzed

## Error Handling

- **Empty timeline:** "No observations found for project 'X'. Check the project name with: `memcurl \"http://localhost:${WORKER_PORT}/api/search?query=*&limit=1\"`"
- **Worker not running:** "The memindex worker is not responding on port ${WORKER_PORT}. Start it with your usual method or check `ps aux | grep worker-service`."
- **Timeline too large:** For projects with 50,000+ observations, the timeline may exceed context limits. Suggest using date range filtering: `memcurl "http://localhost:${WORKER_PORT}/api/context/inject?project=X&full=true"` -- the current endpoint returns all observations; for extremely large projects, the user may want to analyze in time-windowed segments.

## Example

User: "Write a journey report for the tokyo project"

1. Fetch: `memcurl "http://localhost:${WORKER_PORT}/api/context/inject?project=tokyo&full=true"`
2. Estimate: "Timeline fetched: ~34,722 observations, estimated ~718K tokens. Proceed?"
3. User confirms
4. Deploy analysis agent with full timeline
5. Save to `./journey-into-tokyo.md`
6. Report: "Report saved. Analyzed 34,722 observations spanning Oct 2025 - Mar 2026 (~718K input tokens, ~8K output tokens)."
