# Claude Code

Keep useful work from one Claude Code session for the next. MemIndex records prompts and tool activity. It turns that work into searchable notes and session summaries.

## Set up

Install Claude Code first. Then run:

```sh
npx memindex install --ide claude-code
```

Follow the setup prompts to choose how MemIndex writes its notes. See [Install](install.md) for the shared setup steps.

The installer enables the MemIndex plugin in Claude Code. Start a new Claude Code session after setup.

## Use it

Work in your project as usual. MemIndex records tool results, including failed tool calls. It adds relevant past work when a new session starts.

Ask Claude Code to search memory when you need an earlier decision or fix. For example:

> Search MemIndex for what we learned about the login flow.

When Claude Code shortens a long conversation, MemIndex can give it a saved record to read and continue from. This feature is called Endless Mode. It is on by default for local Claude Code sessions.

## Check it

```sh
npx memindex status
npx memindex doctor
```

Complete some work with a tool call. Start a fresh session in the same project. Ask it to find that work in MemIndex. New notes can take time to appear while MemIndex processes them.

A resumed conversation usually keeps its existing context. It does not receive the same startup history as a fresh session.

If no notes appear, use [Troubleshooting](troubleshooting.md). Read [Privacy](privacy.md) before recording sensitive work.
