Deduplicate each `projectReadKeys` UNION arm with `SELECT DISTINCT` before sorting to avoid large SQLite temp-file spills on big projects.
