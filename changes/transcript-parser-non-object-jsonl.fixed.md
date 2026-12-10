Backward JSONL transcript parsing now skips non-object JSON lines (`null`, primitives, and arrays) instead of crashing callers expecting an object entry.
