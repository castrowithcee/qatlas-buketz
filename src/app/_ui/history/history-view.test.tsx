// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryView, viewOf } from "./history-view";
import { selectOf } from "@/app/_ui/select-test";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/a/verlauf",
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const compare: NonNullable<ComponentProps<typeof HistoryView>["compare"]> = {
  sides: { from: 2, to: null },
  first: {
    items: [
      { id: "3", name: "Dritte" },
      { id: "2", name: "Zweite" },
    ],
    next: "2",
  },
  // Older than the first part.
  chosen: [{ id: "1", name: "Erste" }],
  hasUnsaved: true,
  load: vi.fn(),
  view: "changes",
  children: "Unterschiede",
};
const show = (props: Partial<ComponentProps<typeof HistoryView>> = {}) =>
  render(
    <HistoryView
      object={{ href: "/a", name: "Umbau", icon: "tasks" }}
      path="/a/verlauf"
      query={{ filter: "angaben", von: "2" }}
      kinds={["content", "details"]}
      list={{
        first: {
          items: [
            {
              id: "x",
              kind: "content",
              at: null,
              actors: [],
              text: "hat bearbeitet",
              version: 2,
            },
          ],
          next: null,
        },
        load: vi.fn(),
        isTitle: false,
      }}
      compare={compare}
      {...props}
    />,
  );
const hrefOf = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

describe("HistoryView", () => {
  it("offers the filters of the object and keeps what is compared", () => {
    show();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Verlauf",
    );
    expect(hrefOf("Alles")).toBe("/a/verlauf?von=2");
    expect(hrefOf("Inhalt")).toBe("/a/verlauf?filter=inhalt&von=2");
    expect(screen.queryByRole("link", { name: "Kommentare" })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Angaben" })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(hrefOf("Zur Liste")).toBe("/a/verlauf?filter=angaben");
    expect(hrefOf("Ältere lesen")).toBe(
      "/a/verlauf?filter=angaben&von=2&ansicht=vorher",
    );
    expect(
      screen
        .getByRole("link", { name: /^Vergleichen/ })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("lets two versions be chosen, also the state that none holds", () => {
    show();
    const newer = selectOf(
      screen.getByRole("combobox", { name: "Neuere Fassung" }),
    );
    const names = [...newer.querySelectorAll("option")].map(
      (option) => option.textContent,
    );
    expect(names).toEqual(["Jetziger Stand", "Dritte", "Zweite", "Erste"]);
    fireEvent.change(newer, { target: { value: "3" } });
    expect(replace).toHaveBeenCalledWith(
      "/a/verlauf?filter=angaben&von=2&bis=3",
      { scroll: false },
    );
    fireEvent.change(
      selectOf(screen.getByRole("combobox", { name: "Ältere Fassung" })),
      {
        target: { value: "1" },
      },
    );
    expect(replace).toHaveBeenLastCalledWith(expect.stringContaining("von=1"), {
      scroll: false,
    });
  });

  it("shows the list first as long as nobody chose, and does without versions", () => {
    show({ query: {} });
    expect(screen.queryByRole("link", { name: "Zur Liste" })).toBeNull();
    expect(screen.getByText("Unterschiede")).toBeDefined();
    cleanup();
    show({ compare: null });
    expect(screen.getByText("Noch gibt es keine Fassung.")).toBeDefined();
  });

  it("says that something is hidden, and neither who nor when nor how much", () => {
    show();
    expect(screen.queryByText(/verborgen/)).toBeNull();
    cleanup();
    show({ hidesPast: true, compare: null });
    expect(screen.getByText(/verborgen/).textContent).toBe(
      "Frühere Fassungen und Verlauf aus der Zeit an einem anderen Ort sind verborgen. Sehen kann sie nur, wer dort das Recht dazu hat.",
    );
    expect(
      screen.getByText("Noch gibt es keine Fassung, die du sehen kannst."),
    ).toBeDefined();
  });

  it("only reads the newer one where there is none before", () => {
    const only = { from: undefined, to: 1 };
    expect(viewOf({}, only)).toBe("to");
    expect(viewOf({}, { from: 1, to: 2 })).toBe("changes");
    expect(viewOf({ ansicht: "vorher" }, { from: 1, to: 2 })).toBe("from");
    expect(viewOf({ ansicht: "inhalt" }, { from: 1, to: 2 })).toBe("to");
    show({ compare: { ...compare, sides: only } });
    expect(screen.queryByRole("navigation", { name: "Ansicht" })).toBeNull();
    expect(screen.getByRole("link", { name: /^Ansehen/ })).toBeDefined();
    const older = selectOf(
      screen.getByRole("combobox", {
        name: "Ältere Fassung",
      }),
    );
    expect(older.selectedOptions[0]!.textContent).toBe("Keine");
  });
});
