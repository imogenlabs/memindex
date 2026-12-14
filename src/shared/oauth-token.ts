import { execFile } from 'child_process';
import { promisify, parseEnv } from 'util';
import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'fs';
import { homedir, userInfo } from 'os';
import { join } from 'path';
import { paths, CLAUDE_CONFIG_DIR, DEFAULT_CLAUDE_CONFIG_DIR, expandTilde } from './paths.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { logger } from '../utils/logger.js';

const execFileAsync = promisify(execFile);

const KEYCHAIN_SERVICE_NAME = 'Claude Code-credentials';
const READ_TIMEOUT_MS = 5000;

const MACOS_KEYCHAIN_ACCOUNT_SAFE = /^[a-zA-Z0-9._-]+$/;
const MACOS_KEYCHAIN_ACCOUNT_FALLBACK = 'claude-code-user';

export function sanitizeMacOsKeychainAccount(username: string): string {
  return MACOS_KEYCHAIN_ACCOUNT_SAFE.test(username) ? username : MACOS_KEYCHAIN_ACCOUNT_FALLBACK;
}

export function resolveEffectiveClaudeConfigDir(settingValue?: string): string {
  const trimmed = settingValue?.trim();
  if (trimmed) return stripTrailingSep(expandTilde(trimmed));
  return stripTrailingSep(CLAUDE_CONFIG_DIR);
}

function stripTrailingSep(dir: string): string {
  const stripped = dir.replace(/[/\\]+$/, '');
  return stripped.length > 0 ? stripped : dir;
}

export interface ClaudeCredentialProfile {
  configDir: string;
  explicitConfigDir: boolean;
}

export function resolveClaudeCredentialProfile(settingValue?: string): ClaudeCredentialProfile {
  const configDir = resolveEffectiveClaudeConfigDir(settingValue);
  const explicitConfigDir = settingValue?.trim()
    ? configDir !== DEFAULT_CLAUDE_CONFIG_DIR
    : Boolean(process.env.CLAUDE_CONFIG_DIR);
  return { configDir, explicitConfigDir };
}

export function deriveMacKeychainServiceName(profile: ClaudeCredentialProfile): string {
  if (!profile.explicitConfigDir) return KEYCHAIN_SERVICE_NAME;
  const suffix = createHash('sha256').update(profile.configDir.normalize('NFC')).digest('hex').slice(0, 8);
  return `${KEYCHAIN_SERVICE_NAME}-${suffix}`;
}

const EXPIRY_GRACE_MS = 60_000;

export type OAuthTokenResult =
  | { kind: 'present'; token: string; source: 'keychain' | 'env-fallback' | 'credentials-file'; expiresAt?: number; requiresTokenInjection?: boolean }
  | { kind: 'expired'; reason: string; expiresAt?: number; loginEnded?: string }
  | { kind: 'absent'; reason: string };

interface ClaudeKeychainPayload {
  claudeAiOauth?: {
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
    scopes?: string[];
    loginEnded?: string;
  };
}

export function decodeJwtExpMs(token: string): number | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payloadB64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf-8'));
    if (typeof payload.exp === 'number') {
      return payload.exp * 1000;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isExpired(expiresAtMs: number | undefined): boolean {
  if (expiresAtMs === undefined) return false;
  return expiresAtMs + EXPIRY_GRACE_MS < Date.now();
}

function resolveMacOsKeychainAccounts(username?: string): string[] {
  const candidates: string[] = [];
  const push = (value: string | undefined) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };

  if (username !== undefined) {
    push(sanitizeMacOsKeychainAccount(username));
    push(MACOS_KEYCHAIN_ACCOUNT_FALLBACK);
    push(username);
    return candidates;
  }

  const envUser = process.env.USER?.trim() || undefined;
  const osUser = userInfo().username;
  const primaryRaw = envUser || osUser;
  push(sanitizeMacOsKeychainAccount(primaryRaw));
  if (osUser && osUser !== primaryRaw) {
    push(sanitizeMacOsKeychainAccount(osUser));
  }
  push(MACOS_KEYCHAIN_ACCOUNT_FALLBACK);
  push(primaryRaw);
  push(osUser);
  return candidates;
}

export async function readMacOsKeychain(
  serviceName: string,
  execImpl: typeof execFileAsync = execFileAsync,
  username?: string,
): Promise<OAuthTokenResult> {
  const [primary, ...alternates] = resolveMacOsKeychainAccounts(username);
  let result = await readMacOsKeychainAccount(serviceName, primary, execImpl, true);
  if (result.kind === 'present') return result;

  for (const alternate of alternates) {
    const alternateResult = await readMacOsKeychainAccount(serviceName, alternate, execImpl, false);
    if (alternateResult.kind === 'present') {
      logger.info('OAUTH', 'macOS keychain login found under alternate account', {
        service: serviceName,
        account: alternate,
      });
      return alternateResult;
    }
    if (result.kind === 'absent' && alternateResult.kind === 'expired') result = alternateResult;
  }
  return result;
}

async function readMacOsKeychainAccount(
  serviceName: string,
  account: string,
  execImpl: typeof execFileAsync,
  logFailure: boolean,
): Promise<OAuthTokenResult> {
  let stdout: string;
  try {
    ({ stdout } = await execImpl(
      'security',
      ['find-generic-password', '-s', serviceName, '-a', account, '-w'],
      { timeout: READ_TIMEOUT_MS, windowsHide: true },
    ));
  } catch (error) {
    const absent = (failure: unknown): OAuthTokenResult => {
      const err = failure instanceof Error ? failure : new Error(String(failure));
      if (logFailure) {
        logger.warn('OAUTH', 'macOS keychain lookup failed', { service: serviceName, account }, err);
      } else {
        logger.debug('OAUTH', 'macOS keychain alternate account lookup failed', { service: serviceName, account }, err);
      }
      return {
        kind: 'absent',
        reason: `macOS keychain lookup failed for service "${serviceName}" (account=${account}): ${err.message}`,
      };
    };
    const code = (error as { code?: unknown } | null)?.code;
    const stderr = (error as { stderr?: unknown } | null)?.stderr;
    const diagnostic = typeof stderr === 'string' ? stderr : Buffer.isBuffer(stderr) ? stderr.toString('utf8') : '';
    const message = error instanceof Error ? error.message : String(error);
    const isItemNotFound =
      code === 44 ||
      /could not be found in the keychain|item not found/i.test(`${diagnostic}\n${message}`);
    if (!isItemNotFound) return absent(error);

    // Desktop workers can inherit a search list that omits the login keychain.
    try {
      ({ stdout } = await execImpl(
        'security',
        ['find-generic-password', '-s', serviceName, '-a', account, '-w', join(homedir(), 'Library', 'Keychains', 'login.keychain-db')],
        { timeout: READ_TIMEOUT_MS, windowsHide: true },
      ));
    } catch (loginKeychainError) {
      return absent(loginKeychainError);
    }
  }
  const item = `macOS keychain service "${serviceName}", account=${account}`;
  const raw = stdout.trim();
  if (!raw) {
    return { kind: 'absent', reason: `macOS keychain returned an empty value (${item})` };
  }
  const result = parseKeychainPayload(raw);
  return result.kind === 'present' ? result : { ...result, reason: `${result.reason} (${item})` };
}

export const WINDOWS_CRED_SHIM_ERROR_MARKER = '__MEMINDEX_CRED_SHIM_ERROR__';

export function buildWindowsCredentialScript(username: string): string {
  const psSafeUsername = username.replace(/'/g, "''");
  return `
    $ErrorActionPreference = 'SilentlyContinue'
    $candidates = @('Claude Code-credentials', 'Claude Code:credentials', 'Claude Code-credentials:${psSafeUsername}')
    try {
      Add-Type -Namespace MemIndex -Name CredApi -MemberDefinition @"
      [DllImport("Advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
      public static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr CredentialPtr);
      [DllImport("Advapi32.dll", SetLastError=true)]
      public static extern void CredFree(IntPtr cred);
      [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
      public struct CREDENTIAL {
        public uint Flags; public uint Type; public string TargetName; public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize; public IntPtr CredentialBlob;
        public uint Persist; public uint AttributeCount; public IntPtr Attributes;
        public string TargetAlias; public string UserName;
      }
"@ -ErrorAction Stop
    } catch {
      Write-Output "${WINDOWS_CRED_SHIM_ERROR_MARKER} $($_.Exception.Message)"
      exit 0
    }
    foreach ($t in $candidates) {
      $ptr = [IntPtr]::Zero
      $ok = [MemIndex.CredApi]::CredRead($t, 1, 0, [ref]$ptr)
      if ($ok) {
        $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [Type][MemIndex.CredApi+CREDENTIAL])
        $bytes = New-Object byte[] $cred.CredentialBlobSize
        [System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
        [MemIndex.CredApi]::CredFree($ptr) | Out-Null
        [System.Text.Encoding]::Unicode.GetString($bytes)
        exit 0
      }
    }
    exit 0
  `.trim();
}

async function readWindowsCredentialManager(
  execImpl: typeof execFileAsync = execFileAsync,
): Promise<OAuthTokenResult> {
  const psScript = buildWindowsCredentialScript(userInfo().username);

  let stdout: string;
  try {
    ({ stdout } = await execImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: READ_TIMEOUT_MS, windowsHide: true },
    ));
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('OAUTH', 'Windows Credential Manager read failed', { service: KEYCHAIN_SERVICE_NAME }, err);
    return {
      kind: 'absent',
      reason: `Windows Credential Manager read failed: ${err.message}`,
    };
  }
  const raw = stdout.trim();
  if (raw.startsWith(WINDOWS_CRED_SHIM_ERROR_MARKER)) {
    const detail = raw.slice(WINDOWS_CRED_SHIM_ERROR_MARKER.length).trim();
    logger.warn('OAUTH', 'Windows Credential Manager shim failed to compile', {
      service: KEYCHAIN_SERVICE_NAME,
      detail,
    });
    return {
      kind: 'absent',
      reason: `Windows Credential Manager could not be queried: the CredRead shim failed to compile (${detail})`,
    };
  }
  if (!raw) {
    return { kind: 'absent', reason: 'Windows Credential Manager has no entry for "Claude Code-credentials"' };
  }
  return parseKeychainPayload(raw);
}

export async function readLinuxLibsecret(
  execImpl: typeof execFileAsync = execFileAsync,
): Promise<OAuthTokenResult> {
  const account = userInfo().username;
  let stdout: string;
  try {
    ({ stdout } = await execImpl(
      'secret-tool',
      ['lookup', 'service', KEYCHAIN_SERVICE_NAME, 'account', account],
      { timeout: READ_TIMEOUT_MS, windowsHide: true },
    ));
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.debug('OAUTH', 'Linux libsecret lookup failed', { service: KEYCHAIN_SERVICE_NAME, account }, err);
    return {
      kind: 'absent',
      reason: `Linux libsecret lookup failed: ${err.message}`,
    };
  }
  const raw = stdout.trim();
  if (!raw) {
    return { kind: 'absent', reason: 'Linux libsecret returned empty value for "Claude Code-credentials"' };
  }
  const result = parseKeychainPayload(raw);
  // Claude Code reads its credentials file on Linux, never this legacy store.
  return result.kind === 'present' ? { ...result, requiresTokenInjection: true } : result;
}

export function readClaudeCredentialsFile(configDir: string): OAuthTokenResult {
  const credentialsPath = join(configDir, '.credentials.json');
  if (!existsSync(credentialsPath)) {
    return { kind: 'absent', reason: `No credentials file at ${credentialsPath}` };
  }
  let raw: string;
  try {
    raw = readFileSync(credentialsPath, 'utf-8');
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.debug('OAUTH', 'Failed to read credentials file', { credentialsPath }, err);
    return { kind: 'absent', reason: `Could not read ${credentialsPath}: ${err.message}` };
  }
  const parsed = parseKeychainPayload(raw.trim());
  if (parsed.kind === 'present') {
    logger.debug('OAUTH', 'OAuth token read from credentials file', { credentialsPath, expiresAt: parsed.expiresAt });
    return { ...parsed, source: 'credentials-file' };
  }
  logger.debug('OAUTH', 'Credentials file unusable, falling through', { credentialsPath, reason: parsed.reason });
  return parsed;
}

function parseKeychainPayload(raw: string): OAuthTokenResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (raw.startsWith('sk-ant-') || raw.split('.').length === 3) {
      const expFromJwt = decodeJwtExpMs(raw);
      if (isExpired(expFromJwt)) {
        return {
          kind: 'expired',
          reason: 'Bare keychain token has expired JWT exp claim',
          expiresAt: expFromJwt,
        };
      }
      return { kind: 'present', token: raw, source: 'keychain', expiresAt: expFromJwt };
    }
    return { kind: 'absent', reason: 'Keychain payload is neither JSON nor a recognized token shape' };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { kind: 'absent', reason: 'Credential payload is not a JSON object' };
  }
  const payload = parsed as ClaudeKeychainPayload;

  const login = payload.claudeAiOauth;
  if (!login || typeof login !== 'object') {
    return { kind: 'absent', reason: 'The credential store holds no Claude Code login (no claudeAiOauth entry)' };
  }
  const accessToken = login.accessToken;
  const expiresAt = login.expiresAt;
  const loginEnded = typeof login.loginEnded === 'string' && login.loginEnded
    ? login.loginEnded
    : accessToken === '' && login.refreshToken === '' ? 'tokens cleared' : undefined;
  if (loginEnded) {
    return {
      kind: 'expired',
      reason: `The Claude Code login stored in this credential store has ended (loginEnded=${loginEnded})`,
      loginEnded,
    };
  }

  if (typeof accessToken !== 'string' || !accessToken) {
    return { kind: 'absent', reason: 'Keychain payload has no claudeAiOauth.accessToken field' };
  }

  const effectiveExpiresAt = expiresAt ?? decodeJwtExpMs(accessToken);

  if (isExpired(effectiveExpiresAt)) {
    return {
      kind: 'expired',
      reason: 'The Claude Code login in the credential store has expired',
      expiresAt: effectiveExpiresAt,
    };
  }

  return { kind: 'present', token: accessToken, source: 'keychain', expiresAt: effectiveExpiresAt };
}

function readSidecarExpiresAt(): number | undefined {
  const sidecarPath = join(paths.dataDir(), 'oauth-token-meta.json');
  if (!existsSync(sidecarPath)) return undefined;
  try {
    const raw = readFileSync(sidecarPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (typeof parsed.expiresAt === 'number') return parsed.expiresAt;
  } catch {
  }
  return undefined;
}

export function readEnvFileOAuthToken(): string | undefined {
  try {
    const file = process.env.MEMINDEX_ENV_FILE ?? paths.envFile();
    if (!existsSync(file)) return undefined;
    const token = parseEnv(readFileSync(file, 'utf-8')).CLAUDE_CODE_OAUTH_TOKEN?.trim();
    return token || undefined;
  } catch {
    return undefined;
  }
}

/** A `.env` snapshot read once by the caller (see buildIsolatedEnvWithFreshOAuth). */
export interface EnvFileOAuthSnapshot { CLAUDE_CODE_OAUTH_TOKEN?: string }

export function readEnvOAuthToken(envSnapshot?: EnvFileOAuthSnapshot): OAuthTokenResult {
  const processToken = process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  // With a snapshot, the token comes from the same .env read as the request's
  // credential identity, never from a second read that may see a newer file.
  const fileToken = processToken ? undefined
    : envSnapshot ? envSnapshot.CLAUDE_CODE_OAUTH_TOKEN?.trim() || undefined
    : readEnvFileOAuthToken();
  const envToken = processToken || fileToken;
  if (!envToken) {
    return { kind: 'absent', reason: 'CLAUDE_CODE_OAUTH_TOKEN is not set in the environment or in the data folder .env' };
  }
  const where = fileToken ? 'the data folder .env' : 'the environment';
  const sidecarExpiresAt = fileToken ? undefined : readSidecarExpiresAt();
  const jwtExpiresAt = decodeJwtExpMs(envToken);
  const effectiveExpiresAt = sidecarExpiresAt ?? jwtExpiresAt;

  if (isExpired(effectiveExpiresAt)) {
    return {
      kind: 'expired',
      reason: `CLAUDE_CODE_OAUTH_TOKEN in ${where} expired`,
      expiresAt: effectiveExpiresAt,
    };
  }

  return {
    kind: 'present',
    token: envToken,
    source: 'env-fallback',
    expiresAt: effectiveExpiresAt,
  };
}

async function readStoredClaudeCredential(
  profile: ClaudeCredentialProfile,
  execImpl: typeof execFileAsync,
): Promise<OAuthTokenResult> {
  if (process.platform === 'darwin') {
    const keychainResult = await readMacOsKeychain(deriveMacKeychainServiceName(profile), execImpl);
    if (keychainResult.kind === 'present') return keychainResult;
    const fileResult = readClaudeCredentialsFile(profile.configDir);
    if (fileResult.kind === 'present') return fileResult;
    if (keychainResult.kind === 'expired') return keychainResult;
    if (fileResult.kind !== 'absent') return fileResult;
    return { kind: 'absent', reason: `${keychainResult.reason}; ${fileResult.reason}` };
  }

  const fileResult = readClaudeCredentialsFile(profile.configDir);
  if (fileResult.kind !== 'absent') return fileResult;

  let legacyStoreResult: OAuthTokenResult;
  switch (process.platform) {
    case 'win32':
      legacyStoreResult = await readWindowsCredentialManager(execImpl);
      break;
    case 'linux':
      legacyStoreResult = await readLinuxLibsecret(execImpl);
      break;
    default:
      return { kind: 'absent', reason: `Unsupported platform: ${process.platform} has no OS credential store; ${fileResult.reason}` };
  }
  if (legacyStoreResult.kind !== 'absent') return legacyStoreResult;
  return { kind: 'absent', reason: `${fileResult.reason}; ${legacyStoreResult.reason}` };
}

const lastStoredLoginByProfile = new Map<string, boolean>();

export function hasObservedStoredClaudeLogin(): boolean {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const credentialProfile = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);
  return lastStoredLoginByProfile.get(credentialProfile.configDir) === true;
}

export function resetObservedStoredClaudeLoginForTests(): void {
  lastStoredLoginByProfile.clear();
}

export async function readClaudeOAuthToken(
  execImpl: typeof execFileAsync = execFileAsync,
  envSnapshot?: EnvFileOAuthSnapshot,
): Promise<OAuthTokenResult> {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const credentialProfile = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);

  const storedResult = await readStoredClaudeCredential(credentialProfile, execImpl);
  lastStoredLoginByProfile.set(credentialProfile.configDir, storedResult.kind === 'present');
  if (storedResult.kind === 'present') return storedResult;

  const envResult = readEnvOAuthToken(envSnapshot);
  if (envResult.kind === 'present') return envResult;

  if (storedResult.kind === 'expired') return storedResult;
  if (envResult.kind === 'expired') return envResult;
  return storedResult;
}

export function writeStaleMarker(reason: string): void {
  try {
    const dir = paths.dataDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const markerPath = join(dir, 'oauth-stale.marker');
    writeFileSync(markerPath, reason, { encoding: 'utf-8', mode: 0o600 });
  } catch (error) {
    logger.warn('OAUTH', 'Failed to write oauth-stale marker', {}, error instanceof Error ? error : new Error(String(error)));
  }
}

export function clearStaleMarker(): void {
  try {
    const markerPath = join(paths.dataDir(), 'oauth-stale.marker');
    if (existsSync(markerPath)) {
      unlinkSync(markerPath);
    }
  } catch {
  }
}

export function readStaleMarker(): string | undefined {
  try {
    const markerPath = join(paths.dataDir(), 'oauth-stale.marker');
    if (!existsSync(markerPath)) return undefined;
    return readFileSync(markerPath, 'utf-8');
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('OAUTH', 'Failed to read oauth-stale marker', {}, err);
    return undefined;
  }
}
