import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveShortcutConflict, userBoundKeys } from "../src/shortcut.ts";

function withKeybindings(content: string): NodeJS.ProcessEnv {
	const dir = mkdtempSync(join(tmpdir(), "pb-keys-"));
	writeFileSync(join(dir, "keybindings.json"), content);
	return { PI_CODING_AGENT_DIR: dir } as NodeJS.ProcessEnv;
}

test("the default shortcut is free of host bindings", () => {
	const decision = resolveShortcutConflict(["ctrl+shift+b", "alt+shift+b"], {});
	assert.equal(decision.shortcut, "ctrl+shift+b");
	assert.equal(decision.reason, "无冲突");
	assert.deepEqual(decision.conflicts, []);
});

test("a host-reserved key is skipped and the next candidate is chosen", () => {
	const decision = resolveShortcutConflict(["ctrl+p", "ctrl+shift+b"], {});
	assert.equal(decision.shortcut, "ctrl+shift+b");
	assert.match(decision.reason, /ctrl\+p 已是 Pi 内置键位/u);
	assert.equal(decision.conflicts.length, 1);
});

test("a key the user already bound is skipped", () => {
	const env = withKeybindings(JSON.stringify({ "custom.action": "ctrl+shift+b" }));
	const decision = resolveShortcutConflict(["ctrl+shift+b", "alt+shift+b"], env);
	assert.equal(decision.shortcut, "alt+shift+b");
	assert.match(decision.reason, /custom\.action/u);
});

test("no usable candidate is reported instead of registering a conflicting key", () => {
	const env = withKeybindings(JSON.stringify({ "custom.action": "ctrl+shift+b" }));
	const decision = resolveShortcutConflict(["ctrl+shift+b"], env);
	assert.equal(decision.shortcut, "");
	assert.match(decision.reason, /占用/u);
});

test("a missing or broken keybindings file falls back to built-in defaults", () => {
	assert.equal(userBoundKeys({ PI_CODING_AGENT_DIR: "/does/not/exist" }).size, 0);
	const env = withKeybindings("{ not json");
	assert.equal(userBoundKeys(env).size, 0);
	assert.equal(resolveShortcutConflict(["ctrl+shift+b"], env).shortcut, "ctrl+shift+b");
});
