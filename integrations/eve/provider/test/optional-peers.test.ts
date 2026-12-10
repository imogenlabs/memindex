import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeTree } from "../../../../src/shared/safe-remove.ts";
import manifest from "../../../../package.json" with { type: "json" };

const root = resolve(import.meta.dir, "../../../..");
const fixtures: string[] = [];

beforeAll(() => {
  const build = spawnSync("node", ["scripts/build-eve.mjs"], { cwd: root, encoding: "utf8" });
  expect(build.status).toBe(0);
});

afterAll(() => {
  for (const fixture of fixtures) removeTree(fixture, tmpdir());
});

function consumer(peers: string[], script: string) {
  const fixture = mkdtempSync(join(tmpdir(), "memindex-eve-optional-"));
  fixtures.push(fixture);
  const modules = join(fixture, "node_modules");
  const packageRoot = join(modules, "memindex");
  mkdirSync(join(packageRoot, "dist/eve"), { recursive: true });
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify(manifest));
  copyFileSync(join(root, "dist/eve/index.js"), join(packageRoot, "dist/eve/index.js"));
  for (const peer of peers) {
    symlinkSync(join(root, "integrations/eve/provider/node_modules", peer), join(modules, peer));
  }
  return spawnSync("node", ["--input-type=module", "-e", script], {
    cwd: fixture, encoding: "utf8", env: { ...process.env, NODE_PATH: "" },
  });
}

test("the built entry imports without either optional peer installed", () => {
  const result = consumer([], `
    import assert from "node:assert/strict";
    for (const peer of ["eve/memory", "zod"]) {
      assert.throws(() => import.meta.resolve(peer), { code: "ERR_MODULE_NOT_FOUND" });
    }
    const { memindex, projectForScope } = await import("memindex/eve");
    assert.equal(typeof memindex, "function");
    assert.notEqual(projectForScope({ key: "a" }), projectForScope({ key: "b" }));
  `);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

for (const { peers, missing } of [
  { peers: [], missing: "eve" },
  { peers: ["zod"], missing: "eve" },
  { peers: ["eve"], missing: "zod" },
]) {
  test(`using the built provider with ${peers.join(" and ") || "no peers"} installed explains how to install ${missing}`, () => {
    const result = consumer(peers, `
      import assert from "node:assert/strict";
      const { memindex } = await import("memindex/eve");
      assert.throws(() => memindex({ apiKey: "test-only" }), error => {
        assert.match(error.message, /npm install ${missing}\\b/);
        return true;
      });
    `);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
}
