import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, matchesKey, truncateToWidth, visibleWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import { PIN_TAGS, queryRecords, type PinQuery, type PinRecord, type PinTag, type PinTagFilter } from "./pins.ts";
import { sanitizeForDisplay } from "./pi.ts";

export type BoardMode = "list" | "search" | "preview";

export interface BoardMessage {
	text: string;
	level: "info" | "warning" | "error";
}

export interface BoardInit {
	projectName: string;
	records: PinRecord[];
	problems: { corrupt: number; futureVersion: number | null };
	keyword?: string;
	tag?: PinTagFilter;
	selectedId?: string | null;
}

export interface BoardTheme {
	fg(color: ThemeColor, text: string): string;
	bold(text: string): string;
}

export const plainTheme: BoardTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
};

const TAG_CYCLE: PinTagFilter[] = [null, ...PIN_TAGS, "none"];

/**
 * Filter and selection state of the panel. It only holds the current query and its results: the
 * stored records and the user's draft stay with the host.
 */
export class BoardModel {
	readonly projectName: string;
	problems: { corrupt: number; futureVersion: number | null };
	records: PinRecord[];
	keyword: string;
	tag: PinTagFilter;
	selectedId: string | null;
	mode: BoardMode = "list";
	scrollOffset = 0;
	message: BoardMessage | null = null;

	constructor(init: BoardInit) {
		this.projectName = init.projectName;
		this.records = init.records;
		this.problems = init.problems;
		this.keyword = init.keyword ?? "";
		this.tag = init.tag ?? null;
		this.selectedId = init.selectedId ?? null;
		this.normalizeSelection();
	}

	get query(): PinQuery {
		return { keyword: this.keyword, tag: this.tag };
	}

	visible(): PinRecord[] {
		return queryRecords(this.records, this.query);
	}

	selected(): PinRecord | undefined {
		const list = this.visible();
		if (list.length === 0) return undefined;
		const index = list.findIndex((record) => record.id === this.selectedId);
		if (index >= 0) return list[index];
		return list[0];
	}

	selectedIndex(): number {
		const list = this.visible();
		const index = list.findIndex((record) => record.id === this.selectedId);
		return index >= 0 ? index : 0;
	}

	private normalizeSelection(): void {
		const list = this.visible();
		if (list.length === 0) {
			this.selectedId = null;
			return;
		}
		if (!list.some((record) => record.id === this.selectedId)) {
			this.selectedId = list[0]!.id;
		}
		const index = list.findIndex((record) => record.id === this.selectedId);
		this.keepVisible(index, list.length);
	}

	private keepVisible(index: number, total: number, rows = 12): void {
		if (total <= rows) {
			this.scrollOffset = 0;
			return;
		}
		if (index < this.scrollOffset) this.scrollOffset = index;
		else if (index >= this.scrollOffset + rows) this.scrollOffset = index - rows + 1;
		this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, total - rows));
	}

	moveSelection(delta: number, rows = 12): void {
		const list = this.visible();
		if (list.length === 0) return;
		const current = this.selectedIndex();
		const next = Math.max(0, Math.min(list.length - 1, current + delta));
		this.selectedId = list[next]!.id;
		this.keepVisible(next, list.length, rows);
	}

	cycleTag(step = 1): void {
		const current = TAG_CYCLE.indexOf(this.tag);
		const next = (current + step + TAG_CYCLE.length) % TAG_CYCLE.length;
		this.tag = TAG_CYCLE[next]!;
		this.normalizeSelection();
	}

	appendChar(char: string): void {
		this.keyword += char;
		this.normalizeSelection();
	}

	backspace(): void {
		this.keyword = Array.from(this.keyword).slice(0, -1).join("");
		this.normalizeSelection();
	}

	clearKeyword(): void {
		this.keyword = "";
		this.normalizeSelection();
	}

	startSearch(): void {
		this.mode = "search";
	}

	endSearch(): void {
		this.mode = "list";
	}

	openPreview(): boolean {
		if (!this.selected()) return false;
		this.mode = "preview";
		return true;
	}

	closePreview(): void {
		this.mode = "list";
	}

	/** Refresh the record list after another window changed the store. */
	reload(records: PinRecord[], problems: { corrupt: number; futureVersion: number | null }): void {
		this.records = records;
		this.problems = problems;
		this.normalizeSelection();
	}

	remove(recordId: string): void {
		this.records = this.records.filter((record) => record.id !== recordId);
		this.normalizeSelection();
	}
}

export interface BoardActionResult {
	action: "close" | "copy" | "insert" | "delete" | "export";
	record?: PinRecord;
	query?: PinQuery;
}

export interface BoardCallbacks {
	onAction(result: BoardActionResult): void;
}

function fit(line: string, width: number): string {
	return truncateToWidth(line, width, "…");
}

function padBetween(left: string, right: string, width: number, _theme?: BoardTheme): string {
	const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right));
	return fit(`${left}${" ".repeat(gap)}${right}`, width);
}

function kindLabel(record: PinRecord): string {
	return record.kind === "full" ? "完整" : "摘录";
}

const PREVIEW_ROWS = 18;

/** Render the panel for one width. Nothing here reads the store or the editor. */
export function renderBoard(model: BoardModel, width: number, theme: BoardTheme = plainTheme): string[] {
	const lines: string[] = [];
	const matches = model.visible();
	const total = model.records.length;

	const title = `${theme.bold(model.projectName)}  /  项目收藏`;
	const counts = `匹配 ${matches.length} / ${total}`;
	lines.push(padBetween(title, counts, width));
	lines.push(fit(`关键词  ${model.keyword || "（无）"}    标签  ${model.tag ?? "全部"}`, width));
	lines.push(fit("─".repeat(Math.max(1, width)), width));

	if (model.mode === "preview") {
		const record = model.selected();
		if (!record) {
			lines.push(fit("没有可预览的收藏。", width));
		} else {
			lines.push(fit(theme.fg("accent", theme.bold(record.title)), width));
			lines.push(
				fit(
					`类型：${kindLabel(record)}    标签：${record.tag ?? "无"}    保存时间：${record.createdAt}`,
					width,
				),
			);
			if (record.source) {
				lines.push(fit(`来源：会话 ${record.source.sessionId.slice(0, 12)}  条目 ${record.source.entryId}`, width));
			}
			lines.push(fit("─".repeat(Math.max(1, width)), width));
			const bodyLines = sanitizeForDisplay(record.body).split("\n");
			for (const bodyLine of bodyLines.slice(0, PREVIEW_ROWS)) {
				lines.push(fit(bodyLine, width));
			}
			if (bodyLines.length > PREVIEW_ROWS) {
				lines.push(fit(theme.fg("dim", `…… 预览已截断，共 ${bodyLines.length} 行（复制与插入仍使用完整正文）`), width));
			}
		}
	} else {
		if (matches.length === 0) {
			lines.push(
				fit(
					model.records.length === 0
						? "这个项目还没有收藏。用 /pin 收藏一条回复。"
						: "没有匹配的收藏，清除关键词或标签后查看全部。",
					width,
				),
			);
		}
		const rows = 12;
		const window = matches.slice(model.scrollOffset, model.scrollOffset + rows);
		const selectedIndex = model.selectedIndex();
		for (let offset = 0; offset < window.length; offset += 1) {
			const record = window[offset]!;
			const index = model.scrollOffset + offset;
			const marker = index === selectedIndex ? "›" : " ";
			const label = `${marker} ${truncateToWidth(record.title, Math.max(8, width - 28), "…")}`;
			const meta = `${kindLabel(record)} · ${record.tag ?? "无标签"} · ${record.id.slice(0, 4).toUpperCase()}`;
			lines.push(padBetween(index === selectedIndex ? theme.fg("accent", label) : label, theme.fg("dim", meta), width));
		}
		if (matches.length > rows) {
			lines.push(fit(theme.fg("dim", `显示 ${model.scrollOffset + 1}–${model.scrollOffset + window.length} / ${matches.length}`), width));
		}
	}

	lines.push(fit("─".repeat(Math.max(1, width)), width));
	const exportCount = matches.length;
	const footer =
		model.mode === "preview"
			? "Esc 返回    c 复制    i 插入草稿    d 删除本条    e 导出"
			: model.mode === "search"
				? "输入关键词   Backspace 删除   Enter 完成   Esc 取消搜索"
				: "↑↓ 选择   / 搜索   Tab 标签   Enter 预览   c 复制   i 插入草稿   d 删除本条   e 导出   Esc 关闭";
	lines.push(fit(theme.fg("dim", footer.replace("e 导出", `e 导出 ${exportCount} 条`)), width));

	if (model.problems.corrupt > 0) {
		lines.push(fit(theme.fg("warning", `有 ${model.problems.corrupt} 条记录无法读取，已保留原文件。`), width));
	}
	if (model.problems.futureVersion !== null) {
		lines.push(fit(theme.fg("warning", `发现格式版本 ${model.problems.futureVersion} 的收藏，请升级扩展后查看。`), width));
	}
	if (model.message) {
		const color = model.message.level === "error" ? "error" : model.message.level === "warning" ? "warning" : "success";
		lines.push(fit(theme.fg(color, model.message.text), width));
	}
	return lines;
}

export interface BoardComponentOptions {
	model: BoardModel;
	theme: BoardTheme;
	tui: TUI;
	onAction: (result: BoardActionResult) => void;
}

/** The interactive panel: navigation and action dispatch only. */
export class BoardComponent implements Component {
	private readonly model: BoardModel;
	private readonly theme: BoardTheme;
	private readonly tui: TUI;
	private readonly onAction: (result: BoardActionResult) => void;

	constructor(options: BoardComponentOptions) {
		this.model = options.model;
		this.theme = options.theme;
		this.tui = options.tui;
		this.onAction = options.onAction;
	}

	invalidate(): void {
		// No cached rendering state.
	}

	render(width: number): string[] {
		return renderBoard(this.model, width, this.theme);
	}

	handleInput(data: string): void {
		const model = this.model;
		if (matchesKey(data, "escape")) {
			if (model.mode === "preview") model.closePreview();
			else if (model.mode === "search") model.endSearch();
			else this.emit({ action: "close" });
			this.tui.requestRender();
			return;
		}
		if (model.mode === "search") {
			if (matchesKey(data, "enter")) model.endSearch();
			else if (matchesKey(data, "backspace")) model.backspace();
			else {
				const char = decodePrintableKey(data) ?? (data.length === 1 && data >= " " ? data : undefined);
				if (char !== undefined) model.appendChar(char);
			}
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "up") || (model.mode === "preview" && matchesKey(data, "ctrl+p"))) {
			model.moveSelection(-1);
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "down")) {
			model.moveSelection(1);
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "tab")) {
			model.cycleTag(1);
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "shift+tab")) {
			model.cycleTag(-1);
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "enter")) {
			if (model.mode === "list") model.openPreview();
			else model.closePreview();
			this.tui.requestRender();
			return;
		}
		if (data === "/") {
			model.startSearch();
			this.tui.requestRender();
			return;
		}
		const record = model.selected();
		if (data === "c" && record) {
			this.emit({ action: "copy", record });
			return;
		}
		if (data === "i" && record) {
			this.emit({ action: "insert", record });
			return;
		}
		if (data === "d" && record) {
			this.emit({ action: "delete", record });
			return;
		}
		if (data === "e") {
			this.emit({ action: "export", query: model.query });
			return;
		}
		this.tui.requestRender();
	}

	private emit(result: BoardActionResult): void {
		this.onAction(result);
	}
}

export type { Component };
