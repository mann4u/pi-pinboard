import assert from "node:assert/strict";
import test from "node:test";
import {
	copyBody,
	firstLineOf,
	formatReplyTime,
	isCompletedAssistant,
	isRemoteClipboard,
	listReplies,
	sanitizeForDisplay,
	visibleTextOf,
	type BranchEntryLike,
} from "../src/pi.ts";

function assistant(id: string, content: unknown[], stopReason = "stop", timestamp = "2026-04-14T08:00:00.000Z"): BranchEntryLike {
	return {
		type: "message",
		id,
		timestamp,
		message: { role: "assistant", content: content as never, stopReason },
	};
}

test("P03 only completed assistant messages with visible text are listed", () => {
	const branch: BranchEntryLike[] = [
		assistant("a1", [{ type: "text", text: "First reply" }]),
		assistant("a2", [{ type: "thinking", thinking: "hidden" }, { type: "toolCall", id: "t", name: "bash" }]),
		assistant("a3", [{ type: "text", text: "   " }]),
		assistant("a4", [{ type: "text", text: "Still streaming" }], "pending"),
		assistant("a5", [{ type: "text", text: "Was aborted" }], "aborted"),
		{ type: "message", id: "u1", timestamp: "2026-04-14T08:00:01.000Z", message: { role: "user", content: "question" } },
		{ type: "message", id: "tr1", timestamp: "2026-04-14T08:00:02.000Z", message: { role: "toolResult", content: "output" } },
		assistant("a6", [{ type: "text", text: "Latest reply" }], "stop", "2026-04-14T08:00:03.000Z"),
	];
	const replies = listReplies(branch);
	assert.deepEqual(replies.map((reply) => reply.entryId), ["a6", "a1"]);
});

test("P03 visible text joins text blocks in order and skips thinking and tool calls", () => {
	const message = {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "secret" },
			{ type: "text", text: "Use the second approach." },
			{ type: "toolCall", id: "call-1", name: "bash" },
			{ type: "text", text: "```ts\nconst a = 1;\n```" },
		] as never,
		stopReason: "stop",
	};
	const text = visibleTextOf(message);
	assert.equal(text, "Use the second approach.\n\n```ts\nconst a = 1;\n```");
	assert.equal(text.includes("secret"), false);
	assert.equal(text.includes("call-1"), false);
});

test("P03 a branch with a fork lists only the current branch", () => {
	const main = [assistant("root", [{ type: "text", text: "root reply" }])];
	const forked = [assistant("fork", [{ type: "text", text: "fork reply" }])];
	assert.deepEqual(listReplies(forked).map((reply) => reply.entryId), ["fork"]);
	assert.deepEqual(listReplies(main).map((reply) => reply.entryId), ["root"]);
});

test("P04 first line summary drops Markdown markers and truncates the title only", () => {
	assert.equal(firstLineOf("\n# 切换默认服务只影响新对话\n\n正文"), "切换默认服务只影响新对话");
	const long = firstLineOf("一二三四五六七八九十".repeat(20), 12);
	assert.equal(long.length, 12);
	assert.equal(long.endsWith("…"), true);
});

test("P03 reply time is formatted for the picker", () => {
	const formatted = formatReplyTime("2026-04-14T08:15:00.000Z");
	assert.match(formatted, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u);
});

test("P11 preview escapes control characters instead of writing them to the terminal", () => {
	const sanitized = sanitizeForDisplay("a\u001b[31mred\u0007b\r\nc\td");
	assert.equal(sanitized.includes("\u001b"), false);
	assert.equal(sanitized.includes("\u0007"), false);
	assert.equal(sanitized.includes("\\x1b"), true);
	assert.equal(sanitized.includes("\\x07"), true);
	assert.equal(sanitized.includes("\t"), true);
});

test("P11 remote terminals and clipboard failures are reported honestly", async () => {
	const local = await copyBody("hello", async () => undefined, {});
	assert.equal(local.status, "copied");
	const remote = await copyBody("hello", async () => undefined, { SSH_CONNECTION: "1 2 3 4" });
	assert.equal(remote.status, "requested");
	assert.match(remote.message, /确认/u);
	const failed = await copyBody(
		"hello",
		async () => {
			throw new Error("Clipboard unavailable");
		},
		{},
	);
	assert.equal(failed.status, "failed");
	assert.match(failed.message, /插入草稿/u);
	assert.equal(isRemoteClipboard({ PI_CLIPBOARD_OSC52: "1" }), true);
	assert.equal(isRemoteClipboard({}), false);
});

test("P03 a completed message with only thinking blocks is not collectable", () => {
	const entry = assistant("a1", [{ type: "thinking", thinking: "only thinking" }]);
	assert.equal(isCompletedAssistant(entry), false);
});
