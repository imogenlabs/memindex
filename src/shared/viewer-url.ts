export function viewerBaseUrl(port: number | string, configuredPublicUrl: string | undefined): string {
  const publicUrl = (process.env.MEMINDEX_PUBLIC_URL ?? configuredPublicUrl ?? '').trim();
  return publicUrl ? publicUrl.replace(/\/+$/, '') : `http://localhost:${port}`;
}

export function viewerSshTunnelHint(
  port: number | string,
  configuredPublicUrl: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  user: string = env.USER ?? env.USERNAME ?? '',
): string {
  if ((env.MEMINDEX_PUBLIC_URL ?? configuredPublicUrl ?? '').trim()) return '';
  const [, , serverIp, sshPort] = (env.SSH_CONNECTION ?? '').trim().split(/\s+/);
  if (!serverIp) return '';
  const target = user ? `${user}@${serverIp}` : serverIp;
  const portFlag = sshPort && sshPort !== '22' ? ` -p ${sshPort}` : '';
  return `Over SSH? On your own machine run: ssh -L ${port}:localhost:${port}${portFlag} ${target}  (use the address you normally ssh to if this one differs) then open http://localhost:${port}/`;
}
