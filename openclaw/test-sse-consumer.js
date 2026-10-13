
import agentMemPlugin from "./dist/index.js";

let registeredService = null;
const registeredCommands = new Map();
const eventHandlers = new Map();
const logs = [];

const mockApi = {
  id: "agent-mem",
  name: "Agent Mem (Persistent Memory)",
  version: "1.0.0",
  source: "/test/extensions/agent-mem/dist/index.js",
  config: {},
  pluginConfig: {},
  logger: {
    info: (message) => { logs.push(message); },
    warn: (message) => { logs.push(message); },
    error: (message) => { logs.push(message); },
    debug: (message) => { logs.push(message); },
  },
  registerService: (service) => {
    registeredService = service;
  },
  registerCommand: (command) => {
    registeredCommands.set(command.name, command);
  },
  on: (event, callback) => {
    if (!eventHandlers.has(event)) {
      eventHandlers.set(event, []);
    }
    eventHandlers.get(event).push(callback);
  },
  runtime: {
    channel: {
      telegram: { sendMessageTelegram: async () => {} },
      discord: { sendMessageDiscord: async () => {} },
      signal: { sendMessageSignal: async () => {} },
      slack: { sendMessageSlack: async () => {} },
      whatsapp: { sendMessageWhatsApp: async () => {} },
      line: { sendMessageLine: async () => {} },
    },
  },
};

agentMemPlugin(mockApi);

let failures = 0;

if (!registeredService) {
  console.error("FAIL: No service was registered");
  failures++;
} else if (registeredService.id !== "agent-mem-observation-feed") {
  console.error(
    `FAIL: Service ID is "${registeredService.id}", expected "agent-mem-observation-feed"`
  );
  failures++;
} else {
  console.log("OK: Service registered with id 'agent-mem-observation-feed'");
}

if (!registeredCommands.has("agent_mem_feed")) {
  console.error("FAIL: No 'agent_mem_feed' command registered");
  failures++;
} else {
  console.log("OK: Command registered with name 'agent_mem_feed'");
}

if (!registeredCommands.has("agent_mem_status")) {
  console.error("FAIL: No 'agent_mem_status' command registered");
  failures++;
} else {
  console.log("OK: Command registered with name 'agent_mem_status'");
}

const expectedEvents = ["before_agent_start", "after_tool_call", "agent_end", "gateway_start"];
for (const event of expectedEvents) {
  if (!eventHandlers.has(event) || eventHandlers.get(event).length === 0) {
    console.error(`FAIL: No handler registered for '${event}'`);
    failures++;
  } else {
    console.log(`OK: Event handler registered for '${event}'`);
  }
}

if (!logs.some((l) => l.includes("plugin loaded"))) {
  console.error("FAIL: Plugin did not log a load message");
  failures++;
} else {
  console.log("OK: Plugin logged load message");
}

if (failures > 0) {
  console.error(`\nFAIL: ${failures} check(s) failed`);
  process.exit(1);
} else {
  console.log("\nPASS: Plugin registers service, commands, and event handlers correctly");
}
