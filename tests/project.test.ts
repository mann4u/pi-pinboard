import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { projectKey, resolveProject, runGit, type GitRunner } from "../src/project.ts";
import { git, initRepo, tempDir } from "./helpers.ts";

function keyOf(result: Awaited<ReturnType<typeof resolveProject>>): string {
	assert.equal(result.ok, true, result.ok ? "" : result.message);
	return result.project.key;
}

test("root, subdirectory and linked worktree share one partition", async () => {
	const root = initRepo(tempDir("pb-p01-"));
	const sub = join(root, "packages", "app");
	mkdirSync(sub, { recursive: true });
	const worktree = join(tempDir("pb-wt-"), "wt");
	git(root, "worktree", "add", "--quiet", worktree);

	const rootKey = keyOf(await resolveProject(root));
	assert.equal(keyOf(await resolveProject(sub)), rootKey);
	assert.equal(keyOf(await resolveProject(worktree)), rootKey);
});

test("repository name comes from the common directory for subdirectories and worktrees", async () => {
	const root = initRepo(tempDir("pb-name-repo-"));
	const sub = join(root, "packages", "app");
	mkdirSync(sub, { recursive: true });
	const worktree = join(tempDir("pb-name-wt-"), "wt");
	git(root, "worktree", "add", "--quiet", worktree);

	const expected = root.split("/").at(-1);
	const rootResult = await resolveProject(root);
	const subResult = await resolveProject(sub);
	const wtResult = await resolveProject(worktree);
	assert.equal(rootResult.ok && rootResult.project.name, expected);
	assert.equal(subResult.ok && subResult.project.name, expected);
	assert.equal(wtResult.ok && wtResult.project.name, expected);
});

test("independent clone and submodule are isolated", async () => {
	const root = initRepo(tempDir("pb-p01-"));
	const clone = join(tempDir("pb-clone-"), "clone");
	git(tempDir("pb-clone-"), "clone", "--quiet", root, clone);
	git(root, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", clone, "vendor");

	const rootKey = keyOf(await resolveProject(root));
	assert.notEqual(keyOf(await resolveProject(clone)), rootKey);
	assert.notEqual(keyOf(await resolveProject(join(root, "vendor"))), rootKey);
});

test("non-Git directories are keyed by their real path", async () => {
	const base = tempDir("pb-p02-");
	const first = join(base, "one", "sample-project");
	const second = join(base, "two", "sample-project");
	mkdirSync(first, { recursive: true });
	mkdirSync(second, { recursive: true });

	const left = await resolveProject(first);
	const right = await resolveProject(second);
	assert.equal(left.ok, true);
	assert.equal(right.ok, true);
	assert.equal(left.ok && left.project.kind, "directory");
	assert.notEqual(keyOf(left), keyOf(right));
	assert.equal(keyOf(left), projectKey("directory", first));
});

test("a failing Git command does not create a directory partition", async () => {
	const dir = tempDir("pb-p02-");
	const failing: GitRunner = () => ({ stdout: "", stderr: "fatal: detected dubious ownership", status: 128 });
	const result = await resolveProject(dir, failing);
	assert.equal(result.ok, false);
	assert.equal(result.ok === false && result.reason, "git-failed");
});

test("missing Git is reported instead of silently downgraded", async () => {
	const dir = tempDir("pb-p02-");
	const missing: GitRunner = () => ({ stdout: "", stderr: "git: command not found", status: 127 });
	const result = await resolveProject(dir, missing);
	assert.equal(result.ok, false);
	assert.equal(result.ok === false && result.reason, "git-unavailable");
});

test("an unreadable path is reported", async () => {
	const result = await resolveProject(join(tempDir("pb-p02-"), "does-not-exist"));
	assert.equal(result.ok, false);
	assert.equal(result.ok === false && result.reason, "path-unreadable");
});

test("resolveProject uses the real Git binary on this machine", async () => {
	const dir = tempDir("pb-p02-");
	const result = await resolveProject(dir, runGit);
	assert.equal(result.ok, true);
	assert.equal(result.ok && result.project.kind, "directory");
});
