Skip synchronous full-table `LIKE` substring fallback scans on the FTS5 keyword leg during hybrid relevance fusion so zero-match natural-language queries do not stall the worker event loop.
