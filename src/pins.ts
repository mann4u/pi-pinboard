export const SCHEMA_VERSION = 1 as const;

export type PinKind = "full" | "excerpt";

export const PIN_TAGS = ["Decision", "TODO", "Question", "Snippet"] as const;
export type PinTag = (typeof PIN_TAGS)[number];

export interface PinSource {
	sessionId: string;
	entryId: string;
}

export interface PinRecord {
	schemaVersion: 1;
	id: string;
	kind: PinKind;
	title: string;
	body: string;
	tag: PinTag | null;
	createdAt: string;
	source?: PinSource;
}

/** A tag filter: a specific tag, only untagged records, or every record. */
export type PinTagFilter = PinTag | "none" | null;

export interface PinQuery {
	keyword: string;
	tag: PinTagFilter;
}

export type ParseResult =
	| { status: "ok"; record: PinRecord }
	| { status: "future"; version: number }
	| { status: "invalid"; reason: string };

const TITLE_LIMIT = 60;

/** Normalize a copy of the text used only for matching; the stored body stays untouched. */
export function normalizeForSearch(text: string): string {
	return text.normalize("NFC").toLowerCase().trim();
}

/**
 * Derive a short title from the first non-empty line of the final body. Only the title is
 * truncated; the stored body keeps every character the user confirmed.
 */
export function deriveTitle(body: string): string {
	const line = body.split(/\r?\n/u).find((candidate) => candidate.trim().length > 0) ?? "";
	const trimmed = line.trim().replace(/\s+/gu, " ");
	if (trimmed.length <= TITLE_LIMIT) return trimmed;
	return `${trimmed.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
}

/** A body counts as empty when it holds nothing but whitespace. */
export function isBlank(body: string): boolean {
	return body.trim().length === 0;
}

export function isPinTag(value: unknown): value is PinTag {
	return typeof value === "string" && (PIN_TAGS as readonly string[]).includes(value);
}

export function parseRecord(raw: unknown): ParseResult {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return { status: "invalid", reason: "record is not an object" };
	}
	const value = raw as Record<string, unknown>;
	const version = value.schemaVersion;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
		return { status: "invalid", reason: "schemaVersion is missing or not a positive integer" };
	}
	if (version > SCHEMA_VERSION) {
		return { status: "future", version };
	}
	if (typeof value.id !== "string" || value.id.length === 0) {
		return { status: "invalid", reason: "id is missing" };
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(value.id)) {
		return { status: "invalid", reason: "id contains unsupported characters" };
	}
	if (value.kind !== "full" && value.kind !== "excerpt") {
		return { status: "invalid", reason: "kind must be full or excerpt" };
	}
	if (typeof value.title !== "string" || typeof value.body !== "string") {
		return { status: "invalid", reason: "title and body must be strings" };
	}
	if (isBlank(value.body)) {
		return { status: "invalid", reason: "body is empty" };
	}
	const tag = value.tag ?? null;
	if (tag !== null && !isPinTag(tag)) {
		return { status: "invalid", reason: `unknown tag: ${String(tag)}` };
	}
	if (typeof value.createdAt !== "string" || Number.isNaN(Date.parse(value.createdAt))) {
		return { status: "invalid", reason: "createdAt is not a timestamp" };
	}
	const source = parseSource(value.source);
	if (source === "invalid") {
		return { status: "invalid", reason: "source is malformed" };
	}
	const record: PinRecord = {
		schemaVersion: SCHEMA_VERSION,
		id: value.id,
		kind: value.kind,
		title: value.title,
		body: value.body,
		tag,
		createdAt: value.createdAt,
	};
	if (source) record.source = source;
	return { status: "ok", record };
}

function parseSource(raw: unknown): PinSource | null | undefined | "invalid" {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== "object" || Array.isArray(raw)) return "invalid";
	const value = raw as Record<string, unknown>;
	if (typeof value.sessionId !== "string" || typeof value.entryId !== "string") return "invalid";
	return { sessionId: value.sessionId, entryId: value.entryId };
}

/**
 * Keyword matches the title or the body; a tag filter intersects with the keyword. Clearing every
 * condition returns all records, untagged ones included.
 */
export function matchesQuery(record: PinRecord, query: PinQuery): boolean {
	if (query.tag === "none") {
		if (record.tag !== null) return false;
	} else if (query.tag !== null && record.tag !== query.tag) {
		return false;
	}
	const keyword = normalizeForSearch(query.keyword);
	if (keyword.length === 0) return true;
	return (
		normalizeForSearch(record.title).includes(keyword) || normalizeForSearch(record.body).includes(keyword)
	);
}

/** Newest first, then by id so equal timestamps stay in a stable order. */
export function sortRecords(records: PinRecord[]): PinRecord[] {
	return [...records].sort((left, right) => {
		const time = Date.parse(right.createdAt) - Date.parse(left.createdAt);
		if (time !== 0) return time;
		return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
	});
}

export function queryRecords(records: PinRecord[], query: PinQuery): PinRecord[] {
	return sortRecords(records.filter((record) => matchesQuery(record, query)));
}

/** Serialize with a fixed key order so records diff cleanly and stay readable by hand. */
export function serializeRecord(record: PinRecord): string {
	const ordered: Record<string, unknown> = {
		schemaVersion: record.schemaVersion,
		id: record.id,
		kind: record.kind,
		title: record.title,
		body: record.body,
		tag: record.tag,
		createdAt: record.createdAt,
	};
	if (record.source) ordered.source = { sessionId: record.source.sessionId, entryId: record.source.entryId };
	return `${JSON.stringify(ordered, null, 2)}\n`;
}
