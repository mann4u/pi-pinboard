import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import extension from "../src/index.ts";
import { formatReplyTime } from "../src/pi.ts";
import { resolveProject } from "../src/project.ts";
import { defaultStoreRoot, layoutFor, readPins } from "../src/store.ts";
import { initRepo, tempDir } from "./helpers.ts";
import { createFakeHost, type FakeHostOptions } from "./fake-host.ts";

interface Registered {
	commands: Map<string, (args: string, ctx: ExtensionContext) => Promise<void>>;
	shortcuts: Map<string, { key: string; handler: (ctx: ExtensionContext) => Promise<void> }>;
	startHandlers: ((event: unknown, ctx: ExtensionContext) => Promise<void>)[];
	shutdownHandlers: (() => Promise<void>)[];
}

function loadExtension(): Registered {
	const commands = new Map<string, (args: string, ctx: ExtensionContext) => Promise<void>>();
	const shortcuts = new Map<string, { key: string; handler: (ctx: ExtensionContext) => Promise<void> }>();
	const startHandlers: Registered["startHandlers"] = [];
	const shutdownHandlers: Registered["shutdownHandlers"] = [];
	const pi = {
		on: (event: string, handler: (e: unknown, c: ExtensionContext) => Promise<void>) => {
			if (event === "session_start") startHandlers.push(handler);
			if (event === "session_shutdown") shutdownHandlers.push(handler as never);
		},
		registerCommand: (name: string, options: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) => {
			commands.set(name, options.handler);
		},
		registerShortcut: (key: string, options: { handler: (ctx: ExtensionContext) => Promise<void> }) => {
			shortcuts.set(key.toLowerCase(), { key, handler: options.handler });
		},
	} as unknown as ExtensionAPI;
	extension(pi);
	return { commands, shortcuts, startHandlers, shutdownHandlers };
}

const REPLY_FULL = "切换默认服务只影响新对话";
const REPLY_SHORTCUT = "恢复上次对话使用独立快捷键";
const REPLY_TIME = "2026-04-14T08:00:00.000Z";
const SHORTCUT_TIME = "2026-04-14T08:10:00.000Z";

interface Entry {
	type: "message";
	id: string;
	timestamp: string;
	message: { role: string; stopReason: string; content: { type: string; text: string }[] };
}

function branchMessages(): Entry[] {
	return [
		{
			type: "message",
			id: "d12ac301",
			timestamp: REPLY_TIME,
			message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: REPLY_FULL }] },
		},
		{
			type: "message",
			id: "e23bd402",
			timestamp: SHORTCUT_TIME,
			message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: REPLY_SHORTCUT }] },
		},
		{
			type: "message",
			id: "f34ce503",
			timestamp: "2026-04-14T08:20:00.000Z",
			message: { role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "中止的回复" }] },
		},
	];
}

function labelFor(text: string, entryId: string, timestamp = REPLY_TIME): string {
	return `${text}  ·  ${formatReplyTime(timestamp)}  ·  ${entryId}`;
}

interface Harness {
	registered: Registered;
	repo: string;
	home: string;
	exportDir: string;
	pinsDir(): string;
	records(): Promise<Awaited<ReturnType<typeof readPins>>["records"]>;
	host(options?: Partial<FakeHostOptions>): ReturnType<typeof createFakeHost>;
	start(ctx: ExtensionContext): Promise<void>;
	run(command: "pin" | "pins", ctx: ExtensionContext): Promise<void>;
}

async function harness(): Promise<Harness> {
	const home = tempDir("pb-home-");
	process.env.PI_PINBOARD_HOME = home;
	const exportDir = join(home, "exports");
	process.env.PI_PINBOARD_EXPORT_DIR = exportDir;
	const repo = initRepo(tempDir("pb-repo-"));
	const registered = loadExtension();
	const resolved = await resolveProject(repo);
	if (!resolved.ok) throw new Error(resolved.message);
	const layout = layoutFor(defaultStoreRoot(), resolved.project.key);
	return {
		registered,
		repo,
		home,
		exportDir,
		pinsDir: () => layout.pinsDir,
		records: async () => (await readPins(layout)).records,
		host: (options = {}) => createFakeHost({ cwd: repo, branch: branchMessages(), ...options }),
		start: async (ctx) => {
			for (const handler of registered.startHandlers) await handler({}, ctx);
		},
		run: async (command, ctx) => {
			const handler = registered.commands.get(command);
			if (!handler) throw new Error(`missing command ${command}`);
			await handler("", ctx);
		},
	};
}

function openPanel(host: ReturnType<typeof createFakeHost>) {
	return {
		panel: host.panels.length > 0 ? host.panels[host.panels.length - 1]! : undefined,
		async wait() {
			for (let i = 0; i < 50 && host.panels.length === 0; i += 1) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			return host.panels[host.panels.length - 1]!;
		},
	};
}

test("the same reply saves as two independent records: full and excerpt", async () => {
	const h = await harness();
	const full = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "Decision"], confirm: [true] },
	});
	await h.start(full.ctx);
	await h.run("pin", full.ctx);

	const excerpt = h.host({
		ui: {
			select: [labelFor(REPLY_FULL, "d12ac301"), "编辑摘录", "Decision"],
			editor: ["切换默认服务只影响新对话"],
			confirm: [true],
		},
	});
	await h.run("pin", excerpt.ctx);

	const records = await h.records();
	assert.equal(records.length, 2);
	assert.deepEqual(records.map((record) => record.kind).sort(), ["excerpt", "full"]);
	const excerptRecord = records.find((record) => record.kind === "excerpt")!;
	assert.equal(excerptRecord.body, "切换默认服务只影响新对话");
	assert.equal(excerptRecord.title, "切换默认服务只影响新对话");
	assert.equal(excerptRecord.tag, "Decision");
	assert.equal(excerptRecord.source?.entryId, "d12ac301");
});

test("cancelling the excerpt editor and saving a blank excerpt create no record", async () => {
	const h = await harness();
	const cancelled = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "编辑摘录"], editor: [undefined] },
	});
	await h.start(cancelled.ctx);
	await h.run("pin", cancelled.ctx);

	const blank = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "编辑摘录"], editor: ["   \n  "] },
	});
	await h.run("pin", blank.ctx);

	assert.equal((await h.records()).length, 0);
	assert.match(blank.notifications.at(-1)!.message, /为空/u);
});

test("the excerpt record holds only the final text, never the removed paragraphs", async () => {
	const h = await harness();
	const kept = "只保留这一句";
	const host = h.host({
		ui: {
			select: [labelFor(REPLY_SHORTCUT, "e23bd402", SHORTCUT_TIME), "编辑摘录", "无标签"],
			editor: [kept],
			confirm: [true],
		},
	});
	await h.start(host.ctx);
	await h.run("pin", host.ctx);
	const records = await h.records();
	assert.equal(records.length, 1);
	const raw = readFileSync(join(h.pinsDir(), `${records[0]!.id}.json`), "utf8");
	assert.equal(raw.includes(REPLY_SHORTCUT), false);
	assert.equal(raw.includes(kept), true);
	assert.equal(records[0]!.title, kept);
});

test("the reply picker only lists completed assistant messages with text", async () => {
	const h = await harness();
	const host = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	const offered: string[] = [];
	host.ctx.ui.select = async (_title: string, options: string[]) => {
		if (offered.length === 0) offered.push(...options);
		return options[0];
	};
	await h.start(host.ctx);
	await h.run("pin", host.ctx);
	assert.deepEqual(offered, [
		labelFor(REPLY_SHORTCUT, "e23bd402", SHORTCUT_TIME),
		labelFor(REPLY_FULL, "d12ac301"),
	]);
});

test("after the original session is gone a linked worktree can still read the record", async () => {
	const h = await harness();
	const host = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(host.ctx);
	await h.run("pin", host.ctx);

	const worktree = join(tempDir("pb-wt-"), "wt");
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e", "worktree", "add", "--quiet", worktree], {
		cwd: h.repo,
		env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" },
	});
	const other = createFakeHost({ cwd: worktree, branch: [] });
	await h.start(other.ctx);
	const run = h.run("pins", other.ctx);
	const panel = await openPanel(other).wait();
	assert.match(panel.lines().join("\n"), new RegExp(REPLY_FULL, "u"));
	panel.keys("\x1b");
	await run;
});

test("preview then cancel keeps the draft and cursor untouched and sends nothing (panel)", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	const draft = "多行草稿\n第二行";
	const host = h.host({ editorText: draft, cursor: 3 });
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("\r");
	panel.keys("\x1b");
	panel.keys("\x1b");
	await run;

	assert.equal(host.editor.text, draft);
	assert.equal(host.editor.cursor, 3);
	assert.equal(host.pastes.length, 0);
});

test("insert puts the record body into the draft once, between both halves, without sending", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	const draft = "前半段后半段";
	const cursor = 3;
	const host = h.host({ editorText: draft, cursor });
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("i");
	await run;

	assert.equal(host.pastes.length, 1);
	assert.equal(host.pastes[0]!.text, REPLY_FULL);
	assert.equal(host.editor.text, "前半段" + REPLY_FULL + "后半段");
	assert.equal(host.editor.cursor, 3 + REPLY_FULL.length);
});

test("switching the session while the panel is open invalidates the pending insert", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	const draft = "草稿";
	const host = h.host({ editorText: draft, cursor: draft.length });
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	for (const handler of h.registered.shutdownHandlers) await handler();
	panel.keys("i");
	await run;

	assert.equal(host.pastes.length, 0);
	assert.equal(host.editor.text, draft);
});

test("deleting a record from the panel removes only that record", async () => {
	const h = await harness();
	for (const [text, id, time] of [
		[REPLY_FULL, "d12ac301", REPLY_TIME],
		[REPLY_SHORTCUT, "e23bd402", SHORTCUT_TIME],
	] as const) {
		const host = h.host({
			ui: { select: [labelFor(text, id, time), "保存完整回复", "无标签"], confirm: [true] },
		});
		await h.start(host.ctx);
		await h.run("pin", host.ctx);
	}
	assert.equal((await h.records()).length, 2);

	const host = h.host({ ui: { confirm: [true] } });
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("d");
	for (let i = 0; i < 60 && host.panels.length < 2; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	host.panels[host.panels.length - 1]!.keys("\x1b");
	await run;

	assert.equal((await h.records()).length, 1);
});

test("export writes the filtered matches", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "Decision"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	const host = h.host({ ui: { input: [h.exportDir], confirm: [true] } });
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("e");
	await run;

	const files = readdirSync(h.exportDir).filter((name) => name.endsWith(".md"));
	assert.equal(files.length, 1);
	assert.match(readFileSync(join(h.exportDir, files[0]!), "utf8"), new RegExp(REPLY_FULL, "u"));
});

test("export re-confirms when the matching ids change after confirmation", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	let mutated = false;
	const host = h.host({ ui: { input: [h.exportDir, h.exportDir], confirm: [true, false] } });
	const originalConfirm = host.ctx.ui.confirm;
	host.ctx.ui.confirm = async (title: string, message: string) => {
		if (!mutated && title === "导出确认") {
			mutated = true;
			const { addPin } = await import("../src/store.ts");
			const resolved = await resolveProject(h.repo);
			if (resolved.ok) {
				await addPin(layoutFor(defaultStoreRoot(), resolved.project.key), {
					kind: "full",
					title: "另一个窗口新增",
					body: "另一个窗口新增的收藏",
					tag: null,
				});
			}
		}
		return originalConfirm.call(host.ctx.ui, title, message);
	};
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("e");
	for (let i = 0; i < 80 && host.panels.length < 2; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	host.panels[host.panels.length - 1]!.keys("\x1b");
	await run;

	const files = existsSync(h.exportDir) ? readdirSync(h.exportDir).filter((name) => name.endsWith(".md")) : [];
	assert.equal(files.length, 0);
	assert.match(host.notifications.map((n) => n.message).join("\n"), /重新确认/u);
});

test("inserting a record another window already deleted refreshes the panel instead of pasting", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);
	const recordId = (await h.records())[0]!.id;

	const draft = "草稿";
	const host = h.host({ editorText: draft, cursor: draft.length });
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	const { removePin } = await import("../src/store.ts");
	const resolved = await resolveProject(h.repo);
	if (!resolved.ok) throw new Error(resolved.message);
	await removePin(layoutFor(defaultStoreRoot(), resolved.project.key), recordId);
	panel.keys("i");
	for (let i = 0; i < 80 && host.panels.length < 2; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	host.panels[host.panels.length - 1]!.keys("\x1b");
	await run;

	assert.equal(host.pastes.length, 0);
	assert.equal(host.editor.text, draft);
	assert.match(host.notifications.map((n) => n.message).join("\n"), /已不存在/u);
});

test("exporting a filter with zero matches reports why no file was created", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	const host = h.host({});
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("/");
	panel.keys("z");
	panel.keys("\r");
	panel.keys("e");
	for (let i = 0; i < 80 && host.panels.length < 2; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	host.panels[host.panels.length - 1]!.keys("\x1b");
	await run;

	const files = existsSync(h.exportDir) ? readdirSync(h.exportDir).filter((name) => name.endsWith(".md")) : [];
	assert.equal(files.length, 0);
	assert.match(host.notifications.map((n) => n.message).join("\n"), /没有匹配的收藏/u);
});

test("a session change after a panel action stops the panel from reopening", async () => {
	const h = await harness();
	const seed = h.host({
		ui: { select: [labelFor(REPLY_FULL, "d12ac301"), "保存完整回复", "无标签"], confirm: [true] },
	});
	await h.start(seed.ctx);
	await h.run("pin", seed.ctx);

	const host = h.host({});
	await h.start(host.ctx);
	const run = h.run("pins", host.ctx);
	const panel = await openPanel(host).wait();
	panel.keys("c");
	for (const handler of h.registered.shutdownHandlers) await handler();
	await run;

	assert.equal(host.panels.length, 1);
});
