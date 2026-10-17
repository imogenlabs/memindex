import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { loadEnv } from "../src/env";

describe("sync endpoint configuration", () => {
	it("leaves verifier and projector unset until the operator configures them", () => {
		const env = loadEnv({ DATABASE_URL: "postgres://unused" });
		expect(env.TOKEN_VERIFY_URL).toBe("");
		expect(env.INTERNAL_PROJECTOR_URL).toBe("");
	});

	it("preserves explicit operator-owned endpoint URLs", () => {
		const env = loadEnv({
			DATABASE_URL: "postgres://unused",
			TOKEN_VERIFY_URL: " https://identity.example.test/verify ",
			INTERNAL_PROJECTOR_URL: " https://memory.example.test/project ",
		});
		expect(env.TOKEN_VERIFY_URL).toBe("https://identity.example.test/verify");
		expect(env.INTERNAL_PROJECTOR_URL).toBe("https://memory.example.test/project");
	});

	for (const path of ["../.env.example", "../fly.toml", "../../../workers/sync-hub/wrangler.jsonc"]) {
		it(`keeps the retired service out of ${path}`, () => {
			const config = readFileSync(new URL(path, import.meta.url), "utf8");
			expect(config).not.toMatch(/cmem\.ai/i);
		});
	}
});
