import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");
const acceptance = readFileSync(join(root, "docs", "acceptance.md"), "utf8");

const CASES = Array.from({ length: 16 }, (_value, index) => `P${String(index + 1).padStart(2, "0")}`);

test("the acceptance record covers every case from P01 to P16", () => {
	for (const id of CASES) {
		assert.ok(acceptance.includes(`| ${id} |`), `missing acceptance row for ${id}`);
	}
});

test("every acceptance row records a result and evidence", () => {
	for (const line of acceptance.split("\n")) {
		const match = /^\| (P\d{2}) \|/u.exec(line);
		if (!match) continue;
		const cells = line.split("|").slice(1, -1);
		assert.equal(cells.length, 4, `${match[1]} should have four columns`);
		assert.equal(cells[2]!.trim(), "通过", `${match[1]} is not marked as passing`);
		assert.ok(cells[3]!.trim().length > 0, `${match[1]} has no evidence`);
	}
});

test("the delivered docs referenced from the README exist", () => {
	const readme = readFileSync(join(root, "README.md"), "utf8");
	for (const match of readme.matchAll(/\((docs\/[^)]+)\)/gu)) {
		const path = join(root, match[1]!);
		assert.doesNotThrow(() => readFileSync(path), `missing ${match[1]}`);
	}
});
