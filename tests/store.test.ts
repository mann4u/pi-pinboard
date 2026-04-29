import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
	addPin,
	checkWritable,
	defaultStoreRoot,
	ensureProject,
	getPin,
	layoutFor,
	readPins,
	removePin,
	StoreError,
	STORE_VERSION,
} from "../src/store.ts";
import { resolveProject } from "../src/project.ts";
import { deriveTitle, isBlank, type PinRecord } from "../src/pins.ts";
import { tempDir } from "./helpers.ts";

async function projectFor(dir: string) {
	const result = await resolveProject(dir);
	assert.equal(result.ok, true, result.ok ? "" : result.message);
	if (!result.ok) throw new Error("unreachable");
	return result.project;
}

async function freshStore() {
	const root = tempDir("pb-store-");
	const project = await projectFor(tempDir("pb-proj-"));
	const layout = layoutFor(root, project.key);
	await ensureProject(layout, project);
	return layout;
}

test("a stored record round-trips through its own file", async () => {
	const layout = await freshStore();
	const record = await addPin(layout, {
		kind: "excerpt",
		title: deriveTitle("切换默认服务只影响新对话"),
		body: "切换默认服务只影响新对话",
		tag: "Decision",
		source: { sessionId: "demo-session", entryId: "d12ac301" },
		now: new Date("2026-04-14T08:00:00Z"),
	});
	assert.equal(record.schemaVersion, 1);
	assert.equal(record.createdAt, "2026-04-14T08:00:00.000Z");

	const { records, corrupt } = await readPins(layout);
	assert.equal(corrupt, 0);
	assert.deepEqual(records, [record]);
	assert.deepEqual(await getPin(layout, record.id), record);
});

test("untagged records store tag null and may omit source", async () => {
	const layout = await freshStore();
	const record = await addPin(layout, { kind: "full", title: "Note", body: "Body text", tag: null });
	assert.equal(record.tag, null);
	assert.equal(record.source, undefined);
	const { records } = await readPins(layout);
	assert.deepEqual(records, [record]);
});

test("saving rejects blank bodies and unknown tags", async () => {
	const layout = await freshStore();
	assert.equal(isBlank("   \n\t "), true);
	await assert.rejects(
		() => addPin(layout, { kind: "full", title: "x", body: "  ", tag: null }),
		(error: unknown) => error instanceof StoreError && error.code === "invalid-input",
	);
	await assert.rejects(
		() => addPin(layout, { kind: "full", title: "x", body: "ok", tag: "Nope" as never }),
		(error: unknown) => error instanceof StoreError && error.code === "invalid-input",
	);
	const { records, corrupt } = await readPins(layout);
	assert.equal(records.length, 0);
	assert.equal(corrupt, 0);
});

test("concurrent writers in two processes keep every record unique and whole", async () => {
	const layout = await freshStore();
	const script = join(tempDir("pb-worker-"), "worker.ts");
	writeFileSync(
		script,
		`import { addPin } from ${JSON.stringify(new URL("../src/store.ts", import.meta.url).pathname)};
const layout = JSON.parse(process.argv[2]);
for (let index = 0; index < 50; index += 1) {
  await addPin(layout, { kind: "full", title: \`worker-\${process.argv[3]}-\${index}\`, body: \`body \${index}\`, tag: null });
}
`,
	);
	const { spawn } = await import("node:child_process");
	const run = (worker: string) =>
		new Promise<void>((resolve, reject) => {
			const child = spawn(process.execPath, [script, JSON.stringify(layout), worker], { stdio: "inherit" });
			child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`worker ${worker} exited ${code}`))));
		});
	await Promise.all([run("a"), run("b")]);

	const { records, corrupt } = await readPins(layout);
	assert.equal(corrupt, 0);
	assert.equal(records.length, 100);
	assert.equal(new Set(records.map((record) => record.id)).size, 100);
});

test("a temporary file left by an interrupted write is not listed", async () => {
	const layout = await freshStore();
	const kept = await addPin(layout, { kind: "full", title: "kept", body: "kept", tag: null });
	writeFileSync(join(layout.tmpDir, "pin-interrupted.json"), '{"schemaVersion":1,"id":"half');
	const { records, corrupt } = await readPins(layout);
	assert.deepEqual(records, [kept]);
	assert.equal(corrupt, 0);
});

test("deleting one record leaves the rest and a stale handle cannot recreate it", async () => {
	const layout = await freshStore();
	const first = await addPin(layout, { kind: "full", title: "full", body: "full body", tag: null });
	const second = await addPin(layout, { kind: "excerpt", title: "excerpt", body: "excerpt body", tag: "Decision" });
	assert.equal(await removePin(layout, first.id), true);
	assert.equal(await removePin(layout, first.id), false);
	assert.equal(await getPin(layout, first.id), undefined);
	const { records } = await readPins(layout);
	assert.deepEqual(records, [second]);
});

test("corrupt and future files are reported without being rewritten", async () => {
	const layout = await freshStore();
	const good = await addPin(layout, { kind: "full", title: "good", body: "good body", tag: null });
	const corruptPath = join(layout.pinsDir, "broken.json");
	writeFileSync(corruptPath, "{ not json");
	const futurePath = join(layout.pinsDir, "future.json");
	const future = { schemaVersion: 9, id: "future", kind: "full", title: "t", body: "b", tag: null, createdAt: "2026-04-14T08:00:00Z" };
	writeFileSync(futurePath, JSON.stringify(future));

	const result = await readPins(layout);
	assert.deepEqual(result.records, [good]);
	assert.equal(result.corrupt, 1);
	assert.deepEqual(result.corruptFiles, ["broken.json"]);
	assert.equal(result.futureVersion, 9);
	assert.deepEqual(result.futureFiles, ["future.json"]);
	assert.equal(await (await import("node:fs/promises")).readFile(corruptPath, "utf8"), "{ not json");
});

test("a read-only store keeps readable records and reports a failed save", async () => {
	const layout = await freshStore();
	await addPin(layout, { kind: "full", title: "before", body: "before", tag: null });
	const { chmodSync } = await import("node:fs");
	chmodSync(layout.pinsDir, 0o500);
	chmodSync(layout.tmpDir, 0o500);
	try {
		const { records } = await readPins(layout);
		assert.equal(records.length, 1);
		await assert.rejects(
			() => addPin(layout, { kind: "full", title: "after", body: "after", tag: null }),
			(error: unknown) => error instanceof StoreError && error.code === "not-writable",
		);
		assert.equal(await checkWritable(layout), false);
	} finally {
		chmodSync(layout.pinsDir, 0o700);
		chmodSync(layout.tmpDir, 0o700);
	}
});

test("a reused path with a different directory identity is isolated", async () => {
	const root = tempDir("pb-store-");
	const project = await projectFor(tempDir("pb-proj-"));
	const layout = layoutFor(root, project.key);
	await ensureProject(layout, project);
	await addPin(layout, { kind: "full", title: "old", body: "old", tag: null });
	mkdirSync(layout.projectDir, { recursive: true });
	const meta = JSON.parse(await (await import("node:fs/promises")).readFile(layout.metaFile, "utf8"));
	meta.identity = { ...meta.identity, ino: meta.identity.ino + 1 };
	writeFileSync(layout.metaFile, JSON.stringify(meta));
	await assert.rejects(
		() => ensureProject(layout, project),
		(error: unknown) => error instanceof StoreError && error.code === "identity-conflict",
	);
});

test("a corrupt project.json is reported instead of being replaced", async () => {
	const root = tempDir("pb-store-");
	const project = await projectFor(tempDir("pb-proj-"));
	const layout = layoutFor(root, project.key);
	await ensureProject(layout, project);
	writeFileSync(layout.metaFile, "{ not json");
	await assert.rejects(
		() => ensureProject(layout, project),
		(error: unknown) => error instanceof StoreError && error.code === "corrupt-meta",
	);
	assert.equal(readFileSync(layout.metaFile, "utf8"), "{ not json");
});

test("a project.json from another store version is not downgraded", async () => {
	const root = tempDir("pb-store-");
	const project = await projectFor(tempDir("pb-proj-"));
	const layout = layoutFor(root, project.key);
	await ensureProject(layout, project);
	const meta = JSON.parse(readFileSync(layout.metaFile, "utf8"));
	meta.storeVersion = "v9";
	writeFileSync(layout.metaFile, JSON.stringify(meta));
	await assert.rejects(
		() => ensureProject(layout, project),
		(error: unknown) => error instanceof StoreError && error.code === "future-format",
	);
});

test("the default store root stays under the user home directory", () => {
	const previous = process.env.PI_PINBOARD_HOME;
	delete process.env.PI_PINBOARD_HOME;
	try {
		const root = defaultStoreRoot();
		assert.equal(root.split(/[\\/]/u).slice(-2).join("/"), `.pi-pinboard/${STORE_VERSION}`);
	} finally {
		if (previous !== undefined) process.env.PI_PINBOARD_HOME = previous;
	}
});

test("record type keeps the documented fields", () => {
	const record: PinRecord = {
		schemaVersion: 1,
		id: "87837aa0-de99-470f-bb7e-b66874e9b245",
		kind: "excerpt",
		title: "切换默认服务只影响新对话",
		body: "切换默认服务只影响新对话",
		tag: "Decision",
		createdAt: "2026-12-14T08:00:00Z",
		source: { sessionId: "demo-session", entryId: "d12ac301" },
	};
	assert.equal(record.kind, "excerpt");
});
