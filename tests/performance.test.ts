import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { queryRecords, type PinRecord } from "../src/pins.ts";
import { addPin, ensureProject, layoutFor, readPins } from "../src/store.ts";
import { resolveProject } from "../src/project.ts";
import { tempDir } from "./helpers.ts";

function samples(count: number): PinRecord[] {
	const base = Date.parse("2026-04-01T00:00:00.000Z");
	return Array.from({ length: count }, (_value, index) => ({
		schemaVersion: 1,
		id: `sample-${String(index).padStart(4, "0")}`,
		kind: index % 4 === 0 ? "full" : "excerpt",
		title: `收藏标题 ${index}`,
		body: `收藏正文 ${index} ${"x".repeat(1900)}`,
		tag: index % 3 === 0 ? "Decision" : null,
		createdAt: new Date(base + index * 1000).toISOString(),
	}));
}

test("P16 filtering one thousand records stays fast", () => {
	const records = samples(1000);
	const coldStart = performance.now();
	const all = queryRecords(records, { keyword: "", tag: null });
	const elapsedAll = performance.now() - coldStart;
	assert.equal(all.length, 1000);

	const startFilter = performance.now();
	const filtered = queryRecords(records, { keyword: "收藏正文 512", tag: null });
	const elapsedFilter = performance.now() - startFilter;
	assert.equal(filtered.length, 1);
	assert.equal(filtered[0]!.id, "sample-0512");

	assert.ok(elapsedAll < 500, `cold filter too slow: ${elapsedAll.toFixed(2)}ms`);
	assert.ok(elapsedFilter < 500, `keyword filter too slow: ${elapsedFilter.toFixed(2)}ms`);
});

test("P16 reading one thousand stored records from disk is bounded and measured", async () => {
	const root = tempDir("pb-perf-");
	const resolved = await resolveProject(tempDir("pb-perf-proj-"));
	if (!resolved.ok) throw new Error(resolved.message);
	const project = resolved.project;
	const layout = layoutFor(root, project.key);
	await ensureProject(layout, project);
	for (let index = 0; index < 1000; index += 1) {
		await addPin(layout, {
			kind: index % 4 === 0 ? "full" : "excerpt",
			title: `收藏标题 ${index}`,
			body: `收藏正文 ${index} ${"x".repeat(1900)}`,
			tag: index % 3 === 0 ? "Decision" : null,
		});
	}
	const started = performance.now();
	const { records, corrupt } = await readPins(layout);
	const elapsed = performance.now() - started;
	assert.equal(records.length, 1000);
	assert.equal(corrupt, 0);
	assert.ok(elapsed < 5000, `cold read too slow: ${elapsed.toFixed(2)}ms`);
	const filtered = queryRecords(records, { keyword: "收藏正文 777", tag: null });
	assert.equal(filtered.length, 1);
});
