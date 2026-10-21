# Troubleshooting

Start with the checks below. Keep your memory folder in place while you diagnose a problem.

## Check the local setup

```sh
npx memindex doctor
npx memindex status
```

Doctor checks the installed files, Bun, uv, and the local service. It reports the address it checked. Use that address instead of assuming a fixed port.

Read each row. “All required checks passed” does not prove that the background service is running. The Worker daemon check does not affect that final result.

## The background service is stopped

```sh
npx memindex start
```

If the service responds but needs a restart:

```sh
npx memindex restart
npx memindex doctor
```

Restart your agent after installing or changing its integration. See its [setup page](index.md#agent-integrations).

## Installed files or tools are missing

If doctor recommends repair:

```sh
npx memindex repair
npx memindex doctor
```

Repair can reinstall dependencies and supporting tools. On Windows, check the Git Bash row. Bun is needed to run MemIndex; uv supports local search by meaning.

## The viewer cannot save changes

Open the private **View memory** link printed by the installer in the tab you want to use. Opening the service address from doctor lets you browse, but does not authorize settings changes or deletion. Keep the private link out of anything you share.

## No new notes appear

1. Check that your agent supports automatic capture. Some connections only search existing memory.
2. Start a fresh session in the intended project after restarting the agent.
3. Check that the project is not excluded and the whole turn is not marked private.
4. Check the account or API key for the service that writes your notes.
5. Check its usage limit. A signed-in plan and an API account can have different limits.

Note-writing happens in the background. A working agent does not prove that notes have finished saving. Check the viewer for the expected project and session.

## Search misses something

Check the project and any filters first. Try a word you remember from the work. Look at recent notes in the viewer to see whether the work was captured.

Doctor can report failures in the local search service. If it says the search index is being rebuilt, results by meaning may be incomplete while that finishes. The saved database is separate from that index.

## A server connection fails

Check the server's address and whether your key is still valid. The agent needs a project setting as well as an address and key. The operator can check the server's `/healthz` address. A healthy HTTP service alone does not prove that its note-writing service or model access works.

Search-only connections use `/v1/mcp`. A refused request may mean the key lacks permission or belongs to a different project. A server-side limit can also pause writes.

Some capture failures fall back to the local service. That does not prove the memory reached the server. Check the expected server project before relying on it from another machine.

Pi and DeepSeek Harness use the local setup. See [hosting and plans](hosting-and-plans.md) for server limits.

## Ask for help

Send the command that failed, the exact error, your operating system, and the agent you use to [hello@memindex.ai](mailto:hello@memindex.ai).

Remove keys, private connection links, personal file paths, and work content from any output you share. Do not send your memory database or an export as a routine diagnostic.
