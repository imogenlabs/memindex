# Test home isolation

Run Bun tests from the repository root so `bunfig.toml` loads `tests/preload.ts`.
The preload gives the process a disposable `HOME` and `USERPROFILE` before
product modules discover installed integrations. It also makes `os.homedir()`
follow `HOME`, including on Bun versions that cache the account home at startup.
Child processes inherit this home unless their fixture supplies its own environment.
Agent config overrides pointing into the original home are cleared; overrides
pointing into a separate fixture are preserved.

Inherited data-directory overrides pointing into the account home are replaced
with the disposable run directory as well.

The original home is carried into test children in
`MEMINDEX_TEST_FORBIDDEN_HOME`. Do not clear it in a product test. The guard
refuses synchronous, callback, promise, stream, and Bun file writes there,
including atomic-write temporary files, normalized paths, hard-link sources,
and paths through symlinks. Open descriptors and promise file handles retain
their resolved paths so changing the working directory cannot hide a later
write or metadata change. A caught refusal still fails the test run's final guard check.
The existing delete guard continues to protect real paths.

The checkout root (derived from the preload's location), the run's disposable
directory, the OS temp directory, `TMPDIR`, `TMP`, `TEMP`, `RUNNER_TEMP`, and
`RUNNER_TOOL_CACHE` remain writable when they live inside the account home, as
on hosted runners. A root equal to or containing the account home cannot exempt
the home. Both the written path and its symlink-resolved destination must pass
the guard, so checkout or temp symlinks cannot expose account configs. Account
folders such as `.claude`, `.codex`, `.gemini`, `.agents`, and `.memindex` remain
protected outside these fixture roots.

Fixtures that change `HOME` must use a disposable directory and restore their
environment afterward. Never use an existing memory directory. Git fixture
commands should inherit the test environment so they do not load the account's
Git hooks or signing configuration.

The repair lifecycle fixture also supplies explicit migration `home`, `env`,
`cwd`, and `enterpriseDir` options. This keeps project and system-wide hook
discovery inside its temporary home while exercising the real migration code.

`bun test tests/test-isolation` exercises the guard against seeded fake account
configs and checks their contents and modification timestamps. It also runs the
original repair lifecycle test in a child process with that seeded account home.
For a full-suite check, seed a disposable home with `.gemini`, `.claude`, and
`.codex` configs, save a recursive listing with file hashes and modification
timestamps, run `HOME=<seeded-home> bun test tests --timeout 30000`, then compare the
same listing. Disable Bun's transpiler cache for that probe with
`BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`, so the runtime does not populate a cache
in the seeded account before the preload starts. Keep any required `TMPDIR`
setting on every test invocation.
