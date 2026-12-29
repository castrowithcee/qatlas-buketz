import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = resolve(".github/scripts/repeat-changed-tests.sh");
let repo: string;

function git(...args: string[]) {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@localhost"];
  execFileSync("git", [...identity, ...args], { cwd: repo, stdio: "ignore" });
}

function write(path: string, content = "") {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

// The stubs log their arguments and then run the given shell line in place of the test runners.
function repeat(stub: string, env: Record<string, string> = {}) {
  for (const runner of ["vitest", "playwright"]) {
    const path = `node_modules/.bin/${runner}`;
    write(path, `#!/bin/sh\necho "$@" >> calls\n${stub}\n`);
    chmodSync(join(repo, path), 0o755);
  }
  write("calls");
  const { status, stdout } = spawnSync(script, ["HEAD^1"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  const calls = readFileSync(join(repo, "calls"), "utf8");
  return { status, stdout, calls: calls.split("\n").filter(Boolean) };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "buketz-repeat-"));
  git("init");
  write("src/old.test.ts");
  write("src/changed.test.ts");
  git("add", "src");
  git("commit", "-m", "base");
});

afterEach(() => rmSync(repo, { recursive: true }));

function commitTests() {
  write("src/changed.test.ts", "// changed");
  write("tests/integration/new.test.ts");
  git("add", "src", "tests");
  git("commit", "-m", "tests");
}

it("runs new and changed tests five times with their own configuration", () => {
  commitTests();
  const { status, calls } = repeat("exit 0");
  expect(status).toBe(0);
  expect(calls).toHaveLength(10);
  expect(new Set(calls)).toEqual(
    new Set([
      "run --config vitest.config.ts src/changed.test.ts",
      "run --config vitest.integration.config.ts tests/integration/new.test.ts",
    ]),
  );
});

it("runs new and changed component tests five times", () => {
  write("src/app/new.test.tsx");
  write("tests/ui.test.tsx");
  git("add", "src", "tests");
  git("commit", "-m", "component tests");
  const { status, calls } = repeat("exit 0");
  expect(status).toBe(0);
  expect(calls).toHaveLength(10);
  expect(new Set(calls)).toEqual(
    new Set([
      "run --config vitest.config.ts src/app/new.test.tsx",
      "run --config vitest.config.ts tests/ui.test.tsx",
    ]),
  );
});

it("runs changed browser tests five times with Playwright, the file as a literal pattern", () => {
  write("tests/browser/a+(b).spec.ts");
  write("tests/browser/fixtures.ts");
  git("add", "tests");
  git("commit", "-m", "browser tests");
  const { status, calls } = repeat("exit 0");
  expect(status).toBe(0);
  expect(calls).toEqual(
    Array(5).fill("test tests/browser/a\\+\\(b\\)\\.spec\\.ts$"),
  );
});

it("is green without running anything when no test changed", () => {
  write("src/app.ts", "// code only");
  git("add", "src");
  git("commit", "-m", "code");
  const { status, calls } = repeat("exit 1");
  expect(status).toBe(0);
  expect(calls).toEqual([]);
});

it("is red when a single run fails", () => {
  commitTests();
  const { status, stdout } = repeat(
    'test "$(grep -c integration calls)" -ne 2',
  );
  expect(status).toBe(1);
  expect(stdout).toContain(
    "::error::tests/integration/new.test.ts failed in run 2 of 5",
  );
});

it("names what the limits leave out", () => {
  commitTests();
  const files = repeat("exit 0", { REPEAT_MAX_FILES: "1" });
  expect(files.status).toBe(0);
  expect(files.calls).toHaveLength(5);
  expect(files.stdout).toContain(
    "::warning::tests/integration/new.test.ts was not repeated",
  );

  const time = repeat("exec sleep 30", { REPEAT_MAX_SECONDS: "1" });
  expect(time.status).toBe(0);
  expect(time.stdout).toContain(
    "::warning::src/changed.test.ts ran only 0 of 5 times",
  );
});
