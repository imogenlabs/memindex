const FALLBACK_EXIT_MS = 3000;

export function finishWithExitCode(
  code: number,
  exit: (code: number) => void = (value) => process.exit(value),
  fallbackMs = FALLBACK_EXIT_MS,
  target: { exitCode?: number | string | null } = process,
): void {
  target.exitCode = code;
  setTimeout(() => exit(code), fallbackMs).unref();
}
