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

Requests with the method OPTIONS skip these checks. A GET or HEAD request skips them unless it goes to `/api/*`, `/v1/*` or `/stream`; those reads MUST send the install secret (check 2 below) and need no trusted origin. `/api/health` and `/api/readiness` stay open. Every other request MUST pass both checks.

1. **Trusted origin.** The `Host` header MUST be a name that the worker trusts: a loopback name, the own address of the worker, or a name that the user allows. If the request has an `Origin` header, it MUST be the page of the worker itself or a value in `MEMINDEX_ALLOWED_ORIGINS`. If not, the worker answers 403.
2. **Install secret.** The request MUST send the secret in the `X-Memindex-Secret` header. The worker compares it in constant time. A missing or wrong secret gets 401.

## 5. The install secret

1. The secret is 32 random bytes, written as hexadecimal text.
2. The worker creates it once and keeps it in the file `worker-secret` in the data folder.
3. The worker MUST refuse to read the file unless it is a regular file, owned by the current user, with no group or other permissions.
4. Local tools read the file. A web page cannot.

## 6. Network binding

By default the worker binds to `127.0.0.1` only. **WARNING:** Binding it to other addresses exposes it to the network. Do this only on purpose.

## 7. Source

`src/services/worker/http/worker-access-auth.ts`, `src/shared/worker-auth.ts`.
