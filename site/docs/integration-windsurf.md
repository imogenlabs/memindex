# Windsurf

MemIndex records work from Windsurf and writes past notes into a project rule file.

Open a terminal in the project you use with Windsurf. Run:

```bash
npx memindex@latest install --ide windsurf
```

Complete the shared choices in [Install](install.md). Restart Windsurf to load its new rules.

The installer merges MemIndex's event commands into `~/.codeium/windsurf/hooks.json`. It records prompts, code changes, commands, tool results, and Cascade replies.

Past notes go into `.windsurf/rules/memindex-context.md` inside the project. The file may start with a “No context yet” message. After work is recorded, MemIndex can update it with project history. Long history is shortened to fit the rule file.

The hook settings apply to your user account. The context file belongs to the project where you ran installation. Run the installer from another project to register that project's context file too.

To check recording, do a small task in Windsurf. Open the MemIndex viewer and look for notes from that project. Check that its context rule file has useful history after notes have been written.

This installer sets up capture and the rule file. It does not register a separate memory search server in Windsurf. Do not assume that seeing a search instruction in the rule file means search tools have been connected.

If Windsurf still shows only the placeholder, check that the local MemIndex service is running and that the task produced notes. See [Troubleshooting](troubleshooting.md).
