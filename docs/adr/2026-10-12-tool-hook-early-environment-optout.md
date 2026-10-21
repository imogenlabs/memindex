# Honor tool-hook environment opt-outs before loading the runtime

## Context
Issue #4710 observes synchronous file-context startup cost even when its environment opt-out is set: the worker bundle loads before reading the flag. Existing opt-out switches have already defined which tool hooks may be skipped.

## Decision
Check those same `1` environment switches at the beginning of the generated POSIX launcher and the native Codex Windows Node launcher. Update committed hook commands from the existing build manifest. Preserve all lifecycle hooks and independent per-hook flags.

## Alternatives
Reading feature settings in a shell duplicates settings resolution and adds I/O. A new opt-out setting is unnecessary because these explicit environment switches already exist.

## Consequences
Disabled POSIX tool hooks start no Node or Bun process. The native Windows entry still needs Node but skips plugin resolution and the Bun/worker spawn. Hosts still start their registered hook. This addresses explicit environment opt-outs, not the broader request to make feature flags alter synchronous registration. No installed user plugin is changed by development checks.

## Validation
The early checks are present in `plugin/hooks/hooks.json` and `plugin/hooks/codex-hooks.json`; `scripts/build-hooks.js` owns their registrations. Historical local test totals are not current-checkout verification evidence. Run the applicable launcher and distribution checks in CI or on the approved build host.
