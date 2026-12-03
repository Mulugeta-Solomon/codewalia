import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 30_000;
const LONG_FILE_LINES = 500;
const LONG_FILE_CHANGED_LINE = 490;
// Fixed dates and identity make the commit ids depend on the content only.
const COMMIT_DATES = { base: "2026-01-01T00:00:00Z", head: "2026-01-02T00:00:00Z" };
const IDENTITY = { name: "codewalia fixture", email: "fixture@example.invalid" };

/** Repo-relative paths of every kind of change the head commit makes. */
export const FIXTURE_PATHS = {
  modifiedTs: "src/app.ts",
  modifiedPy: "scripts/tool.py",
  added: "src/added.ts",
  deleted: "docs/old-notes.md",
  renamedFrom: "src/legacy-name.ts",
  renamedTo: "src/new-name.ts",
  binary: "assets/pixel.png",
  crlf: "config/windows.ini",
  long: "src/long.ts",
  withSpace: "docs/with space.md",
  symlink: "link-outside",
} as const;

/** Where the symlink points: a file in the fixture's parent directory, outside the repo. */
export const SYMLINK_TARGET = "../outside.txt";

/** Line of FIXTURE_PATHS.long that the head commit changes (1-based). */
export const LONG_FILE_CHANGE_AT = LONG_FILE_CHANGED_LINE;

export interface FixtureRepo {
  /** Absolute, symlink-free path of the repository's working tree. */
  root: string;
  baseSha: string;
  headSha: string;
  /** False where the platform refused to create a symlink (Windows without Developer Mode). */
  hasSymlink: boolean;
  /** Removes the repository and its parent temp directory. Safe to call twice. */
  cleanup(): Promise<void>;
}

type Files = Record<string, string | Uint8Array>;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function binaryFile(variant: number): Uint8Array {
  return Uint8Array.from([...PNG_SIGNATURE, 0x00, 0x00, 0x00, variant, 0x00, 0xff, 0x00]);
}

function longFile(changed: boolean): string {
  const lines = Array.from(
    { length: LONG_FILE_LINES },
    (_, i) => `export const line${i + 1} = ${i + 1};`,
  );
  if (changed) {
    lines[LONG_FILE_CHANGED_LINE - 1] = `export const line${LONG_FILE_CHANGED_LINE} = -1;`;
  }
  return `${lines.join("\n")}\n`;
}

function crlf(lines: string[]): string {
  return `${lines.join("\r\n")}\r\n`;
}

const BASE_FILES: Files = {
  [FIXTURE_PATHS.modifiedTs]:
    "export function total(prices: number[]): number {\n  return prices.reduce((sum, p) => sum + p, 0);\n}\n",
  [FIXTURE_PATHS.modifiedPy]: "def greet(name):\n    return 'hello ' + name\n",
  [FIXTURE_PATHS.deleted]: "# Old notes\n\nThese notes are out of date and will be removed.\n",
  [FIXTURE_PATHS.renamedFrom]:
    "export const legacyFlag = true;\nexport const legacyLimit = 3;\nexport const legacyName = 'legacy';\n",
  [FIXTURE_PATHS.binary]: binaryFile(1),
  [FIXTURE_PATHS.crlf]: crlf(["[server]", "port=8080", "host=localhost"]),
  [FIXTURE_PATHS.long]: longFile(false),
  [FIXTURE_PATHS.withSpace]: "# A path with a space\n\nFirst version.\n",
};

const HEAD_FILES: Files = {
  [FIXTURE_PATHS.modifiedTs]:
    "export function total(prices: number[]): number {\n  return prices.reduce((sum, p) => sum + p, 1);\n}\n",
  [FIXTURE_PATHS.modifiedPy]: "def greet(name):\n    return f'hello {name}'\n",
  [FIXTURE_PATHS.added]: "export function isEven(n: number): boolean {\n  return n % 2 === 0;\n}\n",
  [FIXTURE_PATHS.binary]: binaryFile(2),
  [FIXTURE_PATHS.crlf]: crlf(["[server]", "port=9090", "host=localhost"]),
  [FIXTURE_PATHS.long]: longFile(true),
  [FIXTURE_PATHS.withSpace]: "# A path with a space\n\nSecond version.\n",
};

async function git(cwd: string, env: NodeJS.ProcessEnv, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  });
  return stdout;
}

// Inherited GIT_* variables (GIT_DIR inside a hook, for one) would point git at another
// repository, and machine-wide config (autocrlf, hooksPath, signing) would change what is
// committed. Both are shut out.
function hermeticEnv(emptyConfig: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith("GIT_")) env[key] = value;
  }
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_TERMINAL_PROMPT: "0",
  };
}

async function writeFiles(root: string, files: Files): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

async function tryCreateSymlink(root: string): Promise<boolean> {
  try {
    await symlink(SYMLINK_TARGET, join(root, FIXTURE_PATHS.symlink), "file");
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") return false;
    throw error;
  }
}

async function commit(
  root: string,
  env: NodeJS.ProcessEnv,
  message: string,
  date: string,
): Promise<string> {
  const dated = { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  await git(root, dated, ["add", "--all"]);
  await git(root, dated, ["commit", "--quiet", "--no-verify", "-m", message]);
  return (await git(root, dated, ["rev-parse", "HEAD"])).trim();
}

/**
 * Builds a small git repository in a new temp directory. The head commit modifies a
 * TypeScript and a Python file, adds, deletes and renames a file, changes a binary file,
 * a CRLF file, line 490 of a 500-line file and a path with a space, and, where the
 * platform allows it, adds a symlink that points outside the repository.
 */
export async function makeFixtureRepo(): Promise<FixtureRepo> {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "codewalia-fixture-")));
  const cleanup = () =>
    rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  try {
    const root = join(parent, "repo");
    const emptyConfig = join(parent, "empty.gitconfig");
    await mkdir(root);
    await writeFile(emptyConfig, "");
    await writeFile(join(parent, "outside.txt"), "outside the repository\n");
    const env = hermeticEnv(emptyConfig);

    await git(root, env, ["init", "--quiet", "--initial-branch=main"]);
    const local: [string, string][] = [
      ["user.name", IDENTITY.name],
      ["user.email", IDENTITY.email],
      ["core.autocrlf", "false"],
      ["commit.gpgsign", "false"],
    ];
    for (const [key, value] of local) await git(root, env, ["config", key, value]);

    await writeFiles(root, BASE_FILES);
    const baseSha = await commit(root, env, "base", COMMIT_DATES.base);

    await rm(join(root, FIXTURE_PATHS.deleted));
    await rm(join(root, FIXTURE_PATHS.renamedFrom));
    await writeFiles(root, HEAD_FILES);
    await writeFile(
      join(root, FIXTURE_PATHS.renamedTo),
      BASE_FILES[FIXTURE_PATHS.renamedFrom] as string,
    );
    const hasSymlink = await tryCreateSymlink(root);
    // Git for Windows records a link as a plain file unless told the platform has links.
    await git(root, env, ["config", "core.symlinks", String(hasSymlink)]);
    const headSha = await commit(root, env, "head", COMMIT_DATES.head);

    return { root, baseSha, headSha, hasSymlink, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
