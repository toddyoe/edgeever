import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RESERVED_MIGRATION_MIN = 9901;
const RESERVED_MIGRATION_MAX = 9999;

function runGit(arguments_, { allowFailure = false, cwd = process.cwd() } = {}) {
  try {
    const stdout = execFileSync("git", arguments_, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stderr: "", stdout };
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 1;
    const stderr = String(error.stderr || "");
    const stdout = String(error.stdout || "");
    if (allowFailure) return { status, stderr, stdout };

    const details = [stdout, stderr]
      .map((value) => value.trim())
      .filter(Boolean)
      .join("\n");
    throw new Error(`git ${arguments_.join(" ")} failed${details ? `:\n${details}` : ""}`);
  }
}

function resolveCommit(cwd, revision) {
  const result = runGit(["rev-parse", "--verify", `${revision}^{commit}`], { cwd });
  const commit = result.stdout.trim();
  if (!commit) {
    throw new Error(`git rev-parse returned no commit for ${revision}`);
  }
  return commit;
}

function countCommits(cwd, range) {
  return Number(runGit(["rev-list", "--count", range], { cwd }).stdout.trim());
}

function isAncestor(cwd, ancestor, descendant) {
  return (
    runGit(["merge-base", "--is-ancestor", ancestor, descendant], {
      allowFailure: true,
      cwd,
    }).status === 0
  );
}

function listMigrationFiles(cwd, revision) {
  return runGit(["ls-tree", "-r", "--name-only", revision, "--", "migrations"], {
    cwd,
  })
    .stdout.split(/\r?\n/)
    .map((path) => path.trim())
    .filter(Boolean);
}

function migrationNumber(path) {
  const match = /^migrations\/(\d+)[_-]/.exec(path);
  return match ? Number(match[1]) : null;
}

function assertMigrationCompatibility(cwd, { baseCommit, mainBranch, upstreamHead }) {
  const baseMigrations = new Set(listMigrationFiles(cwd, baseCommit));
  const upstreamAdded = listMigrationFiles(cwd, upstreamHead).filter(
    (path) => !baseMigrations.has(path),
  );
  if (upstreamAdded.length === 0) return;

  const localMigrations = listMigrationFiles(cwd, mainBranch);
  const localPaths = new Set(localMigrations);
  const localPathByNumber = new Map();
  for (const path of localMigrations) {
    const number = migrationNumber(path);
    if (number !== null) localPathByNumber.set(number, path);
  }

  for (const path of upstreamAdded) {
    const number = migrationNumber(path);
    if (
      number !== null &&
      number >= RESERVED_MIGRATION_MIN &&
      number <= RESERVED_MIGRATION_MAX
    ) {
      throw new Error(
        `Upstream migration ${path} uses the locally reserved migration range ` +
          `${RESERVED_MIGRATION_MIN}-${RESERVED_MIGRATION_MAX}; resolve it manually before syncing.`,
      );
    }
    if (number !== null && localPathByNumber.has(number)) {
      throw new Error(
        `Upstream migration ${path} collides with local migration ` +
          `${localPathByNumber.get(number)} at migration number ${number}; ` +
          "resolve it manually before syncing.",
      );
    }
    if (localPaths.has(path)) {
      throw new Error(
        `Upstream migration ${path} already exists on ${mainBranch}; ` +
          "resolve it manually before syncing.",
      );
    }
  }
}

function isPendingGitState(cwd, revision) {
  return runGit(["rev-parse", "--quiet", "--verify", revision], {
    allowFailure: true,
    cwd,
  }).status === 0;
}

function conflictedFiles(cwd) {
  return runGit(["diff", "--name-only", "--diff-filter=U"], { cwd })
    .stdout.trim()
    .split(/\r?\n/)
    .filter(Boolean);
}

function errorDetails(result, conflicts) {
  const output = [result.stdout, result.stderr]
    .map((value) => value.trim())
    .filter(Boolean)
    .join("\n");
  const conflictSummary =
    conflicts.length > 0 ? `Conflicting files: ${conflicts.join(", ")}` : "";
  return [conflictSummary, output].filter(Boolean).join("\n");
}

function abortPendingOperations(cwd) {
  if (isPendingGitState(cwd, "CHERRY_PICK_HEAD")) {
    runGit(["cherry-pick", "--abort"], { allowFailure: true, cwd });
  }
  if (isPendingGitState(cwd, "REBASE_HEAD") || isPendingGitState(cwd, "rebase-merge")) {
    runGit(["rebase", "--abort"], { allowFailure: true, cwd });
  }
}

function currentBranch(cwd) {
  const result = runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFailure: true,
    cwd,
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

export function rebaseUpstream({
  cwd = process.cwd(),
  mainBranch = "main",
  upstreamRevision = "upstream/main",
} = {}) {
  const status = runGit(["status", "--porcelain=v1", "--untracked-files=no"], { cwd })
    .stdout.trim();
  if (status) {
    throw new Error(`Upstream rebase requires a clean tracked worktree:\n${status}`);
  }
  if (currentBranch(cwd) !== mainBranch) {
    throw new Error(`Upstream rebase must run on ${mainBranch}`);
  }

  const originalHead = resolveCommit(cwd, mainBranch);
  const upstreamHead = resolveCommit(cwd, upstreamRevision);
  const baseCommit = runGit(["merge-base", mainBranch, upstreamRevision], { cwd })
    .stdout.trim();
  if (!baseCommit) {
    throw new Error(`${mainBranch} and ${upstreamRevision} have no common ancestor`);
  }

  const mergeCommit = runGit(
    ["rev-list", "--merges", "--max-count=1", `${baseCommit}..${mainBranch}`],
    { cwd },
  ).stdout.trim();
  if (mergeCommit) {
    throw new Error(
      `Local history contains a merge commit that requires manual rebase review: ${mergeCommit}`,
    );
  }

  const upstreamCommitCount = countCommits(cwd, `${baseCommit}..${upstreamHead}`);
  if (isAncestor(cwd, upstreamHead, mainBranch)) {
    return {
      baseCommit,
      finalHead: originalHead,
      localCommitCount: countCommits(cwd, `${upstreamHead}..${mainBranch}`),
      originalHead,
      reason: "upstream_already_integrated",
      updateRequired: false,
      upstreamCommitCount,
      upstreamHead,
    };
  }

  assertMigrationCompatibility(cwd, {
    baseCommit,
    mainBranch,
    upstreamHead,
  });

  try {
    // During rebase, "theirs" is the local commit being replayed. Content
    // conflicts therefore keep the Fork's existing implementation.
    const rebase = runGit(
      ["rebase", "--strategy-option=theirs", upstreamHead, mainBranch],
      { allowFailure: true, cwd },
    );
    if (rebase.status !== 0) {
      const conflicts = conflictedFiles(cwd);
      const details = errorDetails(rebase, conflicts);
      abortPendingOperations(cwd);
      throw new Error(
        `Could not rebase ${mainBranch} onto ${upstreamRevision}${details ? `:\n${details}` : ""}`,
      );
    }

    const finalHead = resolveCommit(cwd, mainBranch);
    if (!isAncestor(cwd, upstreamHead, finalHead)) {
      throw new Error(
        `Rebase verification failed: upstream commit ${upstreamHead} is not an ancestor of ${finalHead}; do not publish this result.`,
      );
    }
    return {
      baseCommit,
      finalHead,
      localCommitCount: countCommits(cwd, `${upstreamHead}..${finalHead}`),
      originalHead,
      reason: "rebased_onto_upstream",
      updateRequired: finalHead !== originalHead,
      upstreamCommitCount,
      upstreamHead,
    };
  } finally {
    abortPendingOperations(cwd);
    if (currentBranch(cwd) !== mainBranch) {
      runGit(["switch", mainBranch], { allowFailure: true, cwd });
    }
  }
}

function writeGithubOutput(result) {
  if (!process.env.GITHUB_OUTPUT) return;
  const outputs = {
    base_commit: result.baseCommit,
    final_head: result.finalHead,
    local_commit_count: result.localCommitCount,
    original_head: result.originalHead,
    reason: result.reason,
    update_required: result.updateRequired,
    upstream_commit_count: result.upstreamCommitCount,
    upstream_head: result.upstreamHead,
  };
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `${Object.entries(outputs)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
  );
}

function runCli() {
  if (process.argv[2] !== "prepare") {
    throw new Error("Usage: node scripts/rebase-upstream-sync.mjs prepare");
  }

  const result = rebaseUpstream({
    mainBranch: process.env.EDGE_REBASE_MAIN_BRANCH || "main",
    upstreamRevision: process.env.EDGE_REBASE_UPSTREAM_REVISION || "upstream/main",
  });
  writeGithubOutput(result);
  process.stdout.write(
    `[ok] ${result.reason}: ${result.originalHead.slice(0, 12)} -> ${result.finalHead.slice(0, 12)}; upstream=${result.upstreamCommitCount}; local=${result.localCommitCount}\n`,
  );
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  runCli();
}