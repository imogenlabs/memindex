/**
 * Base URL of the viewer as printed to users (live view, welcome hint, the
 * observer-health "Click to restart" link).
 *
 * `MEMINDEX_PUBLIC_URL` (env first, then the settings value) is the
 * browser-reachable address when the worker runs in a remote sandbox behind a
 * port-forward; empty or unset keeps the historical `http://localhost:<port>`.
 *
 * Dependency-free on purpose: hooks import `observer-health.ts`, which must not
 * drag in worker-utils' process-management tree just to format a URL.
 */
export function viewerBaseUrl(port: number | string, configuredPublicUrl: string | undefined): string {
  const publicUrl = (process.env.MEMINDEX_PUBLIC_URL ?? configuredPublicUrl ?? '').trim();
  return publicUrl ? publicUrl.replace(/\/+$/, '') : `http://localhost:${port}`;
}

/**
 * Over SSH the viewer's localhost address is on the remote machine, so the
 * printed link opens nothing on the user's laptop. Returns the tunnel command
 * that makes it work, or '' when it would not help (not an SSH session, or a
 * public URL is already configured). The viewer stays bound to loopback.
 *
 * `SSH_CONNECTION` is "<client ip> <client port> <server ip> <server port>".
 */
export function viewerSshTunnelHint(
  port: number | string,
  configuredPublicUrl: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  user: string = env.USER ?? env.USERNAME ?? '',
): string {
  if ((env.MEMINDEX_PUBLIC_URL ?? configuredPublicUrl ?? '').trim()) return '';
  const serverIp = (env.SSH_CONNECTION ?? '').trim().split(/\s+/)[2];
  if (!serverIp) return '';
  const target = user ? `${user}@${serverIp}` : serverIp;
  return `Over SSH? On your own machine run: ssh -L ${port}:localhost:${port} ${target}  then open http://localhost:${port}/`;
}
