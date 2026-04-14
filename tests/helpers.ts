import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function tempDir(prefix = "pinboard-test-"): string {
	return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Pinboard Test",
			GIT_AUTHOR_EMAIL: "pinboard@example.test",
			GIT_COMMITTER_NAME: "Pinboard Test",
			GIT_COMMITTER_EMAIL: "pinboard@example.test",
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_SYSTEM: "/dev/null",
		},
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

export function initRepo(dir: string): string {
	git(dir, "init", "--quiet", "--initial-branch=main");
	git(dir, "commit", "--allow-empty", "-m", "init", "--quiet");
	return dir;
}
