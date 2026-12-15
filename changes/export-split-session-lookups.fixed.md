Split large `/api/sdk-sessions/batch` lookups in `scripts/export-memories.ts` at the worker JSON body size limit and merge deduplicated sessions newest-first.
