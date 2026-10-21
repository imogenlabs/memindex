# Coverage and feature gates reference

| Field | Value |
|---|---|
| Document | coverage-gate.md |
| Audience | Developer |
| Topic type | Reference |
| Applies to | MemIndex built from the source commit 5ba69b03 |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This document describes the two scripts that guard test quality: `scripts/coverage-check.cjs` and `scripts/feature-map.cjs`. Both run in CI.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Floor | The lowest line coverage that an area MAY have. |
| Area | A group of files: worker, server, hooks, cli, sdk, storage, integrations, viewer, mcp, shared, and the Python hermes package. |
| Feature | One HTTP route, CLI command, hook event, MCP tool, installer or user setting. |
| Allowlist | The file `scripts/feature-map-allowlist.json`. It lists features that no test names. |

The full definitions are in [glossary.md](glossary.md).

## 3. Coverage floors

1. `scripts/coverage-check.cjs` is the only place where the floors are set.
2. The script merges the line coverage of the four test shards and groups the files by area.
3. The script fails when an area, or the total, is below its floor.
4. A floor sits a few points under the last measured value. It is a floor, not a target. Raise it in the same change that adds the coverage.
5. A file that no test loads counts as 0%.

## 4. Feature map

1. `scripts/feature-map.cjs` reads the code that registers each feature and lists it.
2. For each feature, the script reports whether at least one test names it. A test names a route when it contains the path, a command when it contains the quoted name, and a setting when it contains the key.
3. A feature that no test names MUST be in the allowlist. A new untested feature fails CI.
4. The allowlist MUST only get shorter. It is empty now.

**NOTE:** Naming is a heuristic. It shows that a test points at the feature. It does not show that every branch runs.

## 5. Source

`scripts/coverage-check.cjs`, `scripts/feature-map.cjs`, `scripts/feature-map-allowlist.json`.
