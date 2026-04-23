import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { queryRecords } from "../src/pins.ts";
import { resolveProject } from "../src/project.ts";
import { addPin, ensureProject, layoutFor, readPins } from "../src/store.ts";

const COUNT = Number.parseInt(process.argv[2] ?? "1000", 10);

const root = mkdtempSync(join(tmpdir(), "pinboard-measure-"));
const directory = mkdtempSync(join(tmpdir(), "pinboard-measure-repo-"));

const resolved = await resolveProject(directory);
if (!resolved.ok) throw new Error(resolved.message);
const layout = layoutFor(root, resolved.project.key);
await ensureProject(layout, resolved.project);

const writeStarted = performance.now();
for (let index = 0; index < COUNT; index += 1) {
	await addPin(layout, {
		kind: index % 4 === 0 ? "full" : "excerpt",
		title: `收藏标题 ${index}`,
		body: `收藏正文 ${index} ${"x".repeat(1900)}`,
		tag: index % 3 === 0 ? "Decision" : null,
	});
}
const writeMs = performance.now() - writeStarted;

const readStarted = performance.now();
const { records, corrupt } = await readPins(layout);
const readMs = performance.now() - readStarted;

const allStarted = performance.now();
const all = queryRecords(records, { keyword: "", tag: null });
const allMs = performance.now() - allStarted;

const keywordStarted = performance.now();
const keyword = queryRecords(records, { keyword: `收藏正文 ${Math.floor(COUNT / 2)}`, tag: null });
const keywordMs = performance.now() - keywordStarted;

console.log(
	JSON.stringify(
		{
			count: COUNT,
			stored: records.length,
			corrupt,
			writeMs: Math.round(writeMs),
			coldReadMs: Math.round(readMs),
			filterAllMs: Number(allMs.toFixed(2)),
			filterKeywordMs: Number(keywordMs.toFixed(2)),
			allMatches: all.length,
			keywordMatches: keyword.length,
		},
		null,
		2,
	),
);
