import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import nextTs from "eslint-config-next/typescript";
import { describe, expect, it } from "vitest";
import { translatedTextConfig } from "../eslint-rules/translated-text.mjs";
import list from "../src/i18n/not-translated.json";

// What is not translated yet. The list may only become shorter.
const entries: string[] = list;
const LIST = "src/i18n/not-translated.json";
const RULE = "qatlas/translated-text";
const root = fileURLToPath(new URL("..", import.meta.url));

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

const covers = (listed: string[], path: string) =>
  listed.some(
    (entry) =>
      entry === path || (entry.endsWith("/") && path.startsWith(entry)),
  );

/**
 * The entries that the list of the target branch does not cover. A finer entry below a folder is
 * covered by it, a renamed file by its old path.
 */
function added(
  now: string[],
  before: string[],
  renamed: Map<string, string>,
  filesIn: (folder: string) => string[],
): string[] {
  const covered = (path: string) =>
    covers(before, path) ||
    (renamed.has(path) && covers(before, renamed.get(path)!));
  return now.filter((entry) => {
    if (covered(entry)) return false;
    if (!entry.endsWith("/")) return true;
    const files = filesIn(entry);
    return (
      !files.length ||
      !files.every((file) => renamed.has(file) && covered(file))
    );
  });
}

describe("the list of what is not translated", () => {
  it("names only what still has fixed text", async () => {
    expect(entries.filter((it) => !existsSync(`${root}/${it}`))).toEqual([]);
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: [...nextTs, translatedTextConfig([])],
      ruleFilter: ({ ruleId }) => ruleId === RULE,
    });
    const results = await eslint.lintFiles(entries);
    const violating = results
      .filter((result) =>
        // Comments about rules that are not loaded here report errors of their own.
        result.messages.some((it) => it.ruleId === RULE),
      )
      .map((result) =>
        result.filePath.slice(root.length).replaceAll("\\", "/"),
      );
    expect(
      entries.filter((entry) => !violating.some((it) => covers([entry], it))),
      `remove these from ${LIST}`,
    ).toEqual([]);
  }, 300_000);

  it("is no longer than on the target branch", () => {
    // Set for a pull request. The checkout of the job that runs this has the whole history.
    const target = `origin/${process.env.GITHUB_BASE_REF || "main"}`;
    // Fails instead of passing without a comparison.
    git("rev-parse", "--verify", target);
    // Before the list exists there, this one is the first.
    if (!git("ls-tree", "--name-only", target, LIST)) return;
    const before: string[] = JSON.parse(git("show", `${target}:${LIST}`));
    const renamed = new Map(
      git(
        "diff",
        "--name-status",
        "-z",
        "--find-renames",
        "--diff-filter=R",
        target,
        "--",
        "src",
      )
        .split("\0")
        .reduce<[string, string][]>((pairs, value, index, all) => {
          // Triples of status, old and new path.
          if (index % 3 === 0 && value)
            pairs.push([all[index + 2]!, all[index + 1]!]);
          return pairs;
        }, []),
    );
    const filesIn = (folder: string) =>
      readdirSync(`${root}/${folder}`, { recursive: true, encoding: "utf8" })
        .filter((name) => statSync(`${root}/${folder}${name}`).isFile())
        .map((name) => folder + name.replaceAll("\\", "/"));
    expect(
      added(entries, before, renamed, filesIn),
      `do not add to ${LIST}`,
    ).toEqual([]);
  });

  const before = ["src/lib/a/", "src/app/x.tsx"];
  const check = (now: string[], renamed: [string, string][] = []) =>
    added(now, before, new Map(renamed), () => ["src/lib/b/c.ts"]);

  it("allows shorter and finer entries", () => {
    expect(check(["src/lib/a/b.ts", "src/lib/a/c/"])).toEqual([]);
  });

  it("allows what was renamed", () => {
    expect(
      check(
        ["src/app/y.tsx", "src/lib/b/"],
        [
          ["src/app/y.tsx", "src/app/x.tsx"],
          ["src/lib/b/c.ts", "src/lib/a/c.ts"],
        ],
      ),
    ).toEqual([]);
  });

  it("rejects a new and a coarser entry", () => {
    expect(check(["src/app/z.tsx", "src/lib/", "src/lib/b/"])).toEqual([
      "src/app/z.tsx",
      "src/lib/",
      "src/lib/b/",
    ]);
  });
});
