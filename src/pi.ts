import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Minimal structural shapes of the session entries this extension reads. */
export interface ContentBlockLike {
	type?: string;
	text?: string;
}

export interface AssistantMessageLike {
	role: string;
	content?: ContentBlockLike[] | string;
	stopReason?: string;
	timestamp?: number;
}

export interface BranchEntryLike {
	type: string;
	id: string;
	timestamp?: string;
	message?: AssistantMessageLike;
}

export interface ReplyCandidate {
	entryId: string;
	timestamp: string;
	/** Full visible text, with Markdown and code preserved. */
	text: string;
	/** First sentence used in the picker. */
	firstLine: string;
	shortId: string;
}

const COMPLETED_STOP_REASONS = new Set(["stop", "length", "toolUse"]);

export function isCompletedAssistant(entry: BranchEntryLike): boolean {
	if (entry.type !== "message") return false;
	const message = entry.message;
	if (!message || message.role !== "assistant") return false;
	if (typeof message.stopReason !== "string" || !COMPLETED_STOP_REASONS.has(message.stopReason)) return false;
	return visibleTextOf(message).trim().length > 0;
}

/** Join every visible text block in order. Thinking blocks and tool calls are skipped. */
export function visibleTextOf(message: AssistantMessageLike): string {
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	const parts: string[] = [];
	for (const block of message.content) {
		if (!block || block.type !== "text" || typeof block.text !== "string") continue;
		if (block.text.trim().length === 0) continue;
		parts.push(block.text);
	}
	return parts.join("\n\n").replace(/^\s*\n/u, "").replace(/\s+$/u, "");
}

export function firstLineOf(text: string, limit = 72): string {
	const line = text.split(/\r?\n/u).find((candidate) => candidate.trim().length > 0) ?? "";
	const trimmed = line.replace(/^[#>\-*\s]+/u, "").trim();
	if (trimmed.length <= limit) return trimmed;
	return `${trimmed.slice(0, limit - 1)}…`;
}

export function formatReplyTime(timestamp: string): string {
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "";
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Newest first, only completed assistant messages with visible text on this branch. */
export function listReplies(branch: readonly BranchEntryLike[]): ReplyCandidate[] {
	const replies: ReplyCandidate[] = [];
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index]!;
		if (!isCompletedAssistant(entry)) continue;
		const text = visibleTextOf(entry.message!);
		replies.push({
			entryId: entry.id,
			timestamp: entry.timestamp ?? new Date(entry.message?.timestamp ?? 0).toISOString(),
			text,
			firstLine: firstLineOf(text),
			shortId: entry.id.slice(0, 8),
		});
	}
	return replies;
}

/** Make terminal control characters visible so a preview never drives the terminal. */
export function sanitizeForDisplay(text: string): string {
	return text
		.replace(/\r\n/gu, "\n")
		.split("")
		.map((char) => {
			const code = char.codePointAt(0)!;
			if (char === "\n" || char === "\t") return char;
			if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
				return `\\x${code.toString(16).padStart(2, "0")}`;
			}
			return char;
		})
		.join("");
}

/** True when the copy is only an unverifiable OSC 52 request to a remote terminal. */
export function isRemoteClipboard(env: NodeJS.ProcessEnv = process.env): boolean {
	return Boolean(
		env.SSH_CONNECTION || env.SSH_CLIENT || env.MOSH_CONNECTION || env.PI_CLIPBOARD_OSC52 === "1",
	);
}

export interface CopyOutcome {
	status: "copied" | "requested" | "failed";
	message: string;
}

export type ClipboardWriter = (text: string) => Promise<void>;

/**
 * Copy the body, reporting whether the local clipboard accepted it or only a remote request was
 * sent. A failure leaves the record available for inserting instead.
 */
export async function copyBody(
	text: string,
	write: ClipboardWriter,
	env: NodeJS.ProcessEnv = process.env,
): Promise<CopyOutcome> {
	const remote = isRemoteClipboard(env);
	try {
		await write(text);
	} catch (error) {
		return { status: "failed", message: `复制失败：${(error as Error).message}。仍可用「插入草稿」。` };
	}
	if (remote) {
		return { status: "requested", message: "已向终端发出复制请求，请在目标位置确认粘贴内容。" };
	}
	return { status: "copied", message: "已复制到剪贴板。" };
}

/** Minimal UI surface used by the command handlers, so tests can supply a fake host. */
export interface HostUI {
	notify(message: string, level: "info" | "warning" | "error"): void;
	select(title: string, options: string[]): Promise<string | undefined>;
	confirm(title: string, message: string): Promise<boolean>;
	editor(title: string, prefill: string): Promise<string | undefined>;
	input(title: string, placeholder: string): Promise<string | undefined>;
	pasteToEditor(text: string): void;
	getEditorText(): string;
}

export function hostUI(ctx: ExtensionContext): HostUI {
	return {
		notify: (message, level) => ctx.ui.notify(message, level),
		select: (title, options) => ctx.ui.select(title, options),
		confirm: (title, message) => ctx.ui.confirm(title, message),
		editor: (title, prefill) => ctx.ui.editor(title, prefill),
		input: (title, placeholder) => ctx.ui.input(title, placeholder),
		pasteToEditor: (text) => ctx.ui.pasteToEditor(text),
		getEditorText: () => ctx.ui.getEditorText(),
	};
}
