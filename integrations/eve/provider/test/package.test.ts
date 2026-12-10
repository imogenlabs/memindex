import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeTree } from "../../../../src/shared/safe-remove.ts";
import manifest from "../../../../package.json" with { type: "json" };

test("the published provider export has optional peers and stays out of ordinary installs", () => {
  expect(Object.hasOwn(manifest.exports, "./eve")).toBe(true);
  const pkg = manifest as Record<string, any>;
  expect(pkg.peerDependencies.eve).toBeDefined();
  expect(pkg.peerDependencies.zod).toBeDefined();
  expect(pkg.peerDependenciesMeta.eve.optional).toBe(true);
  expect(pkg.peerDependenciesMeta.zod.optional).toBe(true);
  expect(pkg.dependencies.eve).toBeUndefined();
  expect(pkg.dependencies.zod).toBeUndefined();
});

test("the provider declaration command checks shared code and keeps the published types current", () => {
  const root = resolve(import.meta.dir, "../../../..");
  const result = spawnSync("npm", ["run", "check:types", "--prefix", "integrations/eve/provider"], {
    cwd: root, encoding: "utf8", env: { ...process.env, npm_config_cache: join(root, ".scratch/npm-cache") },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});


test("the built npm package exposes the provider and types with consumer-supplied peers", () => {
  const root = resolve(import.meta.dir, "../../../..");
  const fixture = mkdtempSync(join(tmpdir(), "memindex-eve-package-"));
  try {
    const build = spawnSync(process.execPath, ["run", "build:eve"], { cwd: root, encoding: "utf8" });
    expect(build.status).toBe(0);
    const pack = spawnSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", fixture, "--cache", join(root, ".scratch/npm-cache")], { cwd: root, encoding: "utf8" });
    expect(pack.status).toBe(0);
    const [packed] = JSON.parse(pack.stdout);
    const files = packed.files.map((file: { path: string }) => file.path);
    expect(files).toContain("dist/eve/index.js");
    expect(files).toContain("dist/eve/index.d.ts");
    expect(files).toContain("NOTICE");
    const modules = join(fixture, "node_modules");
    const packageRoot = join(modules, "memindex");
    mkdirSync(packageRoot, { recursive: true });
    const extracted = spawnSync("tar", ["-xzf", join(fixture, packed.filename), "--strip-components=1", "-C", packageRoot], { encoding: "utf8" });
    expect(extracted.status).toBe(0);
    for (const peer of ["eve", "zod"]) {
      symlinkSync(join(root, "integrations/eve/provider/node_modules", peer), join(modules, peer));
    }
    const docs = readFileSync(join(root, "docs/public/eve-integration.mdx"), "utf8");
    const slot = docs.match(/```ts\n([\s\S]*?)```/)![1];
    writeFileSync(join(fixture, "slot.mjs"), slot);
    const entry = join(fixture, "consumer.mjs");
    writeFileSync(entry, `import "./slot.mjs";
      import { memindex, projectForScope } from "memindex/eve";
      const provider = memindex({ apiKey: "fake-package-test-key" });
      if (typeof provider.recall["turn.started"] !== "function" || typeof provider.capture["turn.completed"] !== "function") throw new Error("Missing lifecycle handlers");
      if (projectForScope({ key: "caller-a" }) === projectForScope({ key: "caller-b" })) throw new Error("Shared caller project");
      console.log("Packaged memindex/eve import and lifecycle handlers work");`);
    const consumer = spawnSync("node", [entry], { encoding: "utf8", env: { ...process.env, MEMINDEX_API_KEY: "fake-docs-test-key" } });
    expect(consumer.status).toBe(0);
    expect(consumer.stdout).toContain("Packaged memindex/eve import and lifecycle handlers work");
  } finally {
    removeTree(fixture, tmpdir());
  }
});
