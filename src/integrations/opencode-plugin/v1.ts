import { z } from "zod";
import { createCore, type MemIndexCore, type CoreContext } from "./core.js";
import { type RealOpenCodeEventType } from "./contract.js";

interface OpenCodeProject {
  name?: string;
  path?: string;
}

export interface OpenCodePluginContextV1 extends CoreContext {
  project?: OpenCodeProject;
  worktree?: string;
  serverUrl?: URL;
  $?: unknown;
}

export interface ToolExecuteAfterInput {
  tool: string;
  sessionID: string;
  callID: string;
  args?: Record<string, unknown>;
}

export interface ToolExecuteAfterOutput {
  title: string;
  output: string;
  metadata: Record<string, unknown>;
  args?: Record<string, unknown>;
}

export interface ChatMessageOutput {
  message: {
    id?: string;
    role?: string;
    sessionID?: string;
  };
  parts: Array<{ type: string; text?: string; synthetic?: boolean; metadata?: Record<string, unknown> }>;
}

export interface SessionCompactingInput {
  sessionID: string;
}

export interface BusEvent {
  type: string;
  properties?: {
    sessionID?: string;
    info?: { id?: string };
  };
}

function textOfParts(parts: Array<{ type: string; text?: string }>): string {
  return (parts || [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
}

export function createV1Hooks(ctx: OpenCodePluginContextV1) {
  console.log(`[memindex] OpenCode plugin loading (directory: ${ctx.directory})`);
  const core: MemIndexCore = createCore(ctx);

  return {
    "tool.execute.after": async (
      input: ToolExecuteAfterInput,
      output: ToolExecuteAfterOutput,
    ): Promise<void> => {
      await core.captureTool({
        tool: input.tool,
        toolUseId: input.callID,
        sessionID: input.sessionID,
        args: input.args,
        output: output.output || "",
      });
    },

    "chat.message": async (
      _input: Record<string, unknown>,
      output: ChatMessageOutput,
    ): Promise<void> => {
      const sessionID = output.message?.sessionID;
      if (!sessionID) return;

      if (output.message?.role === "user") {
        // OpenCode marks both attachment expansions and user-authored line comments as synthetic.
        const userParts = output.parts?.filter((part) =>
          part.synthetic !== true || part.metadata?.opencodeComment !== undefined
        ) ?? [];
        const promptText = textOfParts(userParts).trim();
        if (promptText) {
          await core.captureUserPrompt(sessionID, promptText);
        }
        return;
      }
      if (output.message?.role !== "assistant") return;

      await core.captureAssistantMessage(sessionID, textOfParts(output.parts));
    },

    "experimental.session.compacting": async (
      input: SessionCompactingInput,
    ): Promise<void> => {
      core.forgetMemoryContext(input.sessionID);
      await core.captureSummary(input.sessionID);
    },

    "experimental.chat.system.transform": async (
      input: { sessionID?: string },
      output: { system: string[] },
    ): Promise<void> => {
      const context = await core.memoryContext(input.sessionID ?? "");
      if (context?.trim()) output.system.push(context);
    },

    event: async ({ event }: { event: BusEvent }): Promise<void> => {
      const eventType = event?.type as RealOpenCodeEventType | undefined;
      const sessionID = event?.properties?.sessionID || event?.properties?.info?.id;
      if (!sessionID) return;

      switch (eventType) {
        case "session.idle": {
          await core.captureSummary(sessionID);
          break;
        }
        case "session.deleted": {
          core.forgetSession(sessionID);
          break;
        }
        default:
          break;
      }
    },

    tool: {
      memindex_search: {
        description:
          "Search memindex memory database for past observations, sessions, and context",
        args: {
          query: z.string().describe("Search query for memory observations"),
        },
        execute: async (args: Record<string, unknown>): Promise<string> =>
          core.search(String(args.query || "")),
      },
    },
  };
}

export type OpenCodeV1Hooks = ReturnType<typeof createV1Hooks>;
