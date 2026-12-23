// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageVersion } from "@/lib/pages";
import { PageVersionList } from "./page-version-list";

const push = vi.fn();
const older = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("./page-version-actions", () => ({
  olderVersionsAction: (...args: unknown[]) => older(...args),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const version = (number: number, name: string | null): PageVersion => ({
  number,
  title: "T",
  type: "t",
  reason: "agent",
  name,
  format: 1,
  revision: number,
  actors: [
    {
      type: "agent",
      tokenName: "Nachtlauf",
      account: { id: "1", name: "Anna" },
    },
  ],
  createdAt: "2026-12-18T13:05:00.000Z",
});

afterEach(() => document.body.replaceChildren());

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (it) => it.textContent === name,
  )!;
const boxes = () => [...document.querySelectorAll("input")];

describe("PageVersionList", () => {
  it("names the agent, loads older ones and compares two", async () => {
    older.mockResolvedValue({ items: [version(2, "Alt")], next: null });
    const container = document.body.appendChild(document.createElement("div"));
    await act(async () =>
      createRoot(container).render(
        <PageVersionList
          pageId="p"
          path="/seite/versionen"
          first={{ items: [version(7, null), version(5, "Stand")], next: 5 }}
        />,
      ),
    );
    expect(container.textContent).toContain("Agent ‚Nachtlauf‘ für Anna");
    expect(container.textContent).toContain("Änderung eines Agenten");
    expect(button("Auswahl vergleichen").disabled).toBe(true);

    await act(async () => button("Ältere Versionen laden").click());
    expect(older).toHaveBeenCalledWith("p", 5);
    expect(boxes()).toHaveLength(3);
    expect(button("Ältere Versionen laden")).toBeUndefined();

    await act(async () => boxes()[0]!.click());
    await act(async () => boxes()[2]!.click());
    await act(async () => button("Auswahl vergleichen").click());
    expect(push).toHaveBeenCalledWith("/seite/versionen/7?von=2");
  });
});
