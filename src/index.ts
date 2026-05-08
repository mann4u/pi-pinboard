import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BoardComponent, BoardModel, type BoardActionResult } from "./board.ts";
import { defaultExportDir, ExportError, planExport, recheckIds, writeExport, type ExportOutcome } from "./export.ts";
import { deriveTitle, isBlank, PIN_TAGS, queryRecords, type PinQuery, type PinRecord, type PinTag, type PinTagFilter } from "./pins.ts";
import { copyBody, formatReplyTime, listReplies, sanitizeForDisplay, type ReplyCandidate } from "./pi.ts";
import { resolveProject, type ResolvedProject } from "./project.ts";
import { resolveShortcutConflict } from "./shortcut.ts";
import {
	addPin,
	defaultStoreRoot,
	ensureProject,
	getPin,
	layoutFor,
	readPins,
	removePin,
	StoreError,
	type StoreLayout,
} from "./store.ts";

const SHORTCUT_CANDIDATES = ["ctrl+shift+b", "alt+shift+b", "ctrl+alt+b", "ctrl+shift+y"] as const;
const SHORTCUT_ENV = "PI_PINBOARD_SHORTCUT";

interface SessionState {
	generation: number;
	keyword: string;
	tag: PinTagFilter;
	selectedId: string | null;
}

let state: SessionState = {
	generation: 0,
	keyword: "",
	tag: null,
	selectedId: null,
};

let activePanelClose: (() => void) | null = null;

function bumpGeneration(): void {
	state.generation += 1;
	const close = activePanelClose;
	activePanelClose = null;
	close?.();
}

/** Notify through ctx and stay silent when the host already invalidated it after a session swap. */
function notifyIfActive(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error"): void {
	try {
		ctx.ui.notify(message, level);
	} catch {
		// The ctx belongs to a replaced session; nothing can be shown through it anymore.
	}
}

/** True while the session captured when the panel opened is still the active one. */
async function stillActive(ctx: ExtensionContext, generation: number, sessionId: string, projectKey: string): Promise<boolean> {
	if (generation !== state.generation) return false;
	try {
		if (ctx.mode !== "tui") return false;
		if (ctx.sessionManager.getSessionId() !== sessionId) return false;
		const resolved = await resolveProject(ctx.cwd);
		return resolved.ok && resolved.project.key === projectKey;
	} catch {
		// The host marks the ctx stale after a session replacement.
		return false;
	}
}

async function resolveOrNotify(ctx: ExtensionContext): Promise<ResolvedProject | undefined> {
	const resolution = await resolveProject(ctx.cwd);
	if (!resolution.ok) {
		if (resolution.reason === "git-unavailable") {
			ctx.ui.notify("Git 不可用，无法确定项目收藏库。请检查 Git 后重试。", "error");
		} else if (resolution.reason === "git-failed") {
			ctx.ui.notify(`Git 命令失败，无法确定项目收藏库：${resolution.message}。请修复后重试。`, "error");
		} else {
			ctx.ui.notify(`无法读取当前目录，收藏库未创建：${resolution.message}`, "error");
		}
		return undefined;
	}
	return resolution.project;
}

interface OpenedStore {
	layout: StoreLayout;
	records: PinRecord[];
	corrupt: number;
	futureVersion: number | null;
}

async function openStore(ctx: ExtensionContext, project: ResolvedProject): Promise<OpenedStore | undefined> {
	const layout = layoutFor(defaultStoreRoot(), project.key);
	try {
		await ensureProject(layout, project);
	} catch (error) {
		if (error instanceof StoreError) {
			ctx.ui.notify(error.message, "error");
			return undefined;
		}
		throw error;
	}
	const result = await readPins(layout);
	return {
		layout,
		records: result.records,
		corrupt: result.corrupt,
		futureVersion: result.futureVersion,
	};
}

function describeQuery(query: PinQuery): string {
	const keyword = query.keyword.trim().length > 0 ? `关键词「${query.keyword.trim()}」` : "关键词（无）";
	const tag = query.tag === null ? "标签（全部）" : query.tag === "none" ? "标签 无标签" : `标签 ${query.tag}`;
	return `${keyword} · ${tag}`;
}

function replyLabels(replies: ReplyCandidate[]): string[] {
	const seen = new Map<string, number>();
	return replies.map((reply) => {
		const label = `${reply.firstLine}  ·  ${formatReplyTime(reply.timestamp)}  ·  ${reply.shortId}`;
		const count = (seen.get(label) ?? 0) + 1;
		seen.set(label, count);
		return count === 1 ? label : `${label} (#${count})`;
	});
}

function previewText(text: string): string {
	const lines = sanitizeForDisplay(text).split("\n");
	const head = lines.slice(0, 12).join("\n");
	return lines.length > 12 ? `${head}\n……（共 ${lines.length} 行）` : head;
}

async function askTag(ctx: ExtensionContext): Promise<PinTag | null | undefined> {
	const choice = await ctx.ui.select("选择标签（可跳过）", ["无标签", ...PIN_TAGS]);
	if (choice === undefined) return undefined;
	if (choice === "无标签") return null;
	return PIN_TAGS.find((tag) => tag === choice) ?? null;
}

interface SaveInput {
	kind: "full" | "excerpt";
	title: string;
	body: string;
	tag: PinTag | null;
	source: { sessionId: string; entryId: string };
}

async function saveRecord(
	ctx: ExtensionContext,
	layout: StoreLayout,
	token: { generation: number; sessionId: string; projectKey: string },
	input: SaveInput,
): Promise<PinRecord | undefined> {
	for (let attempt = 0; attempt < 3; attempt += 1) {
		if (!(await stillActive(ctx, token.generation, token.sessionId, token.projectKey))) {
			notifyIfActive(ctx, "会话或项目已切换，已取消保存。", "warning");
			return undefined;
		}
		try {
			return await addPin(layout, { ...input });
		} catch (error) {
			if (!(error instanceof StoreError)) throw error;
			ctx.ui.notify(`保存失败：${error.message}`, "error");
			const retry = await ctx.ui.confirm(
				"保存失败",
				`无法写入收藏库：${error.message}\n待保存文本（可复制后在可写环境重试）：\n${previewText(input.body)}`,
			);
			if (!retry) return undefined;
		}
	}
	ctx.ui.notify("保存仍失败，已放弃本次收藏。", "error");
	return undefined;
}

async function pinCommand(ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify("pi-pinboard 需要在交互式终端中使用。", "error");
		return;
	}
	const project = await resolveOrNotify(ctx);
	if (!project) return;
	const opened = await openStore(ctx, project);
	if (!opened) return;
	const generation = state.generation;
	const sessionId = ctx.sessionManager.getSessionId();

	// SAFETY: SessionManager exposes typed SessionEntry values; listReplies only reads the structural fields it declares.
	const replies = listReplies(ctx.sessionManager.getBranch());
	if (replies.length === 0) {
		ctx.ui.notify("当前分支没有已完成且有正文的助手回复，无法收藏。", "warning");
		return;
	}

	const labels = replyLabels(replies);
	const picked = await ctx.ui.select("选择要收藏的助手回复", labels);
	if (picked === undefined) {
		ctx.ui.notify("已取消收藏。", "info");
		return;
	}
	const reply = replies[labels.indexOf(picked)];
	if (!reply) return;

	const modeChoice = await ctx.ui.select("保存方式", ["保存完整回复", "编辑摘录"]);
	if (modeChoice === undefined) {
		ctx.ui.notify("已取消收藏。", "info");
		return;
	}

	let kind: "full" | "excerpt" = "full";
	let body = reply.text;
	if (modeChoice === "编辑摘录") {
		kind = "excerpt";
		const edited = await ctx.ui.editor("编辑摘录", reply.text);
		if (edited === undefined) {
			ctx.ui.notify("已取消收藏。", "info");
			return;
		}
		if (isBlank(edited)) {
			ctx.ui.notify("摘录内容为空，未保存。", "warning");
			return;
		}
		body = edited;
	}

	const tag = await askTag(ctx);
	if (tag === undefined) {
		ctx.ui.notify("已取消收藏。", "info");
		return;
	}

	const title = deriveTitle(body);
	const confirmed = await ctx.ui.confirm(
		"确认收藏",
		`项目：${project.name}\n类型：${kind === "full" ? "完整回复" : "摘录"}\n标签：${tag ?? "无标签"}\n标题：${title}\n\n${previewText(body)}`,
	);
	if (!confirmed) {
		ctx.ui.notify("已取消收藏。", "info");
		return;
	}

	const record = await saveRecord(ctx, opened.layout, { generation, sessionId, projectKey: project.key }, {
		kind,
		title,
		body,
		tag,
		source: { sessionId, entryId: reply.entryId },
	});
	if (!record) return;
	ctx.ui.notify(`已收藏：${record.title}（${record.id.slice(0, 8)}）`, "info");
}

interface ExportParams {
	ctx: ExtensionContext;
	project: ResolvedProject;
	layout: StoreLayout;
	query: PinQuery;
	token: { generation: number; sessionId: string; projectKey: string };
}

async function runExport(params: ExportParams): Promise<ExportOutcome> {
	const { ctx, project, layout, query, token } = params;
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const fresh = await readPins(layout);
		const matched = queryRecords(fresh.records, query);
		const ids = matched.map((record) => record.id);
		if (matched.length === 0) {
			ctx.ui.notify("没有匹配的收藏，不生成导出文件。", "warning");
			return { status: "empty", count: 0, ids: [], message: "没有匹配的收藏，不生成导出文件。" };
		}
		if (fresh.corrupt > 0) {
			const proceed = await ctx.ui.confirm(
				"有记录无法读取",
				`有 ${fresh.corrupt} 条记录损坏、无法读取。是否继续导出 ${matched.length} 条可读记录？`,
			);
			if (!proceed) {
				ctx.ui.notify("已取消导出。", "info");
				return { status: "empty", count: 0, ids: [], message: "已取消导出。" };
			}
		}
		const defaultDir = defaultExportDir();
		const dirInput = await ctx.ui.input("导出到哪个目录", defaultDir);
		if (dirInput === undefined) {
			ctx.ui.notify("已取消导出。", "info");
			return { status: "empty", count: 0, ids: [], message: "已取消导出。" };
		}
		const dir = dirInput.trim().length > 0 ? dirInput.trim() : defaultDir;
		const target = planExport(project.name, dir);
		const confirmed = await ctx.ui.confirm(
			"导出确认",
			`项目：${project.name}\n条件：${describeQuery(query)}\n条数：${matched.length}\n目标文件：${target}`,
		);
		if (!confirmed) {
			ctx.ui.notify("已取消导出。", "info");
			return { status: "empty", count: 0, ids: [], message: "已取消导出。" };
		}

		if (!(await stillActive(ctx, token.generation, token.sessionId, token.projectKey))) {
			notifyIfActive(ctx, "会话或项目已切换，已取消导出。", "warning");
			return { status: "empty", count: 0, ids: [], message: "会话或项目已切换，已取消。" };
		}
		const rechecked = await readPins(layout);
		const check = recheckIds(rechecked.records, query, ids);
		if (check.status === "empty") {
			ctx.ui.notify("没有匹配的收藏，不生成导出文件。", "warning");
			return { status: "empty", count: 0, ids: [], message: check.message };
		}
		if (check.status === "changed") {
			ctx.ui.notify(`列表在确认后发生变化：${ids.length} 条 → ${check.count} 条，请重新确认。`, "warning");
			continue;
		}
		try {
			const result = await writeExport(dir, project.name, check.records);
			ctx.ui.notify(`已导出 ${result.count} 条到 ${result.path}`, "info");
			return { status: "written", path: result.path, count: result.count, ids: check.ids, message: `已导出 ${result.count} 条` };
		} catch (error) {
			if (error instanceof ExportError) {
				ctx.ui.notify(`导出失败：${error.message}`, "error");
				return { status: "failed", count: 0, ids: [], message: error.message };
			}
			throw error;
		}
	}
	ctx.ui.notify("导出未完成：匹配结果持续变化，请稍后重试。", "warning");
	return { status: "failed", count: 0, ids: [], message: "匹配结果持续变化。" };
}

async function pinsCommand(ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify("pi-pinboard 需要在交互式终端中使用。", "error");
		return;
	}
	const project = await resolveOrNotify(ctx);
	if (!project) return;
	let opened = await openStore(ctx, project);
	if (!opened) return;

	const generation = state.generation;
	const sessionId = ctx.sessionManager.getSessionId();
	const projectKey = project.key;
	const token = { generation, sessionId, projectKey };

	for (;;) {
		// A long-running action (copy, export) may outlive the session; re-check before re-showing
		// the panel so a replaced ctx is never touched.
		if (!(await stillActive(ctx, generation, sessionId, projectKey))) {
			notifyIfActive(ctx, "会话或项目已切换，已取消操作。", "warning");
			break;
		}
		const model = new BoardModel({
			projectName: project.name,
			records: opened.records,
			problems: { corrupt: opened.corrupt, futureVersion: opened.futureVersion },
			keyword: state.keyword,
			tag: state.tag,
			selectedId: state.selectedId,
		});
		const result = await ctx.ui.custom<BoardActionResult>(
			(tui, theme, _kb, done) => {
				activePanelClose = () => done({ action: "close" });
				return new BoardComponent({
					model,
					theme,
					tui,
					onAction: (action) => {
						activePanelClose = null;
						done(action);
					},
				});
			},
			// An overlay never rewrites the editor, so the draft text and cursor survive the panel.
			{ overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "80%" } },
		);
		activePanelClose = null;
		state.keyword = model.keyword;
		state.tag = model.tag;
		state.selectedId = model.selectedId;

		if (result.action === "close") break;
		if (!(await stillActive(ctx, generation, sessionId, projectKey))) {
			notifyIfActive(ctx, "会话或项目已切换，已取消操作。", "warning");
			break;
		}

		// Another window may have removed the record while the panel was open; act on what is on
		// disk now instead of the snapshot the panel rendered.
		const record = result.record ? await getPin(opened.layout, result.record.id) : undefined;
		if (result.record && !record) {
			ctx.ui.notify("该条收藏已不存在，列表已刷新。", "warning");
			const reopened = await openStore(ctx, project);
			if (!reopened) break;
			opened = reopened;
			continue;
		}

		if (result.action === "copy" && record) {
			const outcome = await copyBody(record.body, copyToClipboard);
			ctx.ui.notify(outcome.message, outcome.status === "failed" ? "error" : "info");
			continue;
		}
		if (result.action === "insert" && record) {
			ctx.ui.pasteToEditor(record.body);
			ctx.ui.notify("已插入草稿，未发送。", "info");
			break;
		}
		if (result.action === "delete" && record) {
			const confirmed = await ctx.ui.confirm(
				"删除收藏",
				`删除「${record.title}」？\n只删除这条收藏，不影响原会话、其他收藏和已导出的文件。`,
			);
			if (!confirmed) continue;
			let removed = false;
			try {
				removed = await removePin(opened.layout, record.id);
			} catch (error) {
				if (!(error instanceof StoreError)) throw error;
				ctx.ui.notify(`删除失败：${error.message}`, "error");
				continue;
			}
			ctx.ui.notify(
				removed ? `已删除：${record.title}` : "该条收藏已不存在，列表已刷新。",
				removed ? "info" : "warning",
			);
			const reopened = await openStore(ctx, project);
			if (!reopened) break;
			opened = reopened;
			continue;
		}
		if (result.action === "export") {
			const outcome = await runExport({ ctx, project, layout: opened.layout, query: result.query ?? model.query, token });
			if (outcome.status === "written") break;
			const reopened = await openStore(ctx, project);
			if (!reopened) break;
			opened = reopened;
		}
	}
	state.keyword = "";
	state.tag = null;
	state.selectedId = null;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async () => {
		state = {
			generation: state.generation + 1,
			keyword: "",
			tag: null,
			selectedId: null,
		};
	});

	pi.on("session_shutdown", async () => {
		bumpGeneration();
	});

	pi.registerCommand("pin", {
		description: "收藏当前分支的一条助手回复（完整保存或编辑摘录）",
		handler: async (_args, ctx) => {
			await pinCommand(ctx);
		},
	});

	pi.registerCommand("pins", {
		description: "打开当前项目的收藏面板：搜索、标签、预览、复制、插入草稿、删除与导出",
		handler: async (_args, ctx) => {
			await pinsCommand(ctx);
		},
	});

	const envShortcut = process.env[SHORTCUT_ENV];
	const candidates = (envShortcut ? [envShortcut, ...SHORTCUT_CANDIDATES] : [...SHORTCUT_CANDIDATES]).filter(
		(candidate) => candidate.trim().length > 0,
	);
	const decision = resolveShortcutConflict(candidates);
	if (decision.shortcut !== "") {
		pi.registerShortcut(decision.shortcut, {
			description: "打开项目收藏面板（/pins）",
			handler: async (ctx) => {
				await pinsCommand(ctx);
			},
		});
	}
	if (decision.conflicts.length > 0) {
		pi.on("session_start", (_event, ctx) => {
			ctx.ui.notify(`pi-pinboard 快捷键选择：${decision.reason}`, "warning");
		});
	}
}
