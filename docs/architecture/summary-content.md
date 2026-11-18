# Minimum content for generated summaries

The local observer stores a generated summary only when `investigated`,
`learned`, `completed`, or `notes` contains character data. Request titles and
future plans alone do not qualify. Notes-only summaries remain supported.
Comments, empty CDATA, whitespace, and element tags alone are not progress;
escaped examples and text inside CDATA count without changing parsed values.

A parseable summary without progress has already answered its request. The
response processor logs `missing_progress_content`, sets `lastSummaryStored`
to false, and confirms the claimed batch with a discarded outcome. It does
not retry inference, change providers, or wait for a memory-session identity.
The existing confirmation path preserves raw tool evidence, records tool
completion dispositions, and keeps live buffer deduplication. A failed
disposition write remains a durability gap; it does not replay paid inference.
Fresh work can continue and queued summary origin stays with its capture.

Init replies still store nothing and leave queued work untouched. Malformed
or entirely empty XML keeps the existing output-recovery behavior. Stored
summaries are not deleted or regenerated. Import and hosted APIs are outside
this local observer rule.
