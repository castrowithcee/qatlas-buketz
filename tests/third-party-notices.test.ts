import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bundledDirs,
  isAllowed,
  packageEntry,
  problems,
  readApkDatabase,
  render,
  standardTexts,
} from "../scripts/third-party-notices.mjs";

const root = mkdtempSync(join(tmpdir(), "notices-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function pkg(name: string, manifest: object, files: Record<string, string>) {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", ...manifest }),
  );
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(dir, file), content);
  }
  return packageEntry(dir);
}

describe("third-party notices", () => {
  it("has every text of the parts without a package", () => {
    const dir = join(__dirname, "../scripts/licenses");
    const { extra } = JSON.parse(
      readFileSync(join(dir, "overrides.json"), "utf8"),
    ) as { extra: { texts: string[] }[] };
    const missing = extra
      .flatMap((entry) => entry.texts)
      .filter((file) => !existsSync(join(dir, file)));
    expect(missing).toEqual([]);
  });

  it("knows a license and its text for every installed package", () => {
    const read = (file: string) =>
      JSON.parse(readFileSync(join(__dirname, "..", file), "utf8"));
    const lock = read("package-lock.json") as {
      packages: Record<string, { dev?: boolean; devOptional?: boolean }>;
    };
    const overrides = read("scripts/licenses/overrides.json");
    const entries = Object.entries(lock.packages)
      .filter(([dir, { dev, devOptional }]) => dir && !dev && !devOptional)
      .map(([dir]) => join(__dirname, "..", dir))
      // Never part of the image. Of the binaries for other platforms none is installed.
      .filter((dir) => !/node_modules\/(sharp$|@img\/)/.test(dir))
      .filter((dir) => existsSync(join(dir, "package.json")))
      .map((dir) => packageEntry(dir, overrides));
    expect(entries.length).toBeGreaterThan(200);
    expect(problems(entries)).toEqual([]);
  });

  it("names each package without a license or a license text", () => {
    const found = problems([
      pkg("unlicensed", {}, { LICENSE: "text" }),
      pkg("textless", { license: "MIT" }, { NOTICE: "only a notice" }),
      pkg("copyleft", { license: "GPL-3.0-only" }, { LICENSE: "text" }),
      pkg("fine", { license: "MIT" }, { "LICENSE.md": "text" }),
    ]);
    expect(found).toEqual([
      "unlicensed@1.0.0: no license",
      "textless@1.0.0: no license text",
      "copyleft@1.0.0: license not allowed: GPL-3.0-only",
    ]);
  });

  it("evaluates SPDX expressions", () => {
    expect(isAllowed("MIT OR GPL-3.0-only")).toBe(true);
    expect(isAllowed("MIT AND GPL-3.0-only")).toBe(false);
    expect(isAllowed("(MIT OR LGPL-2.1-only) AND Apache-2.0")).toBe(true);
    expect(isAllowed("MIT AND (GPL-2.0-only OR AGPL-3.0-only)")).toBe(false);
    expect(isAllowed("SEE LICENSE IN LICENSE")).toBe(false);
    expect(isAllowed("(MIT")).toBe(false);
  });

  it("takes over the NOTICE file", () => {
    const entry = pkg(
      "noticed",
      { license: "Apache-2.0" },
      { LICENSE: "the license", NOTICE: "the notice" },
    );
    expect(render([entry])).toContain("the notice");
  });

  it("finds the packages of a bundle", () => {
    expect(
      bundledDirs({
        inputs: {
          "src/worker/index.ts": {},
          "node_modules/pg/lib/index.js": {},
          "node_modules/a/node_modules/@b/c/dist/x.js": {},
        },
      }),
    ).toEqual(["node_modules/pg", "node_modules/a/node_modules/@b/c"]);
  });

  it("reads the apk database and wants a text for every license", () => {
    const packages = readApkDatabase(
      "P:musl\nV:1.2-r0\nL:MIT\no:musl\nc:abc\n\nP:odd\nV:1\nL:Odd-1.0\n",
    );
    expect(packages.map((p) => [p.name, p.version, p.license])).toEqual([
      ["musl", "1.2-r0", "MIT"],
      ["odd", "1", "Odd-1.0"],
    ]);
    expect(() => standardTexts(packages)).toThrow(
      "odd: no license text for Odd-1.0",
    );
    expect(
      standardTexts([
        { name: "x", license: "GPL-2.0-or-later AND Public-Domain" },
      ]).map((t) => t.title),
    ).toEqual(["GPL-2.0-only"]);
  });
});
