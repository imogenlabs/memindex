# Security Policy

## Supported versions

Only the latest release of MemIndex receives security fixes. Update to the latest release before you report a problem.

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a security problem.

Report it in one of two ways:

- Use **Report a vulnerability** on the Security tab of this repository. This opens a private advisory.
- Email **security@memindex.ai**.

Include the affected version, the steps to reproduce the problem, what an attacker gains and, if you have one, a suggested fix.

We acknowledge a valid report within 48 hours. We fix confirmed problems in the next release.

## Scope

This policy covers the MemIndex plugin and the software it ships: the hooks, the local worker, the command line, the viewer, the MCP server and the client side of MemIndex hosting.

A problem in a dependency belongs to that project. Tell us as well, so that we can update.

## Where your data lives

MemIndex keeps its database, search index, logs and settings in `~/.memindex/` on your own computer.

Local storage does not mean that no data leaves the computer.

- **Telemetry:** Usage analytics and redacted error reports go to MemIndex’s own PostHog project, identified by a random install UUID. Run `npx memindex telemetry disable` or set `DO_NOT_TRACK=1` to disable them.
- **Optional cloud sync:** When configured, MemIndex hosting receives observations, session summaries, user prompts. See [Cloud Sync](docs/public/cloud-sync.mdx) for details.

Observation text also leaves the computer through a provider or integration that you set up. The note-writing provider you choose receives the text of the work it summarizes. An embedding backend other than the built-in local one receives the text it indexes. Review `~/.memindex/settings.json` before you send sensitive work through a provider.

Content inside `<private>` tags is not stored.

## How the local worker is protected

- The worker listens on `127.0.0.1` by default.
- Every request that changes data must come from a trusted origin and must carry the install secret in the `X-Memindex-Secret` header.
- The install secret is 32 random bytes in the `worker-secret` file of the data folder. The worker refuses to read the file unless the current user owns it and no other user has permissions on it.

The full description is in [docs/local-worker-security.md](docs/local-worker-security.md).

## Rules for contributors

- Start child processes with an argument array and `shell: false`. Never build a command line from user input.
- Validate every value that comes from a user, a file or the network before you use it.
- Add a test for each new way an attacker could reach the code.
