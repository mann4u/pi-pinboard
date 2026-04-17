import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { link, mkdir, open, readdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { queryRecords, type PinQuery, type PinRecord } from "./pins.ts";

export function defaultExportDir(): string {
	if (process.env.PI_PINBOARD_EXPORT_DIR) return process.env.PI_PINBOARD_EXPORT_DIR;
	return join(homedir(), "pi-pinboard-exports");
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

function dayStamp(date: Date): string {
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function dateLabel(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Escape Markdown syntax in a title; the body is kept exactly as the user confirmed it. */
export function escapeTitle(title: string): string {
	return title.replace(/([\\`*_{}[\]()#+\-.!|>~])/gu, "\\$1");
}

/**
 * Render the export. The first line is the project name, then every record in list order with its
 * title, tag, date and original body. Local paths and session ids are omitted on purpose.
 */
export function renderMarkdown(projectName: string, records: readonly PinRecord[]): string {
	const lines: string[] = [`# ${escapeTitle(projectName)}`, ""];
	for (const record of records) {
		lines.push(`## ${escapeTitle(record.title)}`, "");
		const meta: string[] = [];
		meta.push(`标签：${record.tag ?? "无"}`);
		meta.push(`日期：${dateLabel(record.createdAt)}`);
		meta.push(`类型：${record.kind === "full" ? "完整" : "摘录"}`);
		lines.push(`- ${meta.join(" · ")}`, "");
		lines.push(record.body.replace(/\r\n/gu, "\n").replace(/\s+$/u, ""), "", "---", "");
	}
	return `${lines.join("\n").replace(/\n+$/u, "")}\n`;
}

export interface ExportPlan {
	records: PinRecord[];
	ids: string[];
	projectName: string;
	dir: string;
	query: PinQuery;
	targetHint: string;
}

export function planExport(projectName: string, dir: string, query: PinQuery, now = new Date()): string {
	return join(dir, `${sanitizeFileName(projectName)}-pins-${dayStamp(now)}.md`);
}

export function sanitizeFileName(name: string): string {
	const cleaned = name.replace(/[\\/:*?"<>|]/gu, "-").replace(/\s+/gu, " ").trim();
	return cleaned.length > 0 ? cleaned.slice(0, 60) : "pinboard";
}

export interface WriteResult {
	path: string;
	count: number;
}

export class ExportError extends Error {
	readonly code: "not-writable" | "empty";
	constructor(code: "not-writable" | "empty", message: string) {
		super(message);
		this.name = "ExportError";
		this.code = code;
	}
}

function isWritableError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "ENOSPC";
}

async function nextFreeName(dir: string, base: string): Promise<string> {
	let suffix = 1;
	let candidate = `${base}.md`;
	const taken = new Set(await readdir(dir));
	while (taken.has(candidate)) {
		suffix += 1;
		candidate = `${base}-${suffix}.md`;
	}
	return join(dir, candidate);
}

/**
 * Write the records to a new Markdown file without overwriting an existing one. The content is
 * written and flushed to a temporary file first and only then linked into place, so a cancelled or
 * failed export never leaves a partial file that looks like a finished export.
 */
export async function writeExport(dir: string, projectName: string, records: PinRecord[], now = new Date()): Promise<WriteResult> {
	if (records.length === 0) {
		throw new ExportError("empty", "没有匹配的收藏，不生成导出文件。");
	}
	const content = renderMarkdown(projectName, records);
	try {
		await mkdir(dir, { recursive: true, mode: 0o700 });
	} catch (error) {
		if (isWritableError(error)) throw new ExportError("not-writable", `无法创建导出目录 ${dir}：${(error as Error).message}`);
		throw error;
	}

	const base = `${sanitizeFileName(projectName)}-pins-${dayStamp(now)}`;
	const tmp = join(dir, `.pinboard-export-${randomUUID()}.tmp`);
	try {
		const handle = await open(tmp, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
		try {
			await handle.writeFile(content, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		for (let attempt = 0; attempt < 20; attempt += 1) {
			const target = await nextFreeName(dir, base);
			try {
				await link(tmp, target);
				return { path: target, count: records.length };
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
				throw error;
			}
		}
		throw new ExportError("not-writable", `无法在 ${dir} 找到可用的导出文件名。`);
	} catch (error) {
		if (error instanceof ExportError) throw error;
		if (isWritableError(error)) throw new ExportError("not-writable", `无法写入 ${dir}：${(error as Error).message}`);
		throw error;
	} finally {
		await unlink(tmp).catch(() => undefined);
	}
}

export interface ExportOutcome {
	status: "written" | "empty" | "changed" | "failed";
	path?: string;
	count: number;
	ids: string[];
	message: string;
}

export interface RecheckOutcome {
	status: "stable" | "changed" | "empty";
	count: number;
	ids: string[];
	message: string;
}

/** Re-query the store and report when another window changed which records match. */
export function recheckIds(records: readonly PinRecord[], query: PinQuery, previousIds: readonly string[]): RecheckOutcome {
	const current = queryRecords([...records], query);
	const ids = current.map((record) => record.id);
	if (ids.length === 0) {
		return { status: "empty", count: 0, ids, message: "没有匹配的收藏。" };
	}
	const changed = ids.length !== previousIds.length || ids.some((id, index) => id !== previousIds[index]);
	return {
		status: changed ? "changed" : "stable",
		count: current.length,
		ids,
		message: changed ? `匹配结果已变化，当前为 ${ids.length} 条，请重新确认。` : "匹配结果未变化。",
	};
}
