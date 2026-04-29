import assert from "node:assert/strict";
import test from "node:test";
import {
	deriveTitle,
	isBlank,
	matchesQuery,
	normalizeForSearch,
	parseRecord,
	queryRecords,
	serializeRecord,
	sortRecords,
	type PinRecord,
} from "../src/pins.ts";

function record(overrides: Partial<PinRecord> & Pick<PinRecord, "id">): PinRecord {
	return {
		schemaVersion: 1,
		kind: "excerpt",
		title: "默认标题",
		body: "默认正文",
		tag: null,
		createdAt: "2026-04-14T08:00:00.000Z",
		...overrides,
	};
}

test("a title comes from the first non-empty line of the final body", () => {
	assert.equal(deriveTitle("\n\n## 切换默认服务只影响新对话\n其余正文"), "## 切换默认服务只影响新对话");
	assert.equal(deriveTitle("   缩进的第一行   \n第二行"), "缩进的第一行");
});

test("blank bodies are detected after trimming", () => {
	assert.equal(isBlank(""), true);
	assert.equal(isBlank(" \n\t　"), true);
	assert.equal(isBlank("x"), false);
});

test("parseRecord rejects records whose body is blank", () => {
	const parsed = parseRecord({ schemaVersion: 1, id: "a", kind: "full", title: "t", body: "  ", tag: null, createdAt: "2026-04-14T08:00:00Z" });
	assert.equal(parsed.status, "invalid");
});

test("parseRecord rejects ids that could escape the store directory", () => {
	const parsed = parseRecord({
		schemaVersion: 1,
		id: "../../project",
		kind: "full",
		title: "t",
		body: "b",
		tag: null,
		createdAt: "2026-04-14T08:00:00Z",
	});
	assert.equal(parsed.status, "invalid");
});

test("parseRecord reports future schema versions separately", () => {
	const parsed = parseRecord({ schemaVersion: 5, id: "a", kind: "full", title: "t", body: "b", tag: null, createdAt: "2026-04-14T08:00:00Z" });
	assert.equal(parsed.status, "future");
	assert.equal(parsed.status === "future" && parsed.version, 5);
});

test("keyword matching is case-insensitive, NFC-normalized and matches title or body", () => {
	const records = [
		record({ id: "1", title: "快捷键冲突", body: "唤起快捷键冲突时允许重设", tag: "Decision" }),
		record({ id: "2", title: "TODO list", body: "整理快捷键说明", tag: "TODO" }),
		record({ id: "3", title: "Café notes", body: "unaccented copy", tag: null }),
	];
	assert.deepEqual(queryRecords(records, { keyword: "快捷键", tag: null }).map((r) => r.id), ["1", "2"]);
	assert.deepEqual(queryRecords(records, { keyword: "快捷键", tag: "Decision" }).map((r) => r.id), ["1"]);
	assert.deepEqual(queryRecords(records, { keyword: "todo", tag: null }).map((r) => r.id), ["2"]);
	assert.deepEqual(queryRecords(records, { keyword: "cafe\u0301", tag: null }).map((r) => r.id), ["3"]);
	assert.deepEqual(queryRecords(records, { keyword: "", tag: "TODO" }).map((r) => r.id), ["2"]);
});

test("clearing conditions restores every record including untagged ones", () => {
	const records = [
		record({ id: "1", tag: "Decision" }),
		record({ id: "2", tag: null }),
		record({ id: "3", tag: "TODO" }),
	];
	assert.equal(queryRecords(records, { keyword: "", tag: null }).length, 3);
	assert.equal(queryRecords(records, { keyword: "不存在的词", tag: null }).length, 0);
});

test("untagged filter shows only untagged records", () => {
	const records = [record({ id: "1", tag: "Decision" }), record({ id: "2", tag: null })];
	assert.deepEqual(queryRecords(records, { keyword: "", tag: "none" }).map((r) => r.id), ["2"]);
	assert.deepEqual(queryRecords(records, { keyword: "", tag: null }).map((r) => r.id).length, 2);
	assert.equal(matchesQuery(records[1]!, { keyword: "", tag: null }), true);
});

test("results sort newest first and break ties by id", () => {
	const older = record({ id: "b", createdAt: "2026-04-13T08:00:00.000Z" });
	const sameA = record({ id: "a", createdAt: "2026-04-14T08:00:00.000Z" });
	const sameB = record({ id: "c", createdAt: "2026-04-14T08:00:00.000Z" });
	assert.deepEqual(sortRecords([older, sameB, sameA]).map((r) => r.id), ["a", "c", "b"]);
});

test("truncation only affects the title, never the body", () => {
	const body = `${"很长的第一行".repeat(30)}\n第二行保持完整`;
	const title = deriveTitle(body);
	assert.equal(title.length, 60);
	assert.equal(title.endsWith("…"), true);
	assert.equal(body.includes("第二行保持完整"), true);
});

test("normalizeForSearch does not mutate the stored body", () => {
	const original = "  Café  ";
	assert.equal(normalizeForSearch(original), "café");
	assert.equal(original, "  Café  ");
});

test("serializeRecord keeps a fixed key order", () => {
	const text = serializeRecord(record({ id: "1", tag: "Decision" }));
	const keys = Object.keys(JSON.parse(text));
	assert.deepEqual(keys, ["schemaVersion", "id", "kind", "title", "body", "tag", "createdAt"]);
});
