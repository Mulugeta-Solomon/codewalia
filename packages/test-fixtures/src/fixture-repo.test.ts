import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FIXTURE_PATHS,
  type FixtureRepo,
  LONG_FILE_CHANGE_AT,
  makeFixtureRepo,
  SYMLINK_TARGET,
} from "./index.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;
const SETUP_TIMEOUT_MS = 60_000;

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd: root, timeout: GIT_TIMEOUT_MS });
  return stdout;
}

// Parses `git diff --name-status -z`: status, then one path (two for renames and copies).
function parseNameStatus(output: string): string[] {
  const fields = output.split("\0").filter((field) => field !== "");
  const entries: string[] = [];
  for (let i = 0; i < fields.length; ) {
    const status = fields[i++] ?? "";
    const paths = /^[RC]/.test(status) ? [fields[i++], fields[i++]] : [fields[i++]];
    entries.push([status, ...paths].join(" "));
  }
  return entries.sort();
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

describe("makeFixtureRepo", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo();
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await repo?.cleanup();
  });

  it("returns the base and head commits of a real repository", async () => {
    expect(repo.baseSha).toMatch(/^[0-9a-f]{40}$/);
    expect(repo.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect((await git(repo.root, ["rev-parse", "HEAD"])).trim()).toBe(repo.headSha);
    expect((await git(repo.root, ["rev-parse", "HEAD~1"])).trim()).toBe(repo.baseSha);
    expect(await git(repo.root, ["status", "--porcelain"])).toBe("");
  });

  it("makes every listed kind of change between base and head", async () => {
    const output = await git(repo.root, [
      "diff",
      "-M",
      "--name-status",
      "-z",
      repo.baseSha,
      repo.headSha,
    ]);
    const expected = [
      `M ${FIXTURE_PATHS.modifiedTs}`,
      `M ${FIXTURE_PATHS.modifiedPy}`,
      `A ${FIXTURE_PATHS.added}`,
      `D ${FIXTURE_PATHS.deleted}`,
      `R100 ${FIXTURE_PATHS.renamedFrom} ${FIXTURE_PATHS.renamedTo}`,
      `M ${FIXTURE_PATHS.binary}`,
      `M ${FIXTURE_PATHS.crlf}`,
      `M ${FIXTURE_PATHS.long}`,
      `M ${FIXTURE_PATHS.withSpace}`,
      ...(repo.hasSymlink ? [`A ${FIXTURE_PATHS.symlink}`] : []),
    ];
    expect(parseNameStatus(output)).toEqual(expected.sort());
  });

  it("stores the binary file as binary", async () => {
    const numstat = await git(repo.root, [
      "diff",
      "--numstat",
      repo.baseSha,
      repo.headSha,
      "--",
      FIXTURE_PATHS.binary,
    ]);
    expect(numstat).toBe(`-\t-\t${FIXTURE_PATHS.binary}\n`);
  });

  it("keeps CRLF line endings in the committed file", async () => {
    const blob = await git(repo.root, ["cat-file", "-p", `${repo.headSha}:${FIXTURE_PATHS.crlf}`]);
    expect(blob).toBe("[server]\r\nport=9090\r\nhost=localhost\r\n");
  });

  it("changes the 500-line file near its end", async () => {
    const blob = await git(repo.root, ["cat-file", "-p", `${repo.headSha}:${FIXTURE_PATHS.long}`]);
    expect(blob.split("\n").filter((line) => line !== "")).toHaveLength(500);
    const diff = await git(repo.root, [
      "diff",
      "-U0",
      repo.baseSha,
      repo.headSha,
      "--",
      FIXTURE_PATHS.long,
    ]);
    expect(diff).toContain(`@@ -${LONG_FILE_CHANGE_AT} +${LONG_FILE_CHANGE_AT} @@`);
  });

  it("commits a symlink that points outside the repository, where the platform allows", async (ctx) => {
    if (!repo.hasSymlink) {
      ctx.skip("this platform refused to create a symlink");
    }
    const entry = await git(repo.root, ["ls-files", "-s", "--", FIXTURE_PATHS.symlink]);
    expect(entry).toMatch(new RegExp(`^120000 [0-9a-f]{40} 0\\t${FIXTURE_PATHS.symlink}\\n$`));
    const target = await git(repo.root, [
      "cat-file",
      "-p",
      `${repo.headSha}:${FIXTURE_PATHS.symlink}`,
    ]);
    // Node writes Windows link targets with backslashes; the target is the same either way.
    expect(target.replaceAll("\\", "/")).toBe(SYMLINK_TARGET);
    expect(await readFile(join(repo.root, FIXTURE_PATHS.symlink), "utf8")).toBe(
      "outside the repository\n",
    );
  });

  // The symlink may be absent only on Windows, so the skip above can never hide it on Linux.
  it("has the symlink on every platform except Windows", () => {
    expect(repo.hasSymlink || process.platform === "win32").toBe(true);
  });
});

describe("FixtureRepo.cleanup", () => {
  it(
    "removes the repository and can be called twice",
    async () => {
      const repo = await makeFixtureRepo();
      expect(await exists(repo.root)).toBe(true);
      await repo.cleanup();
      expect(await exists(repo.root)).toBe(false);
      await expect(repo.cleanup()).resolves.toBeUndefined();
    },
    SETUP_TIMEOUT_MS,
  );
});
