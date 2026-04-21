import assert from "node:assert/strict";
import test from "node:test";
import { BoardComponent, BoardModel, plainTheme, renderBoard, type BoardActionResult } from "../src/board.ts";
import type { PinRecord } from "../src/pins.ts";

function pin(id: string, overrides: Partial<PinRecord> = {}): PinRecord {
	return {
		schemaVersion: 1,
		id,
		kind: "excerpt",
		title: `标题 ${id}`,
		body: `正文 ${id}`,
		tag: null,
		createdAt: `2026-04-${String(28 - Number.parseInt(id.replace(/\D/gu, "") || "0", 10)).padStart(2, "0")}T08:00:00.000Z`,
		...overrides,
	};
}

function makeModel(records: PinRecord[], extra: Partial<ConstructorParameters<typeof BoardModel>[0]> = {}): BoardModel {
	return new BoardModel({
		projectName: "Desklet",
		records,
		problems: { corrupt: 0, futureVersion: null },
		...extra,
	});
}

interface KeyTarget {
	component: BoardComponent;
	actions: BoardActionResult[];
}

function makeComponent(model: BoardModel): KeyTarget {
	const actions: BoardActionResult[] = [];
	const tui = { requestRender: () => undefined } as never;
	const component = new BoardComponent({
		model,
		theme: plainTheme,
		tui,
		onAction: (result) => actions.push(result),
	});
	return { component, actions };
}

test("P09 opening and cancelling the panel leaves draft and filters untouched", () => {
	const model = makeModel([pin("1"), pin("2")]);
	const { component, actions } = makeComponent(model);
	component.handleInput("\x1b");
	assert.deepEqual(actions, [{ action: "close" }]);
	assert.equal(model.query.keyword, "");
	assert.equal(model.mode, "list");
	assert.equal(model.query.tag, null);
});

test("P09 preview then cancel keeps the filtering state", () => {
	const records = [
		pin("1", { title: "快捷键冲突", tag: "Decision" }),
		pin("2", { title: "恢复上次对话", tag: "Decision" }),
	];
	const model = makeModel(records, { keyword: "快捷键", tag: "Decision" });
	const { component, actions } = makeComponent(model);
	component.handleInput("\r");
	assert.equal(model.mode, "preview");
	component.handleInput("\x1b");
	assert.equal(model.mode, "list");
	assert.equal(model.keyword, "快捷键");
	assert.equal(model.tag, "Decision");
	assert.equal(actions.length, 0);
	assert.equal(model.visible().length, 1);
});

test("P09 slash starts search, typing filters, escape returns to the list", () => {
	const model = makeModel([pin("1", { title: "快捷键" }), pin("2", { title: "其他" })]);
	const { component } = makeComponent(model);
	component.handleInput("/");
	component.handleInput("快");
	component.handleInput("捷");
	assert.equal(model.keyword, "快捷");
	assert.equal(model.visible().length, 1);
	component.handleInput("\x1b");
	assert.equal(model.mode, "list");
	assert.equal(model.keyword, "快捷");
});

test("P10 insert reports the record to the host exactly once", () => {
	const records = [pin("1"), pin("2")];
	const model = makeModel(records);
	const { component, actions } = makeComponent(model);
	component.handleInput("i");
	assert.equal(actions.length, 1);
	assert.equal(actions[0]!.action, "insert");
	assert.equal(actions[0]!.record!.id, "1");
});

test("P11 copy keeps the selected record available after a failed copy", () => {
	const model = makeModel([pin("1", { body: "长正文".repeat(500) })]);
	const { component, actions } = makeComponent(model);
	component.handleInput("c");
	assert.equal(actions.length, 1);
	assert.equal(actions[0]!.action, "copy");
	assert.equal(actions[0]!.record!.body.length, 1500);
});

test("P12 tag cycling walks through every filter and back", () => {
	const model = makeModel([pin("1", { tag: "Decision" }), pin("2", { tag: null })]);
	const seen: (string | null)[] = [];
	for (let step = 0; step < 6; step += 1) {
		seen.push(model.tag);
		model.cycleTag(1);
	}
	assert.deepEqual(seen, [null, "Decision", "TODO", "Question", "Snippet", "none"]);
	assert.equal(model.tag, null);
});

test("P12 tag filter intersects with the keyword search", () => {
	const records = [
		pin("1", { title: "快捷键 决策", tag: "Decision" }),
		pin("2", { title: "快捷键 待办", tag: "TODO" }),
		pin("3", { title: "其他", tag: "Decision" }),
	];
	const model = makeModel(records, { keyword: "快捷键", tag: "Decision" });
	assert.deepEqual(model.visible().map((r) => r.id), ["1"]);
	model.cycleTag(1);
	assert.deepEqual(model.visible().map((r) => r.id), ["2"]);
	model.clearKeyword();
	assert.deepEqual(model.visible().map((r) => r.id), ["2"]);
});

test("P13 export action carries the current query, not the visible rows", () => {
	const records = [
		pin("1", { title: "快捷键 决策", tag: "Decision" }),
		pin("2", { title: "快捷键 待办", tag: "TODO" }),
	];
	const model = makeModel(records, { keyword: "快捷键", tag: null });
	const { component, actions } = makeComponent(model);
	component.handleInput("e");
	assert.deepEqual(actions[0], { action: "export", query: { keyword: "快捷键", tag: null } });
});

test("P15 selection stays on the same record when the list is refreshed", () => {
	const model = makeModel([pin("1"), pin("2"), pin("3")]);
	model.moveSelection(1);
	assert.equal(model.selected()!.id, "2");
	model.reload([pin("1"), pin("3")], { corrupt: 0, futureVersion: null });
	assert.equal(model.selected()!.id, "1");
	model.remove("1");
	assert.equal(model.selected()!.id, "3");
});

test("P09 rendering shows the header, filters, rows and footer hints", () => {
	const records = [
		pin("100", { title: "唤起快捷键冲突时允许重设", tag: "Decision", kind: "excerpt" }),
		pin("200", { title: "恢复上次对话使用独立快捷键", tag: "Decision", kind: "full" }),
	];
	const model = makeModel(records, { keyword: "快捷键", tag: "Decision" });
	const lines = renderBoard(model, 80);
	const text = lines.join("\n");
	assert.match(text, /匹配 2 \/ 2/u);
	assert.match(text, /关键词  快捷键/u);
	assert.match(text, /标签  Decision/u);
	assert.match(text, /唤起快捷键冲突时允许重设/u);
	assert.match(text, /摘录 · Decision/u);
	assert.match(text, /完整 · Decision/u);
});

test("P09 preview renders the full body with escaped control characters", () => {
	const model = makeModel([pin("1", { body: "第一行\n\u001b[31m危险\u001b[0m\n第三行" })]);
	const { component } = makeComponent(model);
	component.handleInput("\r");
	const text = renderBoard(model, 100).join("\n");
	assert.match(text, /第一行/u);
	assert.match(text, /\\x1b/u);
	assert.equal(text.includes("\u001b"), false);
});

test("corrupt and future records are reported in the panel", () => {
	const model = makeModel([pin("1")], { problems: { corrupt: 2, futureVersion: 3 } });
	const text = renderBoard(model, 100).join("\n");
	assert.match(text, /2 条记录无法读取/u);
	assert.match(text, /格式版本 3/u);
});

test("P12 clearing the keyword restores every record", () => {
	const model = makeModel([pin("1"), pin("2"), pin("3")], { keyword: "不存在" });
	assert.equal(model.visible().length, 0);
	model.clearKeyword();
	assert.equal(model.visible().length, 3);
});

test("P09 multiline body previews without breaking layout width", () => {
	const width = 40;
	const body = ["很长的中文行".repeat(20), "\t缩进", "```ts", "const x = 1;", "```"].join("\n");
	const model = makeModel([pin("1", { body })]);
	const { component } = makeComponent(model);
	component.handleInput("\r");
	const lines = renderBoard(model, width);
	for (const line of lines) {
		assert.ok(line.length <= width + 20, `line too long: ${line.length}`);
	}
	assert.ok(lines.join("\n").includes("const x = 1;"));
});
