import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

// V1 to V10 predate the timestamp versions.
const NAME =
  /^V([1-9]|10|20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d)__[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

function findProblems(files: string[], released: string[]): string[] {
  const version = (file: string) => Number(NAME.exec(file)?.[1]);
  const newestReleased = Math.max(...released.map(version));
  const seen = new Map<number, string>();
  const problems: string[] = [];
  for (const file of files) {
    const current = version(file);
    if (Number.isNaN(current)) {
      problems.push(`${file}: name must be V<YYYYMMDDHHMM>__<name>.sql (UTC)`);
      continue;
    }
    const other = seen.get(current);
    if (other) problems.push(`${file}: same version as ${other}`);
    seen.set(current, file);
    if (!released.includes(file) && current <= newestReleased) {
      problems.push(
        `${file}: version must be above ${newestReleased}, the newest of the last release`,
      );
    }
  }
  return problems;
}

function git(...args: string[]): string[] {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

describe("migrations", () => {
  it("have unique timestamp versions above the last release", () => {
    // The suffix setting sorts v1.0.0-rc.1 before v1.0.0.
    const [tag] = git(
      "-c",
      "versionsort.suffix=-",
      "tag",
      "--list",
      "v*",
      "--sort=-version:refname",
    );
    expect(tag, "no release tag found, run: git fetch --tags").toBeDefined();
    const released = git("ls-tree", "--name-only", `${tag}:db/migrations`);
    expect(released).not.toEqual([]);
    expect(
      findProblems(readdirSync(`${root}/db/migrations`), released),
    ).toEqual([]);
  });

  const released = ["V1__a.sql", "V202612010000__b.sql"];

  it("accepts a later timestamp", () => {
    expect(
      findProblems([...released, "V202612010001__c.sql"], released),
    ).toEqual([]);
  });

  it.each([
    [
      "a duplicate version",
      ["V202612020000__c.sql", "V202612020000__d.sql"],
      "same version",
    ],
    ["a running number", ["V11__c.sql"], "name must be"],
    ["an impossible timestamp", ["V202613010000__c.sql"], "name must be"],
    ["a wrong separator", ["V202612020000_c.sql"], "name must be"],
    [
      "a version below the last release",
      ["V202611300000__c.sql"],
      "must be above",
    ],
  ])("rejects %s", (_, added, message) => {
    expect(findProblems([...released, ...added], released)).toEqual([
      expect.stringContaining(message),
    ]);
  });
});
