# Antigravity CLI plugin format

MemIndex ships a native plugin at `plugin/`. Generate its manifest, hooks and
MCP configuration with `node scripts/sync-plugin-manifests.js`. The npm package
includes all three generated files and the existing runtime and skills.

## Schema

The [official manifest schema](https://www.agy.dev/docs/plugins/) defines a
required string `name` and optional string `description`; other properties are
not part of that schema. Names contain letters, digits, hyphens or underscores.
MemIndex derives both fields from `package.json`. It does not add Claude-style
component paths, author, repository or version fields.

```json
{
  "name": "memindex",
  "description": "Memory compression system for Claude Code - persist context across sessions"
}
```

Components are discovered by fixed paths relative to the plugin root:

| Path | Format |
| --- | --- |
| `plugin.json` | Native identity manifest above. |
| `mcp_config.json` | `{"mcpServers":{"mcp-search":{"command":"node","args":["-e","<bootstrap>"]}}}`. |
| `hooks.json` | Named hook map: `{"memindex":{"PreInvocation":[<handler>],"PostToolUse":[{"matcher":"*","hooks":[<handler>]}],...}}`. |
| `skills/<name>/SKILL.md` | Markdown with YAML `name` and `description` frontmatter. |

A hook handler contains `type: "command"`, a shell `command` string, and a
`timeout` in seconds (180 for first-use dependency preparation on
`PreInvocation`, 30 for other events). `PreInvocation` dispatches to the
`session-init-context` handler (it records the prompt once per turn and injects context); `PostToolUse` and `PostInvocation` dispatch to
`observation`; `Stop` dispatches to `summarize`. Tool events use matcher groups;
invocation and stop events use direct handler arrays. This packaging change
preserves the existing event selection.

In agy 1.2.7, local installation stages files under
`~/.gemini/config/plugins/memindex/` and tracks the three component types in
`~/.gemini/config/import_manifest.json`. No global hooks or MCP configuration
needs to be rewritten. The native installer copies `${extensionPath}` literally,
so the launchers resolve that installed directory with Node's `os.homedir()`.
The hook command keeps its JavaScript expression in one whitespace-free argument
for the command tokenization documented by MemIndex's existing installer. No
shell quoting is needed. The hook bootstrap runs the existing Bun runner and worker with the
`antigravity-cli` adapter. The context hook first runs dependency preparation.
The MCP bootstrap loads the staged `scripts/mcp-server.cjs` through Node.

## Isolated lifecycle check

Use a disposable HOME for every agy command during development. To keep uninstall
deletions inside the checkout, create the disposable directory there:

```sh
agy_test_home=$(mktemp -d "$PWD/.amem116-agy.XXXXXX")
HOME="$agy_test_home" agy plugin --help
HOME="$agy_test_home" agy plugin validate ./plugin
HOME="$agy_test_home" agy plugin install ./plugin
HOME="$agy_test_home" agy plugin list
HOME="$agy_test_home" agy --print /hooks --print-timeout 5s
HOME="$agy_test_home" agy plugin uninstall memindex
HOME="$agy_test_home" agy plugin list
```

`validate` and `install` must report **processed** for skills, MCP servers and
hooks; an overall `[ok]` can also describe a plugin whose components were all
skipped. Installation does not authenticate a Google account. A fresh HOME
requires sign-in before `/hooks`, `/mcp`, or a model session can prove runtime
registration. `agy mcp list` in this version lists separately configured
servers and does not show plugin-scoped servers.

The local install path is verified independently of curated-marketplace
publication. See [setup](public/antigravity-cli/setup.mdx) for user commands and
[Google's hook reference](https://www.agy.dev/docs/hooks/) for payloads.
