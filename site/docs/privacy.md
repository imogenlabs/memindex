# Privacy

MemIndex records agent activity so it can help in later sessions. Choose where that memory lives and what work you let it capture.

## What can be kept

Memory includes saved prompts, notes, and session summaries. Capture can also include tool inputs and results, filenames, project details, and session records. Endless Mode can write a local record of a Claude Code conversation.

With a local setup, these files live on your computer. This does not mean every step stays offline. Writing notes sends activity to the model service you choose, under that service's terms.

If that service cannot write notes, the local setup can send the work to a fallback service. The default fallback uses your Anthropic login or API key when available. To turn fallback off, add `"MEMINDEX_QUOTA_FALLBACK_PROVIDER": "off"` to your existing settings file. Fallback usage can have its own cost or plan limit.

With a server setup, activity and memory are sent to the server. Its note-writing service also sends work to its configured model provider. Ask your operator which provider receives that work.

## Mark content private

Private tags filter text from saved memory notes. They are not a general boundary for protecting secrets. Local pending files and the agent's own history may still hold the activity.

Wrap the text in a complete pair of tags:

```text
<private>
A temporary detail to leave out of saved notes.
</private>
```

MemIndex removes these blocks when it prepares captured text for memory. The tags do not hide text from the agent's current conversation or erase the agent's own saved conversation files. Always close the tag.

Treat the MemIndex data folder as sensitive, even when you use private tags.

## Leave out a project

The local capture settings support project exclusions. Add `MEMINDEX_EXCLUDED_PROJECTS` to the existing `~/.memindex/settings.json` object. Its value is a comma-separated list of folder patterns. For example:

```json
{
  "MEMINDEX_EXCLUDED_PROJECTS": "confidential-project"
}
```

This example matches a project folder by name. Add the entry to your settings; do not replace the whole file with the example. Exclusions stop new capture in supported paths. They do not erase earlier memory. Check your integration's behavior before working with sensitive material.

## Optional secret filtering

Automatic secret filtering is off by default. To turn it on, add this entry to the same settings file:

```json
{
  "MEMINDEX_REDACT_ENABLED": "true"
}
```

It replaces recognized secret patterns with a marker. It cannot recognize every secret. It does not encrypt your memory or clean an agent's own history. On a server, the operator configures this for the running services; it is not a separate setting for each team.

## Usage reporting

Usage reporting is off by default. The package ships without an analytics key. Sending reports requires both your own analytics key and an explicit choice to enable reporting.

Check or turn it off with:

```sh
npx memindex telemetry status
npx memindex telemetry disable
```

If enabled, reporting can include system details, counts, timings, and scrubbed error information. It is separate from sending work to the model that writes notes.

## Access and deletion

Keep server keys and private connection links out of public code and screenshots. Server access is limited by the key, team membership, and project. See [team memory](team-plan.md).

The local viewer lets you inspect memory and delete individual notes. Changes need the private viewer link printed by the installer; opening the service address alone does not authorize them. The server supports deleting a note and, for owners and admins, clearing a project's memory. Exports contain saved memory; store them privately.

Deleting memory is not a promise that all copies are gone. Agent histories, exports, pending files, and backups need separate care. Ask MemIndex how long hosted backups keep deleted data before relying on deletion for that purpose.

For account or privacy questions, contact [hello@memindex.ai](mailto:hello@memindex.ai).
