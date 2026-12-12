Make `MEMINDEX_WORKER_PORT` a file/environment-only setting (read-only in the viewer and ignored by `POST /api/settings`) so live saves cannot spawn a second worker on the same data directory.
