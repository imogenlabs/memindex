// SPDX-License-Identifier: Apache-2.0

// A promise that never resolves does not keep Node or Bun running: once no
// socket or timer is left, the process exits with code 0. The generation
// worker has no HTTP listener, and with no provider configured its Postgres
// connections go idle and close, so it exited every ~30 s and Docker restarted
// it forever (AMEM-15). A ref'd timer holds the event loop open until release.
export function holdProcessOpen(): () => void {
  const timer = setInterval(() => {}, 1 << 30);
  return () => clearInterval(timer);
}
