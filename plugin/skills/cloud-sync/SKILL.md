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
PORT="${MEMINDEX_WORKER_PORT:-$(node -e "const fs=require('fs'),p=require('path'),os=require('os');const uid=(typeof process.getuid==='function'?process.getuid():77);const fallback=String(38700+(uid%100));try{const s=JSON.parse(fs.readFileSync(p.join(os.homedir(),'.memindex','settings.json'),'utf-8'));process.stdout.write(String(s.MEMINDEX_WORKER_PORT||fallback));}catch{process.stdout.write(fallback);}" 2>/dev/null)}"
# Set MEMINDEX_SKILL_DIR to the absolute directory containing this SKILL.md.
# The helper checks the worker's identity before sending the install secret.
memcurl() { node "${MEMINDEX_SKILL_DIR:?Set the installed skill directory}/../worker-request.mjs" "$@"; }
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

## 2. Connect to your hub

Ask the user to open `~/.memindex/settings.json` in their own editor and set:

- `MEMINDEX_CLOUD_SYNC_HUB_URL` to the base URL of their hub,
- `MEMINDEX_CLOUD_SYNC_USER_ID` and `MEMINDEX_CLOUD_SYNC_TOKEN` to the user id
  and token their hub accepts.

Nothing secret is typed into this chat, and you do not collect the values
yourself. If the user has no hub, say plainly that sync needs one and stop:
their memories stay on this machine and keep working without it.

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
