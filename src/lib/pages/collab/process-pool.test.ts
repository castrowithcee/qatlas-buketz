import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import {
  convertDescription,
  findDescriptionBase,
  mergeDescription,
  mergeWrite,
  openDescription,
  openPage,
  prepareDescription,
  prepareWrite,
  renderPage,
} from "./index";
import { after, pageOf, store, textOf } from "./test-page";
import { ProcessPool, type PoolOptions } from "./process-pool";

const paragraph = (text: string) => ({
  type: "paragraph",
  attrs: { id: "aaaaaaaaaaaa" },
  content: [{ type: "text", text }],
});

describe("the conversion process", { timeout: 60_000 }, () => {
  it("reads, prepares and merges a description", async () => {
    const text = "* a\n* b";
    const base = { format: 0 as const, taskId: "task", text };
    const [a, b] = await Promise.all([
      prepareDescription({ base, text: "* A\n* b" }),
      prepareDescription({ base, text: "* a\n* B" }),
    ]);
    if (!a.ok || !b.ok) throw new Error("not written");
    expect(a.converted).toEqual(await convertDescription(base));
    const updates = [a.converted!, a.change!.update];
    const result = await mergeDescription({
      current: { format: 1, updates },
      plan: b.plan!,
      changedBlocks: a.change!.blocks,
    });
    if (!result.ok) throw new Error("not merged");
    const changes = [a.change!.update, result.change!.update];
    expect(
      await openDescription({ format: 1, updates: [a.converted!, ...changes] }),
    ).toEqual({ ok: true, text: "* A\n* B" });
    expect(
      await findDescriptionBase({ oldest: base, changes, text: "* A\n* b\n" }),
    ).toEqual({ ok: true, changes: 1 });
  });

  it("reads, prepares and merges", async () => {
    const base = store([paragraph("Eins zwei drei")]);
    const write = (markdown: string) => prepareWrite({ base, markdown });
    const [a, b] = await Promise.all([
      write("Eins A zwei drei"),
      write("Eins zwei drei B"),
    ]);
    if (!a.ok || !b.ok) throw new Error("not written");
    const current = after(base, a.change!.update);
    const input = {
      current,
      plan: b.plan!,
      changedBlocks: a.change!.blocks,
    };
    const result = await mergeWrite(input);
    // The same bytes can be used again after they were sent.
    expect(await mergeWrite(input)).toMatchObject({ ok: true });
    if (!result.ok) throw new Error("not merged");
    expect(result.merged).toEqual(["aaaaaaaaaaaa"]);

    const next = after(current, result.change.update);
    expect(textOf(pageOf(next))).toBe("Eins A zwei drei B");
    const opened = await openPage(next);
    if (!opened.ok) throw new Error("not read");
    const { page } = opened;
    const output = await renderPage({ page, as: "markdown", titles: [] });
    expect(output.ok && new TextDecoder().decode(output.text)).toBe(
      "Eins A zwei drei B\n",
    );
  });

  it("takes and gives a page of the largest size", async () => {
    const data = "ä".repeat(1_990_000);
    const poll = { type: "poll", attrs: { id: "bbbbbbbbbbbb", data } };
    const base = store([paragraph("Text"), poll]) as { updates: Uint8Array[] };
    // As the database driver gives them, as a part of a larger buffer.
    const shared = Buffer.concat([Buffer.from("davor"), base.updates[0]!]);
    const updates = [shared.subarray(5)];
    const result = await prepareWrite({
      base: { format: 1, updates },
      markdown: "Text neu\n\n::unsupported[poll]{#bbbbbbbbbbbb}",
    });
    if (!result.ok) throw new Error(result.error.code);
    const { state } = result.change!;
    expect(state.length).toBeGreaterThan(3_900_000);
    const page = pageOf({ format: 1, updates: [state] });
    expect(page.content![1]).toEqual(poll);
    expect(textOf(page)).toBe("Text neu");
  });
});

const folder = mkdtempSync(join(tmpdir(), "qatlas-one-converter-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** A program that uses the pool, bundled as the worker is. */
function bundle(name: string, contents: string): string {
  const outfile = join(folder, name);
  const resolveDir = import.meta.dirname;
  buildSync({
    stdin: { contents, resolveDir },
    bundle: true,
    platform: "node",
    outfile,
  });
  return outfile;
}

/** A converter that runs this instead of a task. `as` tells the calls apart and is also the answer. */
function converter(script: string): string {
  const file = join(folder, `${Math.random()}.js`);
  writeFileSync(
    file,
    `process.on("message", ({ input }) => {
       const { as } = input;
       const answer = (result) => process.send({ result });
       ${script}
       answer(as);
     });`,
  );
  return file;
}

it("works in a bundled program and lets it end", () => {
  const program = bundle(
    "program.js",
    `import { openPage } from "./index";
     void openPage({ format: 0, pageId: "p", markdown: "Text" })
       .then(({ ok }) => console.log(ok));`,
  );
  expect(execFileSync(process.execPath, [program], { encoding: "utf8" })).toBe(
    "true\n",
  );
});

it("ends with the program that has started it, even if that is killed", async () => {
  const options = { processes: 1, queue: 1, timeoutMs: 60_000, heapMb: 64 };
  const file = join(folder, "own.js");
  // Only the listener of the real entry is of interest.
  buildSync({
    entryPoints: [join(import.meta.dirname, "converter.ts")],
    bundle: true,
    platform: "node",
    footer: {
      js: `process.removeAllListeners("message");
           process.on("message", () => process.send({ result: process.pid }));
           setInterval(() => {}, 1_000);`,
    },
    outfile: file,
  });
  const program = bundle(
    "killed.js",
    `import { ProcessPool } from "./process-pool";
     const pool = new ProcessPool(${JSON.stringify(file)}, ${JSON.stringify(options)});
     void pool.run("openPage", {}).then((pid) => console.log(pid));
     setInterval(() => {}, 1_000);`,
  );
  const parent = spawn(process.execPath, [program], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const pid = await new Promise<number>((resolve) =>
      parent.stdout.once("data", (data: Buffer) => resolve(Number(data))),
    );
    expect(isRunning(pid)).toBe(true);
    parent.kill("SIGKILL");
    await waitForEnd(pid);
  } finally {
    parent.kill("SIGKILL");
  }
});

const waitForEnd = (pid: number) =>
  expect
    .poll(() => isRunning(pid), { timeout: 50_000, interval: 50 })
    .toBe(false);
function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

describe("a process that goes wrong", { timeout: 60_000 }, () => {
  function pool(script: string) {
    const options: PoolOptions = {
      processes: 1,
      queue: 1,
      timeoutMs: 60_000,
      heapMb: 64,
    };
    const processes = new ProcessPool(converter(script), options);
    const run = (as: string) =>
      processes.run("renderPage", { as } as never) as Promise<unknown>;
    return { run, options };
  }

  it("is stopped after a while and replaced", async () => {
    const { run, options } = pool(`if (as === "endless") for (;;);`);
    options.timeoutMs = 300;
    const stuck = run("endless");
    // For the next one, however slow the machine is.
    options.timeoutMs = 60_000;
    const next = run("next");
    await expect(stuck).rejects.toMatchObject({ code: "conversion_timeout" });
    expect(await next).toBe("next");
  });

  it.each([
    ["exits", "process.exit(1)"],
    ["throws", `throw new Error("Inhalt der Seite")`],
    ["runs out of memory", "const a = []; for (;;) a.push([a.length, {}])"],
    ["cannot answer", `return process.send({ failure: "TypeError" })`],
  ])("is replaced when it %s", async (_, script) => {
    const { run } = pool(`if (as === "bad") { ${script} }`);
    const error = await run("bad").catch((it: unknown) => it);
    expect(error).toMatchObject({ code: "conversion_failed" });
    expect(String(error)).not.toContain("Inhalt");
    expect(await run("next")).toBe("next");
  });

  it("is replaced when it ends without a task", async () => {
    const { run } = pool(
      "return process.send({ result: process.pid }, () => process.exit());",
    );
    const first = (await run("a")) as number;
    await waitForEnd(first);
    expect(await run("b")).not.toBe(first);
  });

  it("gets nothing of the environment", async () => {
    const { run } = pool("answer(Object.keys(process.env));");
    expect(await run("a")).toEqual([]);
  });

  it("refuses more than can wait", async () => {
    const { run } = pool("");
    const results = await Promise.allSettled([run("a"), run("b"), run("c")]);
    expect(results.map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
    ]);
    expect(results[2]).toMatchObject({ reason: { code: "conversion_busy" } });
  });

  it("fails without its file", async () => {
    const processes = new ProcessPool(join(folder, "missing.js"), {
      processes: 1,
      queue: 1,
      timeoutMs: 60_000,
      heapMb: 64,
    });
    const input = { format: 1, updates: [] };
    await expect(processes.run("openPage", input)).rejects.toMatchObject({
      code: "conversion_failed",
    });
  });
});
