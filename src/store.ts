import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, link, mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	isBlank,
	isPinTag,
	parseRecord,
	SCHEMA_VERSION,
	serializeRecord,
	type PinKind,
	type PinRecord,
	type PinSource,
	type PinTag,
} from "./pins.ts";
import { sameIdentity, type ProjectDescriptor, type ResolvedProject } from "./project.ts";

export const STORE_VERSION = "v1";

export interface StoreLayout {
	root: string;
	projectDir: string;
	pinsDir: string;
	tmpDir: string;
	metaFile: string;
}

export interface ProjectMeta extends ProjectDescriptor {
	storeVersion: string;
	name: string;
}

export interface NewPinInput {
	kind: PinKind;
	title: string;
	body: string;
	tag: PinTag | null;
	source?: PinSource;
	now?: Date;
}

export interface ReadResult {
	records: PinRecord[];
	/** Files that could not be parsed, counted so the UI can report them. */
	corrupt: number;
	/** Highest future schema version encountered, if any. */
	futureVersion: number | null;
	corruptFiles: string[];
	futureFiles: string[];
}

export type StoreErrorCode = "not-writable" | "identity-conflict" | "future-format" | "corrupt-meta" | "invalid-input";

export class StoreError extends Error {
	readonly code: StoreErrorCode;
	constructor(code: StoreErrorCode, message: string) {
		super(message);
		this.name = "StoreError";
		this.code = code;
	}
}

export function defaultStoreRoot(): string {
	return process.env.PI_PINBOARD_HOME ?? join(homedir(), ".pi-pinboard", STORE_VERSION);
}

export function layoutFor(root: string, projectKey: string): StoreLayout {
	const projectDir = join(root, "projects", projectKey);
	return {
		root,
		projectDir,
		pinsDir: join(projectDir, "pins"),
		tmpDir: join(projectDir, "tmp"),
		metaFile: join(projectDir, "project.json"),
	};
}

type FileRead = { status: "ok"; value: unknown } | { status: "missing" } | { status: "corrupt" };

async function readJsonFile(path: string): Promise<FileRead> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? { status: "missing" } : { status: "corrupt" };
	}
	try {
		return { status: "ok", value: JSON.parse(text) as unknown };
	} catch {
		return { status: "corrupt" };
	}
}

/**
 * Read or create the project description. A different directory that reused this path keeps the
 * old partition on disk but is reported as a conflict instead of showing its records.
 */
export async function ensureProject(layout: StoreLayout, project: ResolvedProject): Promise<void> {
	await mkdir(layout.pinsDir, { recursive: true, mode: 0o700 });
	await mkdir(layout.tmpDir, { recursive: true, mode: 0o700 });

	const existing = await readJsonFile(layout.metaFile);
	if (existing.status === "corrupt") {
		throw new StoreError("corrupt-meta", `${layout.metaFile} 已损坏，无法确认这个分区属于哪个目录。请先备份后手动处理该文件。`);
	}
	if (existing.status === "ok") {
		const meta = existing.value as Partial<ProjectMeta>;
		if (
			typeof meta !== "object" ||
			meta === null ||
			typeof meta.storeVersion !== "string" ||
			meta.kind !== project.kind ||
			typeof meta.path !== "string" ||
			!meta.identity ||
			!sameIdentity(meta.identity, project.identity)
		) {
			throw new StoreError(
				"identity-conflict",
				`已有分区属于另一个目录或格式不完整。确认不再需要其中的收藏后，再手动处理 ${layout.projectDir}。`,
			);
		}
		if (meta.storeVersion !== STORE_VERSION) {
			throw new StoreError(
				"future-format",
				`${layout.metaFile} 由另一个版本的 pinboard（${meta.storeVersion}）写入，当前版本为 ${STORE_VERSION}。`,
			);
		}
		return;
	}

	const meta: ProjectMeta = {
		storeVersion: STORE_VERSION,
		kind: project.kind,
		path: project.path,
		identity: project.identity,
		name: project.name,
	};
	const tmp = join(layout.tmpDir, `meta-${randomUUID()}.json`);
	await writeExclusive(tmp, `${JSON.stringify(meta, null, 2)}\n`);
	try {
		await link(tmp, layout.metaFile);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	} finally {
		await unlink(tmp).catch(() => undefined);
	}
}

async function writeExclusive(path: string, content: string): Promise<void> {
	const handle = await open(path, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
	try {
		await handle.writeFile(content, "utf8");
		await handle.sync();
	} finally {
		await handle.close();
	}
}

function isWritableError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "ENOSPC";
}

/**
 * Publish a record under its own file. The record is written completely to a private temporary
 * file first and then linked into place, so readers never observe a partial record and two
 * writers never overwrite each other.
 */
export async function addPin(layout: StoreLayout, input: NewPinInput): Promise<PinRecord> {
	if (isBlank(input.body)) {
		throw new StoreError("invalid-input", "收藏正文不能为空。");
	}
	if (input.tag !== null && !isPinTag(input.tag)) {
		throw new StoreError("invalid-input", `未知标签：${String(input.tag)}`);
	}
	const now = input.now ?? new Date();
	try {
		await mkdir(layout.tmpDir, { recursive: true, mode: 0o700 });
		await mkdir(layout.pinsDir, { recursive: true, mode: 0o700 });
	} catch (error) {
		if (isWritableError(error)) {
			throw new StoreError("not-writable", `Cannot write to ${layout.pinsDir}: ${(error as Error).message}`);
		}
		throw error;
	}

	for (let attempt = 0; attempt < 5; attempt += 1) {
		const record: PinRecord = {
			schemaVersion: SCHEMA_VERSION,
			id: randomUUID(),
			kind: input.kind,
			title: input.title,
			body: input.body,
			tag: input.tag,
			createdAt: now.toISOString(),
		};
		if (input.source) record.source = input.source;

		const tmp = join(layout.tmpDir, `pin-${record.id}.json`);
		try {
			await writeExclusive(tmp, serializeRecord(record));
			const target = join(layout.pinsDir, `${record.id}.json`);
			await link(tmp, target);
			await chmod(target, 0o600).catch(() => undefined);
			return record;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			if (isWritableError(error)) {
				throw new StoreError("not-writable", `Cannot write to ${layout.pinsDir}: ${(error as Error).message}`);
			}
			throw error;
		} finally {
			await unlink(tmp).catch(() => undefined);
		}
	}
	throw new StoreError("not-writable", "Could not find a free record id after five attempts.");
}

/** Read every complete record. Corrupt or future files are counted, never rewritten. */
export async function readPins(layout: StoreLayout): Promise<ReadResult> {
	const result: ReadResult = {
		records: [],
		corrupt: 0,
		futureVersion: null,
		corruptFiles: [],
		futureFiles: [],
	};
	let names: string[];
	try {
		names = await readdir(layout.pinsDir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
		throw error;
	}

	const seen = new Set<string>();
	for (const name of names.sort()) {
		if (!name.endsWith(".json") || name.startsWith(".")) continue;
		const path = join(layout.pinsDir, name);
		let raw: unknown;
		try {
			raw = JSON.parse(await readFile(path, "utf8")) as unknown;
		} catch {
			result.corrupt += 1;
			result.corruptFiles.push(name);
			continue;
		}
		const parsed = parseRecord(raw);
		if (parsed.status === "invalid") {
			result.corrupt += 1;
			result.corruptFiles.push(name);
			continue;
		}
		if (parsed.status === "future") {
			result.futureVersion = Math.max(result.futureVersion ?? 0, parsed.version);
			result.futureFiles.push(name);
			continue;
		}
		if (seen.has(parsed.record.id)) continue;
		seen.add(parsed.record.id);
		result.records.push(parsed.record);
	}
	return result;
}

export async function getPin(layout: StoreLayout, id: string): Promise<PinRecord | undefined> {
	const existing = await readJsonFile(join(layout.pinsDir, `${id}.json`));
	if (existing.status !== "ok") return undefined;
	const parsed = parseRecord(existing.value);
	return parsed.status === "ok" ? parsed.record : undefined;
}

/** Remove exactly one record. The caller decides what to show when it is already gone. */
export async function removePin(layout: StoreLayout, id: string): Promise<boolean> {
	try {
		await unlink(join(layout.pinsDir, `${id}.json`));
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return false;
		if (isWritableError(error)) {
			throw new StoreError("not-writable", `Cannot delete ${id}: ${(error as Error).message}`);
		}
		throw error;
	}
}

/** True when the store directory can be created and written to. */
export async function checkWritable(layout: StoreLayout): Promise<boolean> {
	try {
		await mkdir(layout.pinsDir, { recursive: true, mode: 0o700 });
		await mkdir(layout.tmpDir, { recursive: true, mode: 0o700 });
		const probe = join(layout.tmpDir, `probe-${randomUUID()}`);
		await writeExclusive(probe, "");
		await unlink(probe);
		return true;
	} catch {
		return false;
	}
}
