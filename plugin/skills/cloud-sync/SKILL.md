---
name: cloud-sync
description: Check or set up memindex cloud sync through MemIndex hosting. Use when the user says "set up cloud sync", "sync my memories", "cloud backup", "sync status", or wants their memory database synced between their own machines.
allowed-tools:
  - Bash
  - Read
  - AskUserQuestion
---

# Cloud Sync (MemIndex hosting)

The installed worker can sync through the MemIndex hosting hub. There is one
client, one durable operation log, and no separate sync daemon. The hub URL is
`https://memindex.ai`, the sync token is your MemIndex hosting key, and the user
id names your log on the hub. This skill checks status and explains which
settings turn sync on. To turn it on, the user runs
`npx memindex sync connect` in their own terminal (it reads the account key from
their settings file, or takes `--key`).

Sync is on only when all three of these are set in `~/.memindex/settings.json`:
`MEMINDEX_CLOUD_SYNC_TOKEN`, `MEMINDEX_CLOUD_SYNC_USER_ID` and
`MEMINDEX_CLOUD_SYNC_HUB_URL`. If any of them is blank, sync is off. A fresh
install leaves them blank.

**Security rule:** never ask the user to paste the sync token into this chat,
and never put it in a command you write, print it, put it in argv, or log it. A
secret pasted into a chat lands in the transcript, which memindex itself can
capture and sync. The user writes the token into
`~/.memindex/settings.json` (mode `0600`) themselves, in their own editor.

## 1. Check status

Resolve the worker port and query the always-registered status route:

```bash
WORKER_INSTALL="$(node -e '
  const fs = require("node:fs"), path = require("node:path");
  const home = require("node:os").homedir();
  const windows = process.platform === "win32";
  const expandHome = (p) => p === "~" ? home : (p.startsWith("~/") || (windows && p.startsWith("~\\"))) ? path.join(home, p.slice(2)) : p;
  const readSettings = (dir) => {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8").replace(/^\uFEFF/, ""));
      const env = doc?.env;
      const known = (key) => key.startsWith("MEMINDEX_") || key.startsWith("AGENT_MEM_");
      const raw = env && typeof env === "object" && !Array.isArray(env)
        && Object.keys(env).some(known) ? env : doc;
      const out = { ...raw };
      for (const key of Object.keys(raw || {})) {
        if (key.startsWith("AGENT_MEM_") && out["MEMINDEX_" + key.slice(10)] === undefined) out["MEMINDEX_" + key.slice(10)] = raw[key];
      }
      return out;
    } catch { return null; }
  };
  const defaultDir = path.join(home, ".memindex");
  const rawEnvDir = process.env.MEMINDEX_DATA_DIR;
  const configured = readSettings(defaultDir)?.MEMINDEX_DATA_DIR;
  const dataDir = expandHome(rawEnvDir || (typeof configured === "string" && configured) || defaultDir);
  const isAbsolute = (p) => windows ? path.win32.isAbsolute(p) : path.isAbsolute(p);
  // The worker and hooks read the port from MEMINDEX_DATA_DIR or ~/.memindex, without the redirect.
  const settingsDir = expandHome(rawEnvDir || defaultDir);
  let port = process.env.MEMINDEX_WORKER_PORT || (isAbsolute(settingsDir) ? readSettings(settingsDir)?.MEMINDEX_WORKER_PORT : null);
  const isIsolatedHome = () => {
    if (process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR) return true;
    const normalize = (p) => {
      const absolute = path.resolve(p), missing = [];
      let current = absolute;
      for (;;) {
        try { return path.join(fs.realpathSync.native(current), ...missing.reverse()); }
        catch {
          const parent = path.dirname(current);
          if (parent === current) return absolute;
          missing.push(path.basename(current));
          current = parent;
        }
      }
    };
    const root = normalize(require("node:os").tmpdir());
    const active = normalize(dataDir);
    return root !== normalize(home) && (active === root || active.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
  };
  // Non-isolated Windows workers ignore the home pin unless active settings or environment pin a port.
  if (windows && !isIsolatedHome() && isAbsolute(dataDir) && process.env.MEMINDEX_WORKER_PORT === undefined
      && process.env.AGENT_MEM_WORKER_PORT === undefined && readSettings(dataDir)?.MEMINDEX_WORKER_PORT === undefined) port = null;
  if (!port && isAbsolute(dataDir)) {
    if (windows) {
      const digest = require("node:crypto").createHash("sha256").update(path.win32.resolve(home).toLowerCase()).digest();
      port = 39000 + digest.readUInt32BE(0) % 500;
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "state", "worker-port.json"), "utf8").replace(/^\uFEFF/, ""));
        if (saved.defaultPort === port && Number.isInteger(saved.port) && saved.port >= 49000 && saved.port <= 65535) port = saved.port;
      } catch {}
    } else {
      const uid = typeof process.getuid === "function" ? process.getuid() : 77;
      port = 38700 + (((uid % 100) + 100) % 100);
    }
  }
  process.stdout.write(String(port || "") + "\n" + dataDir);
' 2>/dev/null)"
PORT="${WORKER_INSTALL%%$'\n'*}"
WORKER_DATA_DIR="${WORKER_INSTALL#*$'\n'}"
# Set MEMINDEX_SKILL_DIR to the absolute directory containing this SKILL.md.
# The helper checks the worker's identity before sending the install secret.
memcurl() { env ${WORKER_DATA_DIR:+MEMINDEX_DATA_DIR="$WORKER_DATA_DIR"} node "${MEMINDEX_SKILL_DIR:?Set the installed skill directory}/../worker-request.mjs" "$@"; }
memcurl "http://127.0.0.1:${PORT}/api/sync/status"
```

- `configured: true` and `hub.reachable: true` → the worker completed an
  authenticated `GET /v1/sync/status` against the hub. Report `deviceId`,
  pending counts, `lastFlushAt`, `lastError`, and the Hub head/checkpoint;
  stop unless the user asked to replace the connection.
- `configured: true` and `hub.reachable: false` → report `hub.error` and say
  the SyncHub connection is not verified. A zero pending count or
  `lastError: null` is not success because an empty queue performs no push.
- `configured: false` → continue.
- Connection refused, 404, or 503 immediately after restart → retry every
  three seconds for about 30 seconds before diagnosing the worker.

## 2. Connect

Sync runs through MemIndex hosting, so it needs a MemIndex hosting account. If
the user has none, say so plainly and stop: their memory stays on this machine
and keeps working without it.

Ask the user to make an account key at https://memindex.ai/v1/account (it is
shown once; a read-only or single-project key cannot sync), put it in
`~/.memindex/settings.json` as `MEMINDEX_SERVER_API_KEY` in their own editor,
and then run this in their own terminal:

```sh
npx memindex sync connect
```

It asks the hub whose key it is, saves the three sync settings, and restarts
the worker. `npx memindex sync connect --key <key>` also works, typed by the
user in their own terminal. Never collect the key in this chat, and never type
the three sync settings in by hand. The step-by-step guide is
https://memindex.ai/docs/sync-your-machines.

The worker mints and persists a device id on first start and defaults the device
name to the hostname (`MEMINDEX_CLOUD_SYNC_DEVICE_NAME` changes it).

## 3. Verify

Once the settings are saved, poll the status route every five seconds for up to
30 seconds. If the worker was not restarted, restart it first:

```bash
memcurl "http://127.0.0.1:${PORT}/api/admin/restart" POST
```

Success means `configured: true`, `hub.reachable: true`, and `lastError: null`.
The local route always makes an authenticated, read-only SyncHub status probe,
even when every pending count is zero; it never appends or advances sync state. Pending counts describe only
writes made after the SyncHub launch baseline; setup does not migrate a
pre-launch local corpus.

If `hub.reachable` is false, report `hub.error`. If `lastError` is non-null,
report it too, and suggest checking the three settings against the hub. Never
include the token.

## 4. Report

Report device id, pending counts, last successful flush, Hub reachability and
checkpoint, and any Hub/flush error. End with this privacy note:

> Cloud sync uploads your observation narratives and full prompt text to the
> sync hub you configured.
