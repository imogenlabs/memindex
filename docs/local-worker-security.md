# Local worker security

| Field | Value |
|---|---|
| Document | local-worker-security.md |
| Audience | Operator, Developer |
| Topic type | Concept |
| Applies to | MemIndex built from the source commit 5ba69b03 |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This document describes the checks that protect the local worker from web pages and other processes on the same computer. It does not describe MemIndex hosting.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Worker | The local MemIndex HTTP process. |
| Origin | The browser header that names the page that sent a request. |
| Install secret | A random value that the worker creates once. Local tools send it with each write request and each read of memory. |

The full definitions are in [glossary.md](glossary.md).

## 3. Why the checks exist

The worker is a web server on the computer of the user. A web page that the user opens MAY try to send requests to it.

## 4. Request checks

Requests with the method OPTIONS skip these checks. A GET or HEAD request skips them unless it goes to `/api/*`, `/v1/*` or `/stream`; those reads MUST send the install secret (check 2 below) and need no trusted origin. `/api/health`, `/api/readiness` and `/api/ready` stay open: they tell only whether the worker runs. Every other request MUST pass both checks.

1. **Trusted origin.** The `Host` header MUST be a name that the worker trusts: a loopback name, the own address of the worker, or a name that the user allows. If the request has an `Origin` header, it MUST be the page of the worker itself or a value in `MEMINDEX_ALLOWED_ORIGINS`. If not, the worker answers 403.
2. **Install secret.** The request MUST send the secret in the `X-Memindex-Secret` header. The worker compares it in constant time. A missing or wrong secret gets 401.

## 5. The install secret

1. The secret is 32 random bytes, written as hexadecimal text.
2. The worker creates it once and keeps it in the file `worker-secret` in the data folder.
3. The worker MUST refuse to read the file unless it is a regular file, owned by the current user, with no group or other permissions.
4. Local tools read the file. A web page cannot.

## 6. The worker proves who it is before a tool trusts it

The worker listens on a TCP port that another account on the same computer can work out. If the worker is not running (after a restart, a crash or before the first session), a program of that other account MAY take the port and wait. A tool that sent it the secret, or the notes of a session, would hand them over.

So a tool first asks the listener to prove that it holds the install secret, without ever sending the secret itself:

1. The tool picks 32 random bytes, writes them as hexadecimal text and sends them as `GET /api/health?challenge=<value>`.
2. The worker answers with the field `proof`: HMAC-SHA256 of `memindex-worker-identity:<value>`, keyed by the install secret.
3. The tool computes the same value from the `worker-secret` file of its own data folder and compares the two in constant time.
4. Only a listener that gave the right proof gets the secret and the notes. The tool remembers a proven worker for one second, so a hook asks once, and asks again after that or after any connection error.

A proof made with the secret of another data folder does not match, so a tool also never writes into a worker that belongs to another data folder. A listener that cannot prove itself gets nothing. Hooks keep their notes in the hook spool and send them once the real worker answers; the log says `did not prove it is this install's worker` once per process.

The check covers hook and MCP requests, the readiness wait, a standby that takes over the port during an update, `status`, `stop` and `restart`, and the viewer link, which carries the secret only after the worker on that port proved itself (a link that names `localhost` is pinned to the loopback address that answered). A printed link can still be opened later, when another program may hold the port; open the viewer with `npx memindex viewer` to get a fresh link. `stop` and `restart` also accept the worker that the PID file in the data folder names, so a worker from before this check can still be stopped.

A worker from before this check gives no proof. The first hook of a newer plugin replaces it, as with any older worker. With `MEMINDEX_WORKER_AUTOSTART=false`, restart that worker yourself after an update.

## 7. Network binding

By default the worker binds to `127.0.0.1` only. **WARNING:** Binding it to other addresses exposes it to the network. Do this only on purpose.

## 8. Source

`src/services/worker/http/worker-access-auth.ts`, `src/shared/worker-auth.ts`.
