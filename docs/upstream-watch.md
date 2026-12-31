# Daily upstream watch

The upstream watch checks new fixes, security fixes, and performance changes
against MemIndex and opens GitHub issues for changes that may still apply.
One digest table lists every other change, including informational feature,
maintenance, already-present, and handled rows.

The comparison includes the local worker and the server in this repository,
including `src/server` and `src/storage/postgres`. The server no longer has a
separate source repository to check.

## Schedule and setup

`.github/workflows/upstream-watch.yml` is scheduled daily at 11:43 UTC on a
self-hosted Linux runner and can also be started from the Actions page. It
fetches upstream itself and compares it with this repository's `origin/main`.

The workflow uses the repository's `GITHUB_TOKEN` to read and write issues. It
needs `contents: read` and `issues: write`; no separate issue-tracker secret is
required. Set the optional `UPSTREAM_WATCH_NOTIFY` repository variable to a
GitHub login to mention that person when an applicable security fix is
reported. The workflow passes this value to the script as `WATCH_NOTIFY`.

Scheduled workflows run from the default branch. The daily watch starts after
the workflow is merged there and GitHub Actions is enabled. Check its run
history to confirm the first scheduled run completed.

## What the report means

Each report lists the commit, title, kind, result, and changed paths. Applicable
security fixes get their own issue with the
`security` and `priority: high` labels and a one-line alert. When a run would
open more than 15 issues, its security fixes share one issue per 100 instead.
Every other row goes into one digest issue per run. Oversized individual
findings are shortened in security issues and the digest. Every issue
references the complete `report.md` and `report.json`; workflow deliveries link
to the run's retained artifacts. The report files keep every changed path.

Kinds use conventional commit prefixes. Explicit `feat:` commits stay
informational in the digest, even when they mention security. Security classification requires
whole-word evidence in the title (including its type or scope), or an added
security changelog entry. Ordinary code diffs and commit bodies are not evidence.
Version bumps, changelog updates, docs, chores, CI, tests, and promotions never
count as security fixes or apply. Untyped changes are otherwise treated as fixes.

| Result | Meaning |
|---|---|
| applies | A matching subsystem exists, or a runtime change remains uncertain. Review and port it if needed. |
| handled | The upstream commit is in the handled ledger or is an ancestor of its inclusive baseline. No issue is opened for it. |
| already present | Every complete changed file, after name translation, equals the compared source and Git file mode. Deletions remain open for review because a missing path could have moved. |
| does not apply | No matching path or directory exists, and the commit changes no runtime paths. |

The watch translates upstream package and environment-variable names before
comparing source. Its static evidence is a review aid, not proof of equivalent
behavior. Unfamiliar source and configuration directories remain `applies` when
their counterpart is uncertain, including when no file of the same name exists.
Only unmatched paths under `docs`, `tests`, or `fixtures`, and unmatched root
text documents, can be dismissed by path alone. Different binary blobs remain
open for review. This favors extra review over silently missing a fix.

The scan writes these files to the selected output directory:

| File | Contents |
|---|---|
| `report.md` | The report as a Markdown table. |
| `report.json` | The same findings in machine-readable form. |
| `next-state.json` | The proposed checkpoint after delivery. |
| `delivery-plan.json` | High security count, digest row count, issue count, and any preflight refusal. |

The read-only `state` command writes the checkpoint and a snapshot of delivered
commit markers to `state.json`. `scan --state` uses them for its baseline and
preflight. The publisher creates a missing checkpoint after preflight and
delivery. Operational errors write `failure.md` when an output directory was
provided. Successful publication writes `delivered.json` after saving the
checkpoint. After publication, the workflow retains reports as artifacts for
90 days, including `delivered.json` on success or `failure.md` on error. Artifact
retention runs even when publication fails. The Markdown report also appears in
the run summary.

## Checkpoints and failures

A dedicated GitHub issue stores the last checked upstream commit. A new
checkpoint starts at the baseline in `scripts/upstream-watch-handled.txt`.
Later runs check every commit after the
checkpoint through the fetched upstream head, including commits that are only
listed as features.

The ledger's single `handled through <hash> <disposition>` entry covers that
commit and all its ancestors. The seeded baseline is `99f8bed82`, the history
sorted by hand on 17 Nov and during the server-fix work. Later entries record
upstream commits ported under different hashes or otherwise resolved. They
override the file comparison, including in explicit replays of older history.
Malformed or unknown entries fail the scan rather than ignoring the ledger.
Add an individually handled commit in one line, then commit the ledger change:

```sh
printf '%s\n' '<upstream-hash> ported in <local-hash>, or another short disposition' >> scripts/upstream-watch-handled.txt
```

`scan` and `state` accept `--handled <file>` for isolated fixtures. Without
`--from` or a saved state, `scan` also starts at the ledger baseline.

The publisher updates the checkpoint only after every applicable finding has
been delivered. Commit markers make issue updates safe to retry after partial
delivery. Workflow concurrency prevents two runs from updating the checkpoint
at once.

The API client spaces issue writes at least one second apart, following
[GitHub's guidance](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#pause-between-mutative-requests).
Both scan and publish preflight the remaining delivery. Daily scans exclude
already-delivered commit markers read by `state`; publication refreshes them
before its authoritative check. Report-only scans without saved state plan
delivery for every report row. A busy window never stops the run: past 15
planned issues, counting the digest and a missing checkpoint, the security fixes
are grouped, and a digest too long for one issue is delivered as a count with a
link to the full report. The preflight still refuses a delivery that would break
either limit after grouping, before opening any issue. Such a refusal does not
open a failure issue.
An API rejection stops delivery and preserves the checkpoint. Failure reporting
also avoids opening an extra issue when the planned delivery already uses the
15-issue budget.

Completed scans and successful deliveries exit with status `0`, including
when applicable security fixes need review. Their High issues retain the
one-line notification. Operational errors exit with status `1`, fail the run,
and are reported in a GitHub issue within the issue budget when the token
still permits issue writes. If the token itself is broken, the failed Actions
run and its logs are the failure signal; no script can post an issue with rejected credentials.

Do not edit the checkpoint to get past a failed run. Fix the reported cause and
rerun the job. The saved checkpoint prevents an undelivered window from being
skipped.

## Replay a window

Use a complete upstream clone and a MemIndex checkout with an up-to-date
`origin/main`. A scan reads both repositories and writes only the output
directory; it does not publish issues or change the saved checkpoint.

```sh
node scripts/upstream-watch.cjs scan \
  --upstream /path/to/upstream \
  --target /path/to/memindex \
  --target-ref origin/main \
  --from 99f8bed82 \
  --to HEAD \
  --paths src/server,src/storage/postgres \
  --out /tmp/upstream-watch-report
```

Scoped scans enumerate the complete commit window, then select commits whose
changed paths match a requested file or directory prefix. Branch changes remain
listed even when their merge discards them; merge changes use the first parent.

Omit `--paths` for the full comparison used by the daily job. Review the
retained report and planned issue counts. A missing clone, invalid revision,
unreadable source, or refused delivery returns a clear failure.

For a manual workflow replay, provide `from`, `paths`, or both. These runs
retain reports without publishing findings or advancing the daily checkpoint.
If only `paths` is supplied, the baseline is the ledger. A manual run with both
inputs empty performs the normal daily scan and publication.

## Jira

This watch publishes to GitHub issues. It does not create or update Jira
stories. A Jira adapter would need a Jira URL, account, API-token secret, and
configured routing from report areas to stories. No Jira credentials are
included or assumed.
