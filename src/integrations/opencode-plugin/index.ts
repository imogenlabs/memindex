import { createV1Hooks, type OpenCodePluginContextV1 } from "./v1.js";
import { MEMINDEX_PLUGIN_ID, setupV2, type OpenCodePluginContextV2 } from "./v2.js";

async function server(ctx: OpenCodePluginContextV1) {
  return createV1Hooks(ctx);
}

async function setup(ctx: OpenCodePluginContextV2) {
  return setupV2(ctx);
}

export default { id: MEMINDEX_PLUGIN_ID, server, setup };
