import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";

export type ProjectKind = "git" | "directory";

/** Directory identity used to detect a path that was reused by a different directory. */
export interface ProjectIdentity {
	dev: number;
	ino: number;
	birthtimeMs: number;
}

export interface ProjectDescriptor {
	kind: ProjectKind;
	/** Normalized absolute path: the Git common directory, or the directory itself. */
	path: string;
	identity: ProjectIdentity;
}

export interface ResolvedProject extends ProjectDescriptor {
	key: string;
	/** Human-readable project name: the repository/directory name. */
	name: string;
}

export type ProjectResolution =
	| { ok: true; project: ResolvedProject }
	| { ok: false; reason: "git-unavailable" | "git-failed" | "path-unreadable"; message: string };

export interface GitRunnerResult {
	stdout: string;
	stderr: string;
	status: number;
}

export type GitRunner = (args: string[], cwd: string) => GitRunnerResult;

const NOT_A_REPOSITORY = /not a git repository/i;

/** Display name of the repository. Derived from the common directory so subdirectories and
 * linked worktrees of one repository all show the same name. */
function gitProjectName(commonDir: string, fallback: string): string {
	const base = basename(commonDir);
	if (base === ".git") return basename(dirname(commonDir)) || fallback;
	return base.replace(/\.git$/u, "") || fallback;
}

export function runGit(args: string[], cwd: string): GitRunnerResult {
	try {
		const stdout = execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 10_000,
		});
		return { stdout, stderr: "", status: 0 };
	} catch (error) {
		const failure = error as NodeJS.ErrnoException & {
			status?: number;
			stdout?: string | Buffer;
			stderr?: string | Buffer;
		};
		if (failure.code === "ENOENT") {
			return { stdout: "", stderr: "git: command not found", status: 127 };
		}
		return {
			stdout: typeof failure.stdout === "string" ? failure.stdout : "",
			stderr: typeof failure.stderr === "string" ? failure.stderr : String(failure.stderr ?? failure.message),
			status: typeof failure.status === "number" ? failure.status : 1,
		};
	}
}

export function projectKey(kind: ProjectKind, normalizedPath: string): string {
	return createHash("sha256").update(`${kind}\u0000${normalizedPath}`, "utf8").digest("hex");
}

function identityOf(path: string): ProjectIdentity | undefined {
	try {
		const stats = statSync(path);
		return { dev: stats.dev, ino: stats.ino, birthtimeMs: stats.birthtimeMs };
	} catch {
		return undefined;
	}
}

/**
 * Resolve the pinboard partition for a session directory.
 *
 * A Git repository is identified by its common Git directory, so subdirectories and linked
 * worktrees share one partition while independent clones and submodules do not. A directory that
 * is clearly outside any repository falls back to its own real path. A Git command that fails for
 * any other reason is reported as an error rather than silently creating a second empty store.
 */
export async function resolveProject(cwd: string, git: GitRunner = runGit): Promise<ProjectResolution> {
	let absoluteCwd: string;
	try {
		absoluteCwd = await realpath(cwd);
	} catch (error) {
		return { ok: false, reason: "path-unreadable", message: `Cannot read directory ${cwd}: ${(error as Error).message}` };
	}

	const common = git(["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], absoluteCwd);
	if (common.status === 127) {
		return { ok: false, reason: "git-unavailable", message: "Git is not available on PATH; cannot determine the project partition." };
	}

	if (common.status === 0) {
		const reported = common.stdout.trim();
		if (reported.length === 0) {
			return { ok: false, reason: "git-failed", message: "Git reported an empty common directory." };
		}
		let normalized: string;
		try {
			normalized = await realpath(reported);
		} catch {
			normalized = reported;
		}
		const identity = identityOf(normalized);
		if (!identity) {
			return { ok: false, reason: "path-unreadable", message: `Cannot stat Git common directory ${normalized}.` };
		}
		return {
			ok: true,
			project: {
				kind: "git",
				path: normalized,
				identity,
				key: projectKey("git", normalized),
				name: gitProjectName(normalized, basename(absoluteCwd)),
			},
		};
	}

	if (!NOT_A_REPOSITORY.test(common.stderr)) {
		return {
			ok: false,
			reason: "git-failed",
			message: `git rev-parse failed (exit ${common.status}): ${common.stderr.trim() || "unknown error"}`,
		};
	}

	const identity = identityOf(absoluteCwd);
	if (!identity) {
		return { ok: false, reason: "path-unreadable", message: `Cannot stat directory ${absoluteCwd}.` };
	}
	return {
		ok: true,
		project: {
			kind: "directory",
			path: absoluteCwd,
			identity,
			key: projectKey("directory", absoluteCwd),
			name: basename(absoluteCwd) || absoluteCwd,
		},
	};
}

export function sameIdentity(left: ProjectIdentity, right: ProjectIdentity): boolean {
	return left.dev === right.dev && left.ino === right.ino && left.birthtimeMs === right.birthtimeMs;
}
