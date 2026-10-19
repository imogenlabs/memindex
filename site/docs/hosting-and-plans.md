# Hosting and plans

Choose where your memory lives: on your computer, on a server you operate, or with managed hosting. See [pricing](/pricing) for plans and a 30-day trial.

## On your computer

Your computer runs MemIndex and stores the memory. You choose the model service that writes your notes. That service may charge you or count the work against your plan.

You can browse, search, export, and manage the memory you keep. Start with [installation](install.md).

## On your own server

A MemIndex server gives compatible agents on your machines one shared place to save and search memory. You operate the server, storage, and model service.

The server setup is beta. It uses a Postgres database and a separate service that writes notes. The container setup also needs Valkey to hold waiting work.

The operator must configure storage, model access, access keys, an HTTPS address, and backups. Choosing Server in the local installer does not start these services. A complete public deployment and first-owner guide is not available here. Ask your operator for verified connection instructions.

Some connection failures send capture back to the local service. Check the shared project to confirm that new memory reached the server. Local fallback does not guarantee later transfer.

Pi and DeepSeek Harness need the local Worker setup. OMP and OpenClaw also connect to the local worker. See [team memory](team-plan.md) for server access controls.

## Managed hosting

See [pricing](/pricing) for current plans, prices, and checkout links. Use the connection instructions supplied with your account.

| Plan | At the usage limit |
| --- | --- |
| Lite | Hosted note-writing pauses. No extra usage charges. |
| Pro | Hosted note-writing pauses. No extra usage charges. |
| Max | Note-writing continues. Extra usage is billed at cost. |

The pricing page does not give an absolute number of notes or tokens for an allowance. A usage multiplier is not a guaranteed number of sessions. Confirm billing details with MemIndex before choosing a plan.

Claude Cowork is Anthropic's desktop agent workspace. A verified MemIndex setup is not documented here. See [Cowork](integration-cowork.md) for its availability note.

For team arrangements or a setup question, contact [hello@memindex.ai](mailto:hello@memindex.ai). Read [privacy](privacy.md) before sending work to a server.
