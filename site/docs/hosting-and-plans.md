# Hosting and plans

Keep memory on your computer or connect compatible agents to a server you operate. Automated managed-hosting setup and billing are coming.

## On your computer

Your computer runs MemIndex and stores the memory. You choose the model service that writes your notes. That service may charge you or count the work against your plan.

You can browse, search, export, and manage the memory you keep. Start with [installation](install.md).

## On your own server

A MemIndex server gives compatible agents on your machines one shared place to save and search memory. You operate the server, storage, and model service.

The server setup is beta. It uses a Postgres database and a configured model service to write notes. The container setup also needs Valkey to hold waiting work and runs note-writing in a separate process.

The operator must configure storage, model access, access keys, an HTTPS address, and backups. Choosing Server in the local installer does not start these services. A complete public deployment and first-owner guide is coming. Ask your operator for verified connection instructions.

Some connection failures send capture back to the local service. Check the shared project to confirm that new memory reached the server. Local fallback does not guarantee later transfer.

Pi and DeepSeek Harness need the local Worker setup. OMP and OpenClaw also connect to the local worker. See [team memory](team-plan.md) for server access controls.

## Managed hosting

The [pricing page](/pricing) lists Lite, Pro, and Max. Automated account setup, plan billing, and plan-specific usage handling are coming. Installing MemIndex does not create a hosted account. Ask MemIndex for availability and verified connection instructions.

A configured server already supports access keys, usage metering, and optional usage caps. Those controls do not automatically apply the published hosting plans.

MemIndex support for Claude Cowork is coming. See [Cowork](integration-cowork.md) for its availability note.

For team arrangements or a setup question, contact [hello@memindex.ai](mailto:hello@memindex.ai). Read [privacy](privacy.md) before sending work to a server.
