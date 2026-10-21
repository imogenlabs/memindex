# Local worker security

The worker is a web server on your own machine, so a web page you visit could try
to talk to it. Reads (GET, HEAD and OPTIONS) skip these checks. Every other request needs two
things (`src/services/worker/http/worker-write-auth.ts`):

1. **A trusted origin.** The `Host` header must be one the worker trusts
   (loopback names, its own address, or names you allow). If the request carries
   an `Origin`, it must be the worker's own page or one in
   `MEMINDEX_ALLOWED_ORIGINS`. Otherwise the worker answers 403.
2. **The install secret.** The request must send it in the `X-Memindex-Secret`
   header, compared in constant time. A missing or wrong secret gets a 401.

The secret is 32 random bytes in hex, created once and kept in the file
`worker-secret` in the data folder. The worker refuses to read it unless it is a
regular file, owned by you, with no group or other permissions
(`src/shared/worker-auth.ts`). Local tools read it from there; a web page cannot.

By default the worker binds to `127.0.0.1` only. Binding it to other addresses is
a setting you make on purpose.
