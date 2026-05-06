import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");
const verification = readFileSync(join(root, "docs", "acceptance.md"), "utf8");

test("the verification record lists every checked scenario", () => {
	const rows = verification.split("\n").filter((line) => /^\| .+ \| 通过 \| .+ \|$/u.test(line));
	assert.equal(rows.length, 16);
});

test("every verification row records a result and evidence", () => {
	for (const line of verification.split("\n")) {
		const match = /^\| ([^|]+) \| (通过|失败) \|/u.exec(line);
		if (!match) continue;
		const cells = line.split("|").slice(1, -1);
		assert.equal(cells.length, 3, `${match[1]!.trim()} should have three columns`);
		assert.equal(cells[1]!.trim(), "通过", `${match[1]!.trim()} is not marked as passing`);
		assert.ok(cells[2]!.trim().length > 0, `${match[1]!.trim()} has no evidence`);
	}
});

test("the docs referenced from the README exist", () => {
	const readme = readFileSync(join(root, "README.md"), "utf8");
	for (const match of readme.matchAll(/\((docs\/[^)]+)\)/gu)) {
		const path = join(root, match[1]!);
		assert.doesNotThrow(() => readFileSync(path), `missing ${match[1]}`);
	}
});
