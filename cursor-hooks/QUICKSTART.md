# Quick Start: MemIndex + Cursor Integration

> **Give your Cursor AI persistent memory in under 5 minutes**

## What This Does

Connects memindex to Cursor so that:
- **Agent actions** (MCP tools, shell commands, file edits) are automatically saved
- **Context from past sessions** is automatically injected via `.cursor/rules/`
- **Sessions are summarized** for future reference

Your AI stops forgetting. It remembers the patterns, decisions, and context from previous sessions.

## Don't Have Claude Code?

If you're using Cursor without Claude Code, see [STANDALONE-SETUP.md](STANDALONE-SETUP.md) for off-plan setup with Gemini or OpenRouter.

---

## Installation (1 minute)

```bash
# Install globally for all projects (recommended)
memindex cursor install user

# Or install for current project only
memindex cursor install

# Check installation status
memindex cursor status
```

## Configure Provider (Required for Standalone)

If you don't have Claude Code, configure a provider for AI summarization:

```bash
# Option A: Gemini (no billing required - recommended)
memindex settings set MEMINDEX_PROVIDER gemini
memindex settings set MEMINDEX_GEMINI_API_KEY your-api-key

# Option B: OpenRouter (free models available)
memindex settings set MEMINDEX_PROVIDER openrouter
memindex settings set MEMINDEX_OPENROUTER_API_KEY your-api-key
```

**Create API keys**:
- Gemini: https://aistudio.google.com/apikey
- OpenRouter: https://openrouter.ai/keys

## Start Worker

```bash
memindex start

# Verify it's running
memindex status
```

## Restart Cursor

Restart Cursor to load the hooks.

## Verify It's Working

1. Open Cursor Settings → Hooks tab
2. You should see the hooks listed
3. Submit a prompt in Cursor
4. Check the web viewer: http://localhost:38777
5. You should see observations appearing

## What Gets Captured

- **MCP Tool Usage**: All MCP tool executions
- **Shell Commands**: All terminal commands
- **File Edits**: All file modifications
- **Sessions**: Each conversation is tracked

## Accessing Memory

### Via Web Viewer
- Open http://localhost:38777
- Browse sessions, observations, and summaries
- Search your project history

✨ **30 Day Free Trial — memory runs off-plan. Get up to 100% more usage from your plan** → https://cmem.ai/pro?from=docs

### Via MCP Tools (if enabled)
- memindex provides search tools via MCP
- Use `search`, `timeline`, and `get_observations` tools

## Troubleshooting

**Hooks not running?**
- Check Cursor Settings → Hooks tab for errors
- Verify scripts are executable: `chmod +x ~/.cursor/hooks/*.sh`
- Check Hooks output channel in Cursor

**Worker not responding?**
- Check if worker is running: `curl http://127.0.0.1:38777/api/readiness`
- Check logs: `tail -f ~/.memindex/logs/worker-$(date +%Y-%m-%d).log`
- Restart worker: `bun run worker:restart`

**Observations not saving?**
- Check worker logs for errors
- Verify session was initialized in web viewer
- Test API directly: `curl -X POST http://127.0.0.1:38777/api/sessions/observations ...`

## Next Steps

- Read [README.md](README.md) for detailed documentation
- Read [INTEGRATION.md](INTEGRATION.md) for architecture details
- Visit [memindex docs](https://docs.claude-mem.ai) for full feature set
