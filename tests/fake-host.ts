import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { BranchEntryLike } from "../src/pi.ts";

export interface FakeUiScript {
	select?: (string | undefined)[];
	confirm?: boolean[];
	editor?: (string | undefined)[];
	input?: (string | undefined)[];
}

export interface FakeHooks {
	/** Called every time the panel is opened, before it is interacted with. */
	onPanelOpen?: (index: number) => void;
	/** Called every time a confirm dialog is shown, before the queued answer is returned. */
	onConfirm?: (index: number, title: string, message: string) => void;
}

export interface FakeHostOptions {
	cwd: string;
	branch?: BranchEntryLike[];
	sessionId?: string;
	editorText?: string;
	/** 0-based cursor position inside editorText. */
	cursor?: number;
	ui?: FakeUiScript;
	hooks?: FakeHooks;
}

export interface BoardHandle {
	/** Feed raw terminal keys to the panel. */
	keys(...keys: string[]): void;
	/** Resolve the panel with an action. */
	action(action: { action: string; record?: { id: string; body: string; title: string }; query?: unknown }): void;
	/** Read the current rendered lines. */
	lines(width?: number): string[];
	/** Current query state of the panel. */
	state(): { keyword: string; tag: unknown; mode: string };
}

export interface FakeHost {
	ctx: ExtensionContext;
	notifications: { message: string; level: string }[];
	confirmations: { title: string; message: string }[];
	editor: { text: string; cursor: number };
	pastes: { text: string; cursor: number }[];
	panels: BoardHandle[];
	/** Expand the queued shortcut handler if the extension registered one. */
	shortcut?: { key: string; handler: (ctx: ExtensionContext) => Promise<void> };
}

/**
 * A minimal interactive host double. It mirrors only the ctx surface the extension uses, so the
 * command flows can be driven without a real terminal; every panel that opens is captured so a
 * test can type keys or resolve it.
 */
export function createFakeHost(options: FakeHostOptions): FakeHost {
	const notifications: { message: string; level: string }[] = [];
	const confirmations: { title: string; message: string }[] = [];
	const pastes: { text: string; cursor: number }[] = [];
	const panels: BoardHandle[] = [];
	const editor = { text: options.editorText ?? "", cursor: options.cursor ?? (options.editorText ?? "").length };
	const ui = options.ui ?? {};
	const hooks = options.hooks ?? {};

	const queues = {
		select: [...(ui.select ?? [])],
		confirm: [...(ui.confirm ?? [])],
		editor: [...(ui.editor ?? [])],
		input: [...(ui.input ?? [])],
	};
	let panelIndex = 0;
	let confirmIndex = 0;

	const ctx = {
		mode: "tui",
		cwd: options.cwd,
		sessionManager: {
			getBranch: () => options.branch ?? [],
			getSessionId: () => options.sessionId ?? "session-test",
			getCwd: () => options.cwd,
		},
		ui: {
			notify: (message: string, level = "info") => {
				notifications.push({ message, level });
			},
			select: async () => queues.select.shift(),
			confirm: async (title: string, message: string) => {
				confirmations.push({ title, message });
				hooks.onConfirm?.(confirmIndex, title, message);
				confirmIndex += 1;
				return queues.confirm.shift() ?? false;
			},
			editor: async () => queues.editor.shift(),
			input: async () => queues.input.shift(),
			getEditorText: () => editor.text,
			setEditorText: (text: string) => {
				editor.text = text;
				editor.cursor = text.length;
			},
			pasteToEditor: (text: string) => {
				const before = editor.text.slice(0, editor.cursor);
				const after = editor.text.slice(editor.cursor);
				editor.text = before + text + after;
				editor.cursor = before.length + text.length;
				pastes.push({ text, cursor: editor.cursor });
			},
			custom: async (factory: (...args: unknown[]) => unknown) => {
				const index = panelIndex;
				panelIndex += 1;
				hooks.onPanelOpen?.(index);
				return await new Promise((resolve) => {
					let settled = false;
					const done = (result: unknown) => {
						if (settled) return;
						settled = true;
						resolve(result);
					};
					const tui = { requestRender: () => undefined };
					const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
					const keybindings = { matches: () => false };
					const component = factory(tui, theme, keybindings, done) as {
						handleInput?: (data: string) => void;
						render?: (width: number) => string[];
					};
					panels.push({
						keys: (...keys: string[]) => {
							for (const key of keys) component.handleInput?.(key);
						},
						action: (action) => done(action),
						lines: (width = 100) => component.render?.(width) ?? [],
						state: () => ({
							keyword: (component as never as { model: { keyword: string } }).model.keyword,
							tag: (component as never as { model: { tag: string | null } }).model.tag,
							mode: (component as never as { model: { mode: string } }).model.mode,
						}),
					});
				});
			},
		},
	} as unknown as ExtensionContext;

	return { ctx, notifications, confirmations, editor, pastes, panels };
}
