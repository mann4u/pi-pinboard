import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { KeyId } from "@earendil-works/pi-tui";

/** Keys the host reserves for itself in Pi 1.10.0 (see docs/keybindings.md). */
const HOST_DEFAULT_KEYS = new Set([
	"escape",
	"ctrl+c",
	"ctrl+d",
	"ctrl+z",
	"shift+tab",
	"ctrl+s",
	"ctrl+p",
	"shift+ctrl+p",
	"alt+p",
	"ctrl+l",
	"ctrl+o",
	"ctrl+t",
	"ctrl+n",
	"ctrl+g",
	"ctrl+x",
	"alt+enter",
	"ctrl+q",
	"alt+up",
	"alt+q",
	"ctrl+v",
	"alt+v",
	"ctrl+up",
	"ctrl+shift+up",
	"ctrl+down",
	"ctrl+shift+down",
	"ctrl+shift+f",
	"ctrl+f",
	"alt+left",
	"ctrl+left",
	"alt+right",
	"ctrl+right",
	"shift+l",
	"shift+t",
	"ctrl+r",
	"ctrl+backspace",
	"shift+ctrl+o",
	"ctrl+shift+o",
	"alt+down",
	"ctrl+a",
	"ctrl+b",
	"ctrl+e",
	"ctrl+f",
	"ctrl+h",
	"ctrl+i",
	"ctrl+j",
	"ctrl+k",
	"ctrl+u",
	"ctrl+w",
	"ctrl+y",
	"alt+b",
	"alt+f",
	"alt+d",
	"alt+backspace",
	"alt+delete",
	"alt+y",
	"ctrl+alt+]",
	"ctrl+]",
	"ctrl+home",
	"ctrl+end",
	"ctrl+shift+g",
]);

export interface ShortcutDecision {
	shortcut: KeyId | "";
	reason: string;
	/** Candidates skipped before the winner was chosen (or all candidates when none is usable). */
	conflicts: string[];
}

/** Keys the user has already bound, action name included. */
export function userBoundKeys(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
	const bound = new Map<string, string>();
	const dir = env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	let raw: string;
	try {
		raw = readFileSync(join(dir, "keybindings.json"), "utf8");
	} catch {
		return bound;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return bound;
	}
	if (typeof parsed !== "object" || parsed === null) return bound;
	for (const [action, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (action.startsWith("$")) continue;
		const keys = Array.isArray(value) ? value : [value];
		for (const key of keys) {
			if (typeof key === "string") bound.set(key.trim().toLowerCase(), action);
		}
	}
	return bound;
}

/**
 * Pick the first candidate shortcut that neither the host defaults nor the user's keybindings
 * already claim, and explain the conflicts that were skipped.
 */
export function resolveShortcutConflict(
	candidates: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
): ShortcutDecision {
	const user = userBoundKeys(env);
	const skipped: string[] = [];
	for (const candidate of candidates) {
		const normalized = candidate.trim().toLowerCase();
		if (normalized.length === 0) continue;
		if (HOST_DEFAULT_KEYS.has(normalized)) {
			skipped.push(`${normalized} 已是 Pi 内置键位`);
			continue;
		}
		const owner = user.get(normalized);
		if (owner) {
			skipped.push(`${normalized} 已被用户键位 ${owner} 占用`);
			continue;
		}
		return { shortcut: normalized as KeyId, reason: skipped.join("；") || "无冲突", conflicts: skipped };
	}
	return { shortcut: "", reason: skipped.join("；") || "所有候选键位均被占用", conflicts: skipped };
}
