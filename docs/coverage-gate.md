# Coverage and feature gates

Two scripts guard test quality. Both run in CI.

## Coverage floors

`scripts/coverage-check.cjs` is the only place the floors live. It merges the
line coverage from every test shard, groups files by area (worker, server, hooks,
cli, sdk, storage, integrations, viewer, mcp, shared, and the Python hermes
package) and fails when an area, or the total, falls below its floor. A floor sits
a few points under what CI last measured. It is a floor, not a target: raise it in
the same change that earns the extra coverage. A file no test loads counts as 0%.

## Feature map

`scripts/feature-map.cjs` lists every HTTP route, CLI command, hook event, MCP
tool, installer and user setting by reading the code that registers it, and
reports whether at least one test names it. Naming is a heuristic: a test file
contains the route path, the quoted command, or the setting key. It shows a test
points at the feature, not that every branch runs.

A feature no test names must appear in `scripts/feature-map-allowlist.json`. A new
untested feature fails CI. The allowlist may only shrink, and it is currently
empty.
