import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { rebaseUpstream } from "./rebase-upstream-sync.mjs";

const git = (cwd, ...arguments_) => {
  const result = spawnSync("git", arguments_, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `git ${arguments_.join(" ")} failed:\n${result.stdout.trim()}\n${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
};

const writeFixtureFile = (cwd, path, content) => {
  writeFileSync(resolve(cwd, path), content);
};

const commitAll = (cwd, message, ...gitOptions) => {
  git(cwd, "add", "-A");
  git(cwd, ...gitOptions, "commit", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
};

describe("upstream rebase sync", () => {
  test(
    "rebases every upstream commit and keeps local conflict resolution",
    () => {
      const cwd = mkdtempSync(resolve(tmpdir(), "edgeever-rebase-upstream-"));
      try {
        git(cwd, "init", "-b", "main");
        git(cwd, "config", "user.name", "EdgeEver Test");
        git(cwd, "config", "user.email", "edgeever-test@example.com");
        git(cwd, "config", "core.autocrlf", "false");
        git(cwd, "config", "commit.gpgsign", "false");

        mkdirSync(resolve(cwd, "migrations"), { recursive: true });
        writeFixtureFile(cwd, "migrations/0001_base.sql", "base\n");
        writeFixtureFile(cwd, "shared.txt", "base\n");
        commitAll(cwd, "base");

        git(cwd, "switch", "-c", "upstream-work");
        writeFixtureFile(cwd, "migrations/0128_upstream.sql", "upstream migration\n");
        writeFixtureFile(cwd, "shared.txt", "upstream\n");
        writeFixtureFile(cwd, "upstream.txt", "upstream\n");
        commitAll(cwd, "upstream feature");

        writeFixtureFile(cwd, "wzdnzd.txt", "kept\n");
        commitAll(
          cwd,
          "wzdnzd upstream change",
          "-c",
          "user.name=wzdnzd",
          "-c",
          "user.email=wzdnzd@users.noreply.github.com",
        );

        writeFixtureFile(cwd, "upstream-two.txt", "upstream two\n");
        commitAll(cwd, "upstream follow-up");

        const upstreamTip = git(cwd, "rev-parse", "HEAD");
        git(cwd, "update-ref", "refs/remotes/upstream/main", upstreamTip);
        git(cwd, "switch", "main");

        writeFixtureFile(cwd, "migrations/9901_local.sql", "local migration\n");
        writeFixtureFile(cwd, "shared.txt", "local\n");
        writeFixtureFile(cwd, "local.txt", "local\n");
        commitAll(cwd, "local feature");

        const result = rebaseUpstream({ cwd });
        expect(result.updateRequired).toBe(true);
        expect(result.reason).toBe("rebased_onto_upstream");
        expect(result.upstreamCommitCount).toBe(3);
        expect(result.localCommitCount).toBe(1);
        expect(readFileSync(resolve(cwd, "shared.txt"), "utf8")).toBe("local\n");
        expect(readFileSync(resolve(cwd, "upstream.txt"), "utf8")).toBe("upstream\n");
        expect(readFileSync(resolve(cwd, "wzdnzd.txt"), "utf8")).toBe("kept\n");
        expect(readFileSync(resolve(cwd, "upstream-two.txt"), "utf8")).toBe(
          "upstream two\n",
        );
        expect(readFileSync(resolve(cwd, "local.txt"), "utf8")).toBe("local\n");
        expect(
          readFileSync(resolve(cwd, "migrations/0128_upstream.sql"), "utf8"),
        ).toBe("upstream migration\n");
        expect(
          readFileSync(resolve(cwd, "migrations/9901_local.sql"), "utf8"),
        ).toBe("local migration\n");
        expect(git(cwd, "merge-base", "--is-ancestor", upstreamTip, "HEAD")).toBe("");
        expect(git(cwd, "log", "-1", "--format=%s")).toBe("local feature");

        const second = rebaseUpstream({ cwd });
        expect(second.updateRequired).toBe(false);
        expect(second.finalHead).toBe(result.finalHead);
        expect(second.reason).toBe("upstream_already_integrated");
        expect(second.upstreamCommitCount).toBe(0);
        expect(second.localCommitCount).toBe(1);
      } finally {
        rmSync(cwd, { force: true, recursive: true });
      }
    },
    30_000,
  );

  test(
    "stops when upstream enters the reserved local migration range",
    () => {
      const cwd = mkdtempSync(resolve(tmpdir(), "edgeever-rebase-migration-"));
      try {
        git(cwd, "init", "-b", "main");
        git(cwd, "config", "user.name", "EdgeEver Test");
        git(cwd, "config", "user.email", "edgeever-test@example.com");
        git(cwd, "config", "core.autocrlf", "false");
        git(cwd, "config", "commit.gpgsign", "false");

        mkdirSync(resolve(cwd, "migrations"), { recursive: true });
        writeFixtureFile(cwd, "migrations/0001_base.sql", "base\n");
        commitAll(cwd, "base");

        git(cwd, "switch", "-c", "upstream-work");
        writeFixtureFile(cwd, "migrations/9901_upstream.sql", "upstream migration\n");
        const upstreamTip = commitAll(cwd, "upstream reserved migration");
        git(cwd, "update-ref", "refs/remotes/upstream/main", upstreamTip);
        git(cwd, "switch", "main");

        writeFixtureFile(cwd, "migrations/9901_local.sql", "local migration\n");
        const localHead = commitAll(cwd, "local reserved migration");

        expect(() => rebaseUpstream({ cwd })).toThrow(/9901/);
        expect(git(cwd, "rev-parse", "HEAD")).toBe(localHead);
        expect(git(cwd, "status", "--porcelain")).toBe("");
      } finally {
        rmSync(cwd, { force: true, recursive: true });
      }
    },
    30_000,
  );
});