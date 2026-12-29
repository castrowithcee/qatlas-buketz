import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatError, type ChatLinkTarget, type NamedObject } from "./api";
import { createLinkTargets } from "./link-targets";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const object = (id: string, kind: NamedObject["kind"] = "task") => ({
  kind,
  id,
});
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** What the server knows can be changed while the test runs. */
function fake() {
  const titles = new Map<string, string>();
  const linkTargets = vi.fn(async (asked: NamedObject[]) =>
    asked.map(({ kind, id }): ChatLinkTarget => {
      const title = titles.get(id);
      return title === undefined
        ? { kind, id, access: false }
        : ({ kind, id, access: true, title } as ChatLinkTarget);
    }),
  );
  const links = createLinkTargets({ linkTargets });
  const asked = () =>
    linkTargets.mock.calls.map(([targets]) => targets.map(({ id }) => id));
  const title = (id: string, kind = "task") => {
    const target = links.snapshot().get(`${kind} ${id}`);
    return target?.access ? target.title : target && null;
  };
  return { titles, linkTargets, links, asked, title };
}
const upsert = (type: string, id: string) => ({ type, id, kind: "upsert" });

describe("what messages name", () => {
  it("is asked for once, in bundles, however many messages name it", async () => {
    const { links, asked, titles, title } = fake();
    titles.set("t0", "Etiketten");
    const all = Array.from({ length: 150 }, (_, n) => object(`t${n}`));
    links.show(all);
    links.show([all[0]!, all[149]!]);
    await wait(100);
    expect(asked().map(({ length }) => length)).toEqual([100, 50]);
    expect(title("t0")).toBe("Etiketten");
    expect(title("t1")).toBeNull();
    links.show([all[0]!]);
    await wait(1_000);
    expect(asked()).toHaveLength(2);
  });

  it("is asked for again when it changed, and all of it when the change may concern any", async () => {
    const { links, asked, titles, title } = fake();
    titles.set("a", "Alt");
    links.show([object("a"), object("b", "page")]);
    await wait(100);
    titles.set("a", "Neu");
    links.changed(upsert("task", "a"));
    links.changed(upsert("task", "a"));
    links.changed(upsert("task", "elsewhere"));
    await wait(1_000);
    expect(title("a")).toBe("Neu");
    expect(asked().slice(1)).toEqual([["a"]]);
    for (const change of [
      upsert("task_status", "s"),
      { type: "project", id: "p", kind: "access_lost" },
      { type: "base", id: "x", kind: "access_gained" },
    ]) {
      links.changed(change);
      await wait(1_000);
      expect(asked().at(-1)).toEqual(["a", "b"]);
    }
    links.missed();
    await wait(1_000);
    expect(asked()).toHaveLength(6);
  });

  it("is forgotten when it changed while no message showed it", async () => {
    const { links, asked, titles, title } = fake();
    titles.set("a", "Alt");
    const end = links.show([object("a")]);
    await wait(100);
    end();
    links.show([object("a")])();
    await wait(1_000);
    expect(asked()).toHaveLength(1);
    titles.delete("a");
    links.changed({ type: "task", id: "a", kind: "delete" });
    expect(title("a")).toBeUndefined();
    links.show([object("a")]);
    await wait(100);
    expect(title("a")).toBeNull();
  });

  it("asks again after a change that came while the answer was on its way", async () => {
    const { links, linkTargets, titles, title } = fake();
    titles.set("a", "Alt");
    let release = () => {};
    linkTargets.mockImplementationOnce(async ([one]) => {
      await new Promise<void>((resolve) => (release = resolve));
      return [{ ...one!, access: false }];
    });
    links.show([object("a")]);
    await wait(100);
    links.changed(upsert("task", "a"));
    release();
    await wait(1_000);
    expect(title("a")).toBe("Alt");
  });

  it("tries again after a failure for the moment, and not after a refusal", async () => {
    const { links, linkTargets, asked, title } = fake();
    linkTargets.mockRejectedValueOnce(new ChatError(0));
    links.show([object("a")]);
    await wait(100);
    expect(title("a")).toBeUndefined();
    await wait(5_000);
    expect(title("a")).toBeNull();
    linkTargets.mockRejectedValueOnce(new ChatError(404));
    links.missed();
    await wait(60_000);
    expect(asked()).toHaveLength(3);
  });
});
