import { describe, expect, it } from "vitest";
import {
  allPages,
  blocks,
  entriesByTask,
  jsonText,
  StreamedList,
} from "./json";

async function* each<T>(...items: T[]) {
  yield* items;
}
async function textOf(value: unknown) {
  let text = "";
  for await (const piece of jsonText(value)) text += piece;
  return text;
}

describe("the JSON text", () => {
  it("is what JSON.stringify makes of the same content", async () => {
    const plain = {
      text: 'a"\u2028\n',
      none: null,
      date: new Date(0),
      nested: { list: [1, { a: 2 }] },
    };
    const streamed = {
      ...plain,
      missing: undefined,
      groups: {
        empty: new StreamedList(each()),
        one: new StreamedList(each(1)),
      },
      items: new StreamedList(
        each<unknown>(plain, {
          id: 1,
          parts: new StreamedList(each("x", null)),
        }),
      ),
    };
    expect(await textOf(streamed)).toBe(
      JSON.stringify({
        ...plain,
        groups: { empty: [], one: [1] },
        items: [plain, { id: 1, parts: ["x", null] }],
      }),
    );
    expect(await textOf([1])).toBe("[1]");
    expect(await textOf({ list: new StreamedList(each()) })).toBe(
      '{"list":[]}',
    );
  });

  it("never leaves out a list that it cannot write", async () => {
    const list = new StreamedList(each(1));
    for (const value of [list, [list], { a: { b: { c: list } } }]) {
      await expect(textOf(value)).rejects.toThrow("out of reach");
    }
  });
});

describe("the blocks", () => {
  it("hold everything and read no further than asked", async () => {
    let read = 0;
    async function* pieces() {
      for (const piece of ["ab", "cü", "de", "f"]) {
        read += 1;
        yield piece;
      }
    }
    const found = blocks(pieces(), 3);
    expect(String((await found.next()).value)).toBe("abcü");
    expect(read).toBe(2);
    expect(String((await found.next()).value)).toBe("def");
    expect((await found.next()).done).toBe(true);
  });
});

describe("all pages", () => {
  it("are read one after the other, a missing one is an error", async () => {
    const pages = [
      { items: [1, 2], next: 1 },
      { items: [], next: 2 },
      { items: [3], next: null },
    ];
    const found: number[] = [];
    for await (const item of allPages(
      async (after: number | null) => pages[after ?? 0]!,
    )) {
      found.push(item);
    }
    expect(found).toEqual([1, 2, 3]);
    await expect(allPages(async () => null).next()).rejects.toThrow(
      "cannot be read",
    );
  });
});

describe("the entries of several tasks", () => {
  it("go to their task and are read no further than needed", async () => {
    let read = 0;
    async function* entries() {
      for (const [task, entry] of [
        ["b", 1],
        ["b", 2],
        ["d", 3],
      ] as const) {
        read += 1;
        yield { task, entry };
      }
    }
    const of = entriesByTask(entries());
    expect(read).toBe(0);
    expect(await Array.fromAsync(of("a"))).toEqual([]);
    expect(read).toBe(1);
    expect(await Array.fromAsync(of("b"))).toEqual([1, 2]);
    expect(await Array.fromAsync(of("c"))).toEqual([]);
    expect(read).toBe(3);
    expect(await Array.fromAsync(of("d"))).toEqual([3]);
    expect(await Array.fromAsync(of("e"))).toEqual([]);
    expect(await Array.fromAsync(entriesByTask(each())("a"))).toEqual([]);
  });
});
