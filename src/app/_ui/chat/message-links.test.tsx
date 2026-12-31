// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SafeMarkdown } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/markdown";
import type { ChatLinkTarget } from "./api";
import { linkKey } from "./link-targets";
import {
  isOnlyLinks,
  namedIn,
  shortIdTitles,
  showNamed,
} from "./message-links";
import { previewText } from "./message-text";

const WS = "11111111-1111-4111-8111-111111111111";
const PLACE = "33333333-3333-4333-8333-333333333333";
const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`;
const origin = window.location.origin;
const task = (n: number) =>
  `${origin}/workspaces/${WS}/projekte/${PLACE}/aufgaben/${id(n)}`;
const board = `${origin}/workspaces/${WS}/projekte/${PLACE}/boards/${id(5)}`;
const page = `:ref[Geheimer Titel]{page="${id(2)}"}`;

const seen = (kind: ChatLinkTarget["kind"], n: number, title: string) =>
  ({
    ...{ kind, id: id(n), access: true, title, href: `/ziel/${n}` },
    ...{ place: null, symbol: null, picture: null },
    shortId: kind === "task" ? "WEB-12" : null,
    status:
      kind === "task"
        ? { name: "In Arbeit", color: "blue", mark: "active" }
        : null,
  }) as ChatLinkTarget;

function shown(body: string, targets: ChatLinkTarget[] = []) {
  const named = namedIn(body, WS);
  const known = new Map(targets.map((one) => [linkKey(one), one]));
  return render(
    <SafeMarkdown
      shortIds={shortIdTitles(named, known)}
      prepare={(tree) => showNamed(tree, WS, named, known)}
    >
      {body}
    </SafeMarkdown>,
  ).container;
}
afterEach(cleanup);

describe("what a text names", () => {
  it("is found as the server finds it, each once and without short ids", () => {
    expect(
      namedIn(`${task(1)} WEB-3 ${page}\n${board}, ${task(1)}`, WS),
    ).toEqual([
      { kind: "task", id: id(1) },
      { kind: "page", id: id(2) },
      { kind: "board", id: id(5) },
    ]);
    expect(namedIn("WEB-3 https://example.org", WS)).toEqual([]);
  });

  it("stands in the text by its title, in the place of its address", () => {
    const text = shown(`Siehe ${task(1)}, dann **${board}**. WEB-12`, [
      seen("task", 1, "Etiketten"),
      seen("board", 5, "Messestand"),
    ]);
    expect(text.textContent).toBe("Siehe Etiketten, dann Messestand. WEB-12");
    const links = [...text.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/ziel/1",
      "/ziel/5",
      "/ziel/1",
    ]);
    expect(links.some((link) => link.target)).toBe(false);
    expect(links[2]!.dataset.tip).toBe("Etiketten · In Arbeit");
  });

  it("shows nothing of what is hidden, not even what its source calls it", () => {
    const { kind } = seen("page", 2, "");
    const text = shown(`Siehe ${page} und ${task(1)}`, [
      { kind, id: id(2), access: false },
      { kind: "task", id: id(1), access: false },
    ]);
    expect(text.textContent).toBe("Siehe Kein Zugriff und Kein Zugriff");
    expect(text.querySelector("a")).toBeNull();
    // Before there is an answer as well.
    expect(shown(page).innerHTML).not.toContain("Geheim");
    expect(previewText(`Siehe ${page} und ${task(1)}.`, origin)).toBe(
      "Siehe [Seite] und [Aufgabe].",
    );
    expect(
      previewText(`[@Bo\\_te](qatlas-one:agent/${id(3)}) los`, origin),
    ).toBe("@Bo_te los");
  });

  it("leaves other addresses and those in code or with a text of their own", () => {
    const text = shown(
      `https://example.org [hier](${task(1)}) \`${task(1)}\``,
      [seen("task", 1, "Etiketten")],
    );
    expect(text.textContent).toBe(`https://example.org hier ${task(1)}`);
  });
});

describe("a text of nothing but links", () => {
  it.each([
    [task(1), true],
    [`\n${task(1)}\n${page.replace("Geheimer Titel", "")} `, true],
    [`Siehe ${task(1)}`, false],
    [`${task(1)} https://example.org`, false],
    ["Hallo", false],
  ])("%s", (body, expected) => {
    expect(isOnlyLinks(body, WS, namedIn(body, WS))).toBe(expected);
  });
});
