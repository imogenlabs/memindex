Accepted session summaries now survive a worker restart without being stored twice. Interrupted paid requests are preserved for review instead of being sent again automatically.

Summaries saved for recovery now remove private-tag text and recognized secrets before they reach disk, using your configured secret-redaction settings. Recovery files and their folder have owner-only permissions.
