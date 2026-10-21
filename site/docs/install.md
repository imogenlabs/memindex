# Install MemIndex

Start with MemIndex on your own computer. Writing notes uses the model account or service you choose, which may have its own cost or usage limit. For hosting availability, see [hosting and plans](hosting-and-plans.md).

## Before you start

You need Node.js 20.12 or newer and a supported agent. MemIndex checks for Bun and uv during installation and can install them if they are missing. On Windows, install Git for Windows with Git Bash.

Use a terminal you control. Have the model account or API key you plan to use ready. Keep keys out of shared logs and screenshots.

## Install

```sh
npx memindex install
```

In the installer:

1. Select the agents you want to connect.
2. Choose **Worker** for memory on this computer.
3. Choose the service that will write your notes.
4. Complete the account or key setup it requests.

The interactive provider list offers your Anthropic plan, Gemini, and OpenRouter. The Anthropic choice can use your signed-in plan or configured API credentials. Using your plan shares its usage. Gemini and OpenRouter use your own API key. These services write the notes; they are separate from the agents MemIndex connects to. Check [privacy](privacy.md#what-can-be-kept) for the default fallback when your chosen service cannot write notes.

Restart the selected agents when installation finishes. Open each agent's [integration page](index.md#agent-integrations) for its setup checks and limits.

A global package install alone does not connect your agents. Use the install command above to set up the integrations and background service.

## Check the installation

```sh
npx memindex doctor
npx memindex status
```

Doctor checks the installed files and supporting tools. Read the **Worker daemon** row too: the final “required checks passed” message can appear while the service is stopped.

If the service is stopped:

```sh
npx memindex start
```

Doctor reports the service address in its Worker daemon row. Open that address in your browser to view memory. Start a fresh agent session in a project. Do some work, then check the viewer for new notes. An empty history is normal before MemIndex has recorded work.

To change settings or delete memory, open the private **View memory** link printed by the installer. It authorizes changes in that browser tab. Keep the link out of shared logs and screenshots.

## Use your Codex account to write notes

This choice is available through a command flag:

```sh
codex login
npx memindex install --provider codex --runtime worker
```

The agent you use and the service that writes notes are separate choices. Using Codex as your agent does not require using it to write notes.

## Update or repair

Get the latest package and update the installation:

```sh
npx memindex@latest update
```

If doctor reports missing dependencies or an incomplete installation:

```sh
npx memindex repair
npx memindex doctor
```

Repair can download supporting tools and install dependencies. For other failures, use [troubleshooting](troubleshooting.md).

For memory shared across machines, see [hosting and plans](hosting-and-plans.md). A server needs separate setup; choosing Server in the installer does not deploy one for you.
