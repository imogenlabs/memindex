# MemIndex documentation

These guides describe the implementation in this checkout. The
[product docs](https://memindex.ai/docs) are maintained separately.

- Start with [installation](public/installation.mdx), [configuration](public/configuration.mdx) and [worker operations](production-guide.md).
- Server: [setup](server.md), [API](api.md), [containers](docker.md), [migration](migration-worker-to-server.md), [route parity](server-parity-map.md) and [storage boundaries](server-storage-boundary.md).
- Security and licensing: [worker authorization](local-worker-security.md), [server security](security.md), [license](license.md) and [source boundary](ip-boundary.md).
- Native capture: [integrations](native-harness-integrations.md), [prompt identity](native-prompt-identity.md), [capture compatibility](pi-native-capture.md) and [transcript configuration example](transcript-watch.example.json).
- Memory: [native note bridge](native-memory-bridge.md), [file history](public/file-read-gate.mdx), [redaction](public/usage/auto-redaction.mdx), [session continuity](public/usage/endless-mode.mdx), [ingest](public/usage/memory-ingest.mdx), [export](public/usage/export.mdx), [import](public/usage/import.mdx) and [transcript replay](public/usage/transcript-import.mdx).
- Provider setup: [app-server provider](codex-provider.md), [endpoint settings](public/usage/openai-compatible-provider.mdx), [key rotation](public/usage/multi-key-rotation.mdx), [quota fallback](public/usage/quota-fallback.mdx) and [gateway guides](public/configuration/).
- Agent setup notes live in [public/](public/), including the native integration and provider-specific guides. These files are not published as a documentation website from this repository.
- Implementation contracts: [recorded tool usage joins](RECEIPT-JOIN.md) and [decision records](adr/).
- Contributing: [CI](ci.md), [coverage and feature guards](coverage-gate.md) and [repository layout](repository-layout.md).
