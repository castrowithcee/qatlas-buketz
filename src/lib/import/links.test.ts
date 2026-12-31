import { describe, expect, it } from "vitest";
import {
  checkLinks,
  components,
  outsideReferences,
  parentDepths,
  type ExistingLink,
  type KnownTask,
  type LinkedTask,
} from "./links";

const known = (entries: Record<string, string>) =>
  new Map<string, KnownTask>(
    Object.entries(entries).map(([id, taskId]) => [
      id,
      { taskId: taskId.replace("!", ""), trashed: taskId.endsWith("!") },
    ]),
  );
const link = (task: string, next: string, hidden = false): ExistingLink => ({
  task,
  next,
  hidden,
});
const check = (
  tasks: LinkedTask[],
  of: Record<string, string> = {},
  existing: { parent?: ExistingLink[]; blockedBy?: ExistingLink[] } = {},
) => checkLinks(tasks, known(of), { parent: [], blockedBy: [], ...existing });
const errorsOf = (result: ReturnType<typeof check>) =>
  [...result].flatMap(([id, { errors }]) =>
    errors.map((e) => `${id} ${e.code} ${e.field} ${e.references.join(",")}`),
  );

describe("components", () => {
  it("joins exactly the nodes on a common cycle", () => {
    const found = components(
      new Map([
        ["a", ["b"]],
        ["b", ["c", "d"]],
        ["c", ["a"]],
        ["d", ["e"]],
        ["e", ["d", "f"]],
      ]),
    );
    const of = (node: string) => found.get(node);
    expect([of("b"), of("c")]).toEqual([of("a"), of("a")]);
    expect(of("e")).toBe(of("d"));
    expect(new Set([of("a"), of("d"), of("f")]).size).toBe(3);
  });

  it("follows long chains", () => {
    const edges = new Map(
      Array.from({ length: 50_000 }, (_, i) => [`${i}`, [`${i + 1}`]]),
    );
    expect(new Set(components(edges).values()).size).toBe(50_001);
  });
});

describe("the order of parents", () => {
  it("goes from the top down as the tasks will be", () => {
    // Now 1 is below 2 and 2 below 3. Then it is the other way round.
    const existing = [link("t1", "t2"), link("t2", "t3")];
    const depths = parentDepths(
      [
        { id: "2", parent: "1" },
        { id: "3", parent: "2" },
        { id: "1", parent: null },
        { id: "new", parent: "3" },
      ],
      known({ 1: "t1", 2: "t2", 3: "t3" }),
      existing,
    );
    expect(Object.fromEntries(depths)).toEqual({ 1: 0, 2: 1, 3: 2, new: 3 });
  });

  it("counts the way through what stays and ends at a cycle", () => {
    const depths = parentDepths(
      [
        { id: "1", parent: "2" },
        { id: "2" },
        { id: "3", parent: "gone" },
        { id: "4", parent: "5" },
        { id: "5", parent: "4" },
      ],
      known({ 1: "t1", 2: "t2", 3: "t3", gone: "t9!" }),
      [link("t2", "7", true), link("7", "8", true), link("t3", "7", true)],
    );
    expect([depths.get("1"), depths.get("2"), depths.get("3")]).toEqual([
      3, 2, 2,
    ]);
    expect(depths.size).toBe(5);
  });
});

describe("the links of imported tasks", () => {
  it("lead to tasks of the import and of earlier ones", () => {
    const tasks: LinkedTask[] = [
      { id: "1", parent: "2", blockedBy: ["3", "3"] },
      { id: "2", parent: null },
    ];
    expect(outsideReferences(tasks)).toEqual(["3"]);
    const result = check(tasks, { 3: "t3" });
    expect(result.get("1")).toEqual({
      parent: { originId: "2", taskId: null, hidden: false },
      blockedBy: [{ originId: "3", taskId: "t3", hidden: false }],
      errors: [],
      trashed: [],
    });
    expect(result.get("2")).toEqual({ parent: null, errors: [], trashed: [] });
  });

  it("report what is missing and what is in the trash", () => {
    const result = check(
      [
        { id: "1", parent: "x", blockedBy: ["y", "z", "2"] },
        { id: "2" },
        { id: "3", parent: "z" },
        { id: "z", parent: "x" },
      ],
      { z: "tz!" },
    );
    expect(errorsOf(result)).toEqual([
      "1 missing_reference parent x",
      "1 missing_reference blockedBy y",
    ]);
    expect(result.get("1")!.trashed).toEqual([
      { field: "blockedBy", originId: "z" },
    ]);
    expect(result.get("3")).toEqual({
      errors: [],
      trashed: [{ field: "parent", originId: "z" }],
    });
    expect(result.has("z")).toBe(false);
  });

  it("report a cycle at the references that close it", () => {
    expect(
      errorsOf(
        check([
          { id: "1", parent: "2", blockedBy: ["2"] },
          { id: "2", parent: "3" },
          { id: "3", parent: "1", blockedBy: ["3", "1"] },
          { id: "4", parent: "1" },
        ]),
      ),
    ).toEqual([
      "1 cycle parent 2",
      "2 cycle parent 3",
      "3 cycle parent 1",
      "3 cycle blockedBy 3",
    ]);
  });

  it("report a cycle that leads through Qatlas One", () => {
    // 1 waits for a task nobody named, and that one for 2.
    const blockedBy = [link("t1", "7", true), link("7", "t2")];
    const of = { 1: "t1", 2: "t2" };
    const both = (first?: string[]): LinkedTask[] => [
      { id: "1", blockedBy: first },
      { id: "2", blockedBy: ["1"] },
    ];
    expect(errorsOf(check(both(), of, { blockedBy }))).toEqual([
      "2 cycle blockedBy 1",
    ]);
    // The hidden dependency stays, whatever the source says.
    expect(errorsOf(check(both([]), of, { blockedBy }))).toEqual([
      "2 cycle blockedBy 1",
    ]);
    // A visible one goes.
    const visible = [link("t1", "t2")];
    expect(errorsOf(check(both([]), of, { blockedBy: visible }))).toEqual([]);
  });

  it("replace the parent, a hidden one too", () => {
    const parent = [link("t1", "7", true), link("7", "t2")];
    const of = { 1: "t1", 2: "t2" };
    expect(
      errorsOf(check([{ id: "1" }, { id: "2", parent: "1" }], of, { parent })),
    ).toEqual(["2 cycle parent 1"]);
    expect(
      errorsOf(
        check(
          [
            { id: "1", parent: null },
            { id: "2", parent: "1" },
          ],
          of,
          { parent },
        ),
      ),
    ).toEqual([]);
  });
});
