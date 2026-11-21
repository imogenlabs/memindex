# Session deletions during snapshot recovery

Snapshot recovery merges the final cloud projection in one transaction. It first
copies the projection's `deleted_sessions` barriers and removes matching snapshot
sessions, memories, prompts, tool history and pending live uploads. Session identity
matches by platform and content session ID, or by memory session ID. Other platforms
and unrelated pending work remain intact. The barrier and recovered cursor commit
together; a later pull or import cannot recreate the deleted session.

Recovery uses final tombstones only. Missing content does not prove that a session
was deleted, and a final live session without a tombstone is not inferred deleted.
Existing local deletion barriers remain in place even when absent from the cloud
projection. Conflicting memory identities or orphan prompts whose platform cannot
be proved from their current immutable upload leave recovery paused, with no cursor
advance or partial deletion. A platform-less orphan cannot safely be assigned to a
session when another platform can use the same content ID.


The current cloud wire protocol supports `set_title`, `set_prompt_session` and
`remap_project` mutations. It does not carry session deletion or recreation
identities: the session deletion route sends individual content tombstones. Those
keep published memories deleted after snapshot restore and pull, but cannot convey
the parent session barrier, including for an empty session. Supporting that transport
requires a coordinated protocol change in the separate cloud hub. Recovery must not
invent session deletions from individual content deletions or send a mutation the
hub rejects.
