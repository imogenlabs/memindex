import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { WORK_STATE_WRITE_TOOL, MEMINDEX_TOOL, isMemIndexTool } from "../../src/shared/work-state-tool.js";

describe("shared memindex tool identity", () => {
  it("matches the real OpenCode V2 name and never work_state_read", () => {
    expect(WORK_STATE_WRITE_TOOL.test("memindex_work_state_write")).toBe(true); // effectiveName()
    expect(WORK_STATE_WRITE_TOOL.test("memindex.work_state_write")).toBe(true); // qualifiedName(), Code Mode
    expect(WORK_STATE_WRITE_TOOL.test("work_state_write")).toBe(true);
    expect(WORK_STATE_WRITE_TOOL.test("mcp__plugin_memindex_mcp-search__work_state_write")).toBe(true);
    expect(WORK_STATE_WRITE_TOOL.test("work_state_read")).toBe(false);
  });

  it("recognises every namespace form and internal tool", () => {
    expect(MEMINDEX_TOOL.test("memindex.work_state_write")).toBe(true);
    expect(isMemIndexTool("memindex_work_state_write")).toBe(true);
    expect(isMemIndexTool("memindex.work_state_write")).toBe(true);
    expect(isMemIndexTool("memindex_search")).toBe(true);
    expect(isMemIndexTool("mcp__plugin_memindex_mcp-search__work_state_write")).toBe(true);
    expect(isMemIndexTool("plugin_memindex_mcp-search_work_state_write")).toBe(true);
    expect(isMemIndexTool("shell")).toBe(false);
  });

  it("covers every MCP tool the server actually advertises", () => {
    const source = readFileSync("src/servers/mcp-server.ts", "utf8");
    const names = [...source.matchAll(/name: ['"]([a-z_0-9]+)['"]/g)].map(m => m[1]);
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const known of ["save_memory", "search", "timeline", "work_state_write", "work_state_read"]) {
      expect(names).toContain(known);
    }
    // A bare MCP name carries no namespace: only work_state_write is intrinsically memindex.
    expect(isMemIndexTool("work_state_write")).toBe(true);
    expect(isMemIndexTool("search")).toBe(false);
    for (const name of names) {
      for (const prefix of ["memindex_", "memindex.", "mcp__plugin_memindex_mcp-search__"]) {
        expect(isMemIndexTool(`${prefix}${name}`)).toBe(true);
      }
    }
  });
});
