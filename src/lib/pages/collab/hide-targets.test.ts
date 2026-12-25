import { describe, expect, it } from "vitest";
import { examplePage } from "../format/example-page";
import { FORMAT_VERSION, HIDDEN_TARGET, type Page } from "../format/types";
import { checkPage } from "../format/validate";
import { hideTargets } from "./hide-targets";
import { openPage } from "./output";
import type { Target, VisibleTarget } from "./targets";

function hidden(page: object, visible: (targets: Target[]) => VisibleTarget[]) {
  const opened = openPage({ json: JSON.stringify(page) });
  if (!opened.ok) throw new Error(opened.error.code);
  const text = new TextDecoder().decode(
    hideTargets({ page: opened.page, visible: visible(opened.targets) }),
  );
  return { text, page: JSON.parse(text) as Page, targets: opened.targets };
}
const id = (n: number) => `block000000${n}`;
const node = (type: string, attrs: object, content?: object[]) => ({
  type,
  attrs,
  ...(content && { content }),
});
const doc = (...content: object[]) => ({
  formatVersion: FORMAT_VERSION,
  type: "doc",
  content,
});

describe("the targets that a reader does not see", () => {
  it("are hidden in every kind of block, which stays valid", () => {
    const before = JSON.stringify(examplePage());
    const { text, page, targets } = hidden(examplePage(), () => []);
    expect(new Set(targets.map(({ kind }) => kind))).toEqual(
      new Set([
        ...[
          "page",
          "task",
          "project",
          "teamspace",
          "file",
          "base",
          "app",
          "board",
          "account",
        ],
      ]),
    );
    for (const target of targets) {
      expect(before).toContain(`"${target.id}"`);
      expect(text).not.toContain(`"${target.id}"`);
    }
    for (const id of ["view-1", "start-1", "form-1", "field-1", "entry-1"]) {
      expect(before).toContain(`"${id}"`);
      expect(text).not.toContain(`"${id}"`);
    }
    expect(checkPage(page).ok).toBe(true);
  });

  it("are the only thing that changes", () => {
    const seen = (all: Target[]) =>
      all.map((it) => ({
        ...it,
        ...(it.kind === "app" && { pages: ["start-1"] }),
      }));
    expect(hidden(examplePage(), seen).page).toEqual(examplePage());

    const page = doc(
      node("paragraph", { id: id(1) }, [
        node("reference", { kind: "page", target: "seen" }),
        node("reference", { kind: "task", target: "seen" }),
        node("mention", { account: "gone" }),
        {
          type: "text",
          text: "secret",
          marks: [{ type: "link", attrs: { href: "/pages/secret" } }],
        },
      ]),
      node("bookmark", { id: id(2), href: "https://example.com/secret" }),
      node("hologram", { id: id(3), target: "secret" }, [
        node("file", { id: id(4), file: "secret" }),
      ]),
    );
    const one = [{ kind: "page" as const, id: "seen" }];
    expect(hidden(page, () => one).page).toEqual(
      doc(
        node("paragraph", { id: id(1) }, [
          node("reference", { kind: "page", target: "seen" }),
          // The same id of another kind is another object.
          node("reference", { kind: "task", target: HIDDEN_TARGET }),
          node("mention", { account: HIDDEN_TARGET }),
          (page.content[0] as { content: object[] }).content[3]!,
        ]),
        ...page.content.slice(1),
      ),
    );
  });

  it("are also the pages of an app that somebody uses and that are not for them", () => {
    const page = doc(node("app", { id: id(1), app: "app", start: "geheim" }));
    for (const pages of [undefined, [], ["other"]]) {
      expect(
        hidden(page, () => [{ kind: "app", id: "app", pages }]).page,
      ).toEqual(
        doc(node("app", { id: id(1), app: "app", start: HIDDEN_TARGET })),
      );
    }
  });

  it("are also those that no valid page has", () => {
    const page = doc(
      node("paragraph", { id: id(1) }, [
        node("reference", { kind: "unknown", target: "secret 1" }),
      ]),
      node("image", { id: id(2), file: { id: "secret" } }),
    );
    expect(hidden(page, (all) => all).text).not.toContain("secret");
  });
});
