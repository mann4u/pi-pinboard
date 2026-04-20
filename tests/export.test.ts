import assert from "node:assert/strict";
import { chmodSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
	defaultExportDir,
	escapeTitle,
	ExportError,
	planExport,
	recheckIds,
	renderMarkdown,
	writeExport,
} from "../src/export.ts";
import type { PinRecord } from "../src/pins.ts";
import { tempDir } from "./helpers.ts";

function pin(index: number, overrides: Partial<PinRecord> = {}): PinRecord {
	return {
		schemaVersion: 1,
		id: `id-${index}`,
		kind: index % 2 === 0 ? "full" : "excerpt",
		title: `标题 ${index}`,
		body: `正文 ${index}`,
		tag: index % 3 === 0 ? "Decision" : null,
		createdAt: `2026-04-${String(1 + (index % 27)).padStart(2, "0")}T08:00:00.000Z`,
		...overrides,
	};
}

test("P13 the export renders the project name first, then every record in order", () => {
	const records = [pin(1), pin(2), pin(3)];
	const markdown = renderMarkdown("Desklet", records);
	const lines = markdown.split("\n");
	assert.equal(lines[0], "# Desklet");
	const firstTitle = markdown.indexOf("## 标题 1");
	const secondTitle = markdown.indexOf("## 标题 2");
	assert.ok(firstTitle > -1 && secondTitle > firstTitle);
	assert.match(markdown, /标签：无 · 日期：2026-04-02 · 类型：摘录/u);
});

test("P13 a title is escaped as plain text while the body keeps Markdown and fences", () => {
	const body = "```ts\nconst a = 1;\n```\n\n- 列表\n  缩进";
	const markdown = renderMarkdown("Desklet", [pin(1, { title: "# `code` *bold*", body })]);
	assert.match(markdown, /## \\# \\`code\\` \\\*bold\\\*/u);
	assert.ok(markdown.includes(body.trimEnd()));
});

test("P13 28 records export 28, 6 and 2 respectively and zero creates no file", async () => {
	const dir = tempDir("pb-export-");
	const records: PinRecord[] = [];
	for (let index = 1; index <= 28; index += 1) {
		const decision = index <= 6;
		const shortcut = decision && index <= 2;
		records.push(
			pin(index, {
				id: `id-${index}`,
				title: shortcut ? `快捷键决策 ${index}` : decision ? `决策 ${index}` : `其他 ${index}`,
				body: `内容 ${index}`,
				tag: decision ? "Decision" : null,
			}),
		);
	}

	const all = await writeExport(dir, "Desklet", records, new Date("2026-04-20T00:00:00Z"));
	assert.equal(all.count, 28);
	const decisions = await writeExport(dir, "Desklet", records.filter((r) => r.tag === "Decision"), new Date("2026-04-20T00:00:00Z"));
	assert.equal(decisions.count, 6);
	const shortcuts = await writeExport(dir, "Desklet", records.filter((r) => r.title.includes("快捷键")), new Date("2026-04-20T00:00:00Z"));
	assert.equal(shortcuts.count, 2);
	await assert.rejects(() => writeExport(dir, "Desklet", [], new Date("2026-04-20T00:00:00Z")), (error: unknown) => error instanceof ExportError && error.code === "empty");

	const files = readdirSync(dir).filter((name) => name.endsWith(".md"));
	assert.equal(files.length, 3);
	const content = readFileSync(shortcuts.path!, "utf8");
	assert.ok(content.indexOf("快捷键决策 1") < content.indexOf("快捷键决策 2"));
});

test("P14 an existing target file is never overwritten", async () => {
	const dir = tempDir("pb-export-");
	const now = new Date("2026-04-20T00:00:00Z");
	const first = await writeExport(dir, "Desklet", [pin(1)], now);
	const second = await writeExport(dir, "Desklet", [pin(2)], now);
	assert.notEqual(first.path, second.path);
	assert.equal(second.path!.endsWith("-2.md"), true);
	assert.equal(readFileSync(first.path!, "utf8").includes("标题 1"), true);
	assert.equal(readFileSync(first.path!, "utf8").includes("标题 2"), false);
});

test("P14 an existing unrelated file with the same name is kept untouched", async () => {
	const dir = tempDir("pb-export-");
	writeFileSync(join(dir, "Desklet-pins-20260420.md"), "original content");
	const result = await writeExport(dir, "Desklet", [pin(1)], new Date("2026-04-20T00:00:00Z"));
	assert.equal(result.path!.endsWith("-2.md"), true);
	assert.equal(readFileSync(join(dir, "Desklet-pins-20260420.md"), "utf8"), "original content");
});

test("P14 a failed export leaves no partial file behind", async () => {
	const dir = tempDir("pb-export-");
	chmodSync(dir, 0o500);
	try {
		await assert.rejects(
			() => writeExport(dir, "Desklet", [pin(1)], new Date("2026-04-20T00:00:00Z")),
			(error: unknown) => error instanceof ExportError && error.code === "not-writable",
		);
		assert.deepEqual(readdirSync(dir), []);
	} finally {
		chmodSync(dir, 0o700);
	}
});

test("P14 changing the matching ids after confirmation triggers a re-confirm", () => {
	const before = [pin(1), pin(2)];
	const after = [pin(1), pin(2), pin(3)];
	const beforeIds = ["id-2", "id-1"];
	const outcome = recheckIds(after, { keyword: "", tag: null }, beforeIds);
	assert.equal(outcome.status, "changed");
	assert.equal(outcome.count, 3);
	const sameCount = recheckIds([pin(1), pin(3)], { keyword: "", tag: null }, beforeIds);
	assert.equal(sameCount.status, "changed");
	const stable = recheckIds(before, { keyword: "", tag: null }, beforeIds);
	assert.equal(stable.status, "stable");
	assert.equal(stable.count, 2);
	const empty = recheckIds([], { keyword: "", tag: null }, ["id-1"]);
	assert.equal(empty.status, "empty");
});

test("P13 the export plan points outside the repository and defaults to the home directory", () => {
	const dir = defaultExportDir();
	assert.equal(dir.startsWith("/"), true);
	const target = planExport("Desklet", dir, { keyword: "", tag: null }, new Date("2026-04-20T00:00:00Z"));
	assert.equal(target.endsWith("Desklet-pins-20260420.md"), true);
});

test("P13 the exported file omits local paths and session ids", () => {
	const markdown = renderMarkdown("Desklet", [
		pin(1, { source: { sessionId: "secret-session", entryId: "abc123" } }),
	]);
	assert.equal(markdown.includes("secret-session"), false);
	assert.equal(markdown.includes("abc123"), false);
	assert.equal(markdown.includes("/Users/"), false);
});

test("P13 titles escape Markdown punctuation", () => {
	assert.equal(escapeTitle("a*b_c[d]"), "a\\*b\\_c\\[d\\]");
});
